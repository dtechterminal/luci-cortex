// SPDX-License-Identifier: Apache-2.0
/*
 * cortex.conntrack: what each device on the LAN moves through the router,
 * from the counters of the kernel's connections (/proc/net/nf_conntrack).
 *
 * A round reads them all once and compares each connection with the round
 * before. nlbwmon sets the counters to zero every 30 s as it books them;
 * reading does not. When that happened between two rounds, the rates stay as
 * they were for this one, and what was counted is noted as booked.
 *
 *   setup({ path, protocols, nets })  the files, and the IPv4 networks nlbwmon
 *                 takes as local: [ [ first address, mask ], ... ] as numbers.
 *                 Forgets all earlier rounds
 *   who({ address: MAC }, { address: true })  the devices, whenever they
 *                 changed; the second: addresses nlbwmon does not take as
 *                 local. They have a rate, but no sums
 *   round(now, usage, all) -> { rates, hw, missed, zeros, sums }
 *     now: ms; usage: also the sums
 *     rates   { MAC: [ down, up, in hardware ] }, bit/s; null in the first round
 *     hw      flows (directions) that are in hardware, of all connections
 *     missed  a local address that who() did not name
 *     zeros   how often nlbwmon has booked so far
 *     sums    { "MAC protocol port": [ down, up, booked down, booked up ] },
 *             bytes, those that changed since the round before, or all; the
 *             first two only grow. Protocol and port as nlbwmon books them, else "0 0"
 *   reset()       frees everything
 *   end(path, fn) -> how many it ended, null when the file cannot be read or
 *             the kernel refuses. fn is called with every TCP and UDP connection,
 *             { proto, from, to, sport, dport } (to: where it really goes, behind a
 *             port forward), and answers true for each that is to end. Only those
 *             are taken out of the kernel's table, by its own netlink call; a flow
 *             of it in the software or hardware fast path ends with it, within
 *             the second or two in which the kernel looks through its flows
 */

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nfnetlink_conntrack.h>
#include <linux/netlink.h>

#include <ucode/module.h>

#define MAX_CONNS	65536
#define MAX_MACS	1024
#define HW_HOLD		9000	/* ms: the packet engine's counters come every 3 to 4 s */
#define NONE		0xffff

struct addr { uint32_t w[4]; };

struct dev { struct addr a; uint16_t mac; bool used, aside; };

struct conn {
	uint64_t key;			/* hash of protocol, addresses and ports */
	uint64_t sent, got;		/* bytes of the original and the reply direction */
	uint64_t sent0, got0;		/* in hardware: one change earlier */
	int64_t at, at0;		/* ms of the last change, and of that one */
	float up, down;			/* bit/s of the two directions */
	uint32_t sum;			/* index + 1 into sums */
	uint16_t src, dst;		/* the devices at both ends, or NONE */
	bool hw, dst_side, seen;
};

struct sum { uint64_t v[2], booked[2], told[4]; uint32_t service; uint16_t mac; };

static struct {
	char path[128];
	struct { uint32_t net, mask; } nets[16];
	int n_nets;
	uint32_t *services;
	int n_services;
	char (*macs)[18];
	int n_macs;
	struct dev *devs;
	uint32_t devs_size;
	struct conn *conns;
	uint32_t n_conns, cap, *index, index_size;
	struct sum *sums;
	uint32_t n_sums;
	int64_t last;
	unsigned zeros;
	bool begun;
} S;

static uint64_t mix(uint64_t h, const void *p, size_t n)
{
	const unsigned char *c = p;

	while (n--)
		h = (h ^ *c++) * 0x100000001b3ULL;

	return h ^ (h >> 29);
}

static uint32_t addr_hash(const struct addr *a)
{
	return mix(0xcbf29ce484222325ULL, a, sizeof(*a));
}

static void forget(void)
{
	free(S.services);
	free(S.macs);
	free(S.devs);
	free(S.conns);
	free(S.index);
	free(S.sums);
	memset(&S, 0, sizeof(S));
}

/* ------------------------------------------------------------- one line */

/* IPv4, or IPv6 in any form; IPv4 becomes ::ffff:a.b.c.d */
static bool address(const char *s, size_t n, struct addr *a)
{
	char b[46];
	uint32_t v4;

	if (n >= sizeof(b))
		return false;
	memcpy(b, s, n);
	b[n] = 0;
	if (memchr(b, ':', n))
		return inet_pton(AF_INET6, b, a) == 1;
	if (inet_pton(AF_INET, b, &v4) != 1)
		return false;
	*a = (struct addr){ { 0, 0, htonl(0xffff), v4 } };

	return true;
}

static bool is_v4(const struct addr *a)
{
	return !a->w[0] && !a->w[1] && a->w[2] == htonl(0xffff);
}

struct side { struct addr src, dst; uint32_t sport, dport; uint64_t bytes; bool counted; const char *ports_end; };

/* "src=A dst=B sport=1 dport=2 packets=3 bytes=4": returns where it ended */
static const char *side(const char *s, const char *end, struct side *o)
{
	int have = 0;

	memset(o, 0, sizeof(*o));
	while (s < end) {
		const char *e = memchr(s, ' ', end - s), *v;
		size_t n;

		if (!e)
			e = end;
		v = memchr(s, '=', e - s);
		n = v ? (size_t)(v - s) : 0;
		if (v) {
			v++;
			if (n == 3 && !memcmp(s, "src", 3)) {
				/* the other direction begins */
				if (have & 1)
					return s;
				if (!address(v, e - v, &o->src))
					return NULL;
				have |= 1;
			}
			else if (!(have & 1))
				;
			else if (n == 3 && !memcmp(s, "dst", 3)) {
				if (!address(v, e - v, &o->dst))
					return NULL;
				have |= 2;
			}
			else if (n == 5 && !memcmp(s, "sport", 5))
				o->sport = strtoul(v, NULL, 10);
			else if (n == 5 && !memcmp(s, "dport", 5))
				o->dport = strtoul(v, NULL, 10);
			else if (n == 7 && !memcmp(s, "packets", 7))
				o->ports_end = s;
			else if (n == 5 && !memcmp(s, "bytes", 5)) {
				o->bytes = strtoull(v, NULL, 10);
				o->counted = true;
				return have == 3 ? e : NULL;
			}
		}
		s = e + 1;
	}

	return NULL;
}

static const struct dev *dev_at(const struct addr *a)
{
	uint32_t i;

	if (!S.devs_size)
		return NULL;
	for (i = addr_hash(a) & (S.devs_size - 1); S.devs[i].used; i = (i + 1) & (S.devs_size - 1))
		if (!memcmp(&S.devs[i].a, a, sizeof(*a)))
			return &S.devs[i];

	return NULL;
}

static uint16_t device(const struct addr *a)
{
	const struct dev *d = dev_at(a);

	return d ? d->mac : NONE;
}

static bool aside(const struct addr *a)
{
	const struct dev *d = dev_at(a);

	return d && d->aside;
}

/* as nlbwmon: in one of its networks; IPv6: one of the devices */
static bool local(const struct addr *a)
{
	int i;

	if (!is_v4(a))
		return device(a) != NONE && !aside(a);
	for (i = 0; i < S.n_nets; i++)
		if ((ntohl(a->w[3]) & S.nets[i].mask) == S.nets[i].net)
			return true;

	return false;
}

static int by_number(const void *a, const void *b)
{
	const uint32_t x = *(const uint32_t *)a, y = *(const uint32_t *)b;

	return x < y ? -1 : x > y;
}

static uint32_t sum_of(uint16_t mac, unsigned proto, unsigned port)
{
	uint32_t s = proto << 16 | port, i;

	if (!S.services || !bsearch(&s, S.services, S.n_services, sizeof(s), by_number))
		s = 0;
	/* a few hundred at most, and asked once for each connection */
	for (i = 0; i < S.n_sums; i++)
		if (S.sums[i].mac == mac && S.sums[i].service == s)
			return i + 1;

	if (!(S.n_sums & 63)) {
		struct sum *n = realloc(S.sums, (S.n_sums + 64) * sizeof(*n));

		if (!n)
			return 0;
		S.sums = n;
	}
	S.sums[S.n_sums] = (struct sum){ .mac = mac, .service = s };

	return ++S.n_sums;
}

/* under what nlbwmon books it: from or to a device, and the other end is not local */
static void assign(struct conn *c, const struct side *o, const struct side *r, unsigned proto)
{
	if (c->src != NONE && !aside(&o->src) && !local(&o->dst)) {
		c->sum = sum_of(c->src, proto, o->dport);
		c->dst_side = false;
	}
	else if (c->dst != NONE && !aside(&r->src) && !local(&r->dst)) {
		c->sum = sum_of(c->dst, proto, r->sport);
		c->dst_side = true;
	}
}

static void add(uint64_t *v, const struct conn *c)
{
	v[0] += c->dst_side ? c->sent : c->got;
	v[1] += c->dst_side ? c->got : c->sent;
}

/* ------------------------------------------------------------ one round */

static struct conn *find(uint64_t key)
{
	uint32_t i;

	if (!S.index_size)
		return NULL;
	for (i = key & (S.index_size - 1); S.index[i]; i = (i + 1) & (S.index_size - 1))
		if (S.conns[S.index[i] - 1].key == key)
			return &S.conns[S.index[i] - 1];

	return NULL;
}

static void build_index(void)
{
	uint32_t size = 64, i, k;

	while (size < S.n_conns * 2)
		size *= 2;
	if (size != S.index_size) {
		free(S.index);
		S.index = malloc(size * sizeof(*S.index));
		S.index_size = S.index ? size : 0;
	}
	if (!S.index)
		return;
	memset(S.index, 0, size * sizeof(*S.index));
	for (k = 0; k < S.n_conns; k++) {
		for (i = S.conns[k].key & (size - 1); S.index[i]; i = (i + 1) & (size - 1))
			;
		S.index[i] = k + 1;
	}
}

struct round { struct conn *list; uint32_t n, cap, had, back, hw; bool usage, missed; };

static void line(struct round *r, const char *s, const char *end)
{
	struct side o, b;
	struct conn c = { 0 }, *was, *n;
	const char *p = s, *e;
	unsigned proto;
	int i;

	/* "ipv4     2 tcp      6 431999 ESTABLISHED src=...": the fourth word */
	for (i = 0; i < 3; i++) {
		while (p < end && *p != ' ') p++;
		while (p < end && *p == ' ') p++;
	}
	proto = strtoul(p, NULL, 10) & 0xff;

	e = side(p, end, &o);
	if (e)
		e = side(e, end, &b);
	if (!e)
		return;

	c.hw = memmem(e, end - e, "[HW_OFFLOAD]", 12) != NULL;
	r->hw += c.hw ? 2 : 0;
	c.src = device(&o.src);
	c.dst = device(&b.src);
	if (c.src == NONE && c.dst == NONE) {
		r->missed |= local(&o.src);
		return;
	}
	c.sent = o.bytes;
	c.got = b.bytes;

	/* all that makes the connection another one: addresses, ports, ICMP id */
	p = memmem(s, end - s, " src=", 5);
	c.key = mix(mix(0xcbf29ce484222325ULL, &proto, sizeof(proto)), p, o.ports_end ? o.ports_end - p : 0);

	was = find(c.key);
	if (was && !was->seen) {
		was->seen = true;
		if (was->sent + was->got) {
			r->had++;
			if (c.sent < was->sent || c.got < was->got)
				r->back++;
		}
		c.sum = was->sum;
		c.dst_side = was->dst_side;
		/* until both are compared: where the old one is */
		c.at0 = was - S.conns + 1;
	}
	if (r->usage && !c.sum)
		assign(&c, &o, &b, proto);

	if (r->n == r->cap) {
		if (r->cap >= MAX_CONNS)
			return;
		n = realloc(r->list, (r->cap + 256) * sizeof(*n));
		if (!n)
			return;
		r->list = n;
		r->cap += 256;
	}
	r->list[r->n++] = c;
}

static bool read_all(struct round *r)
{
	char buf[16384];
	size_t have = 0;
	ssize_t got;
	int fd = open(S.path, O_RDONLY | O_CLOEXEC);

	if (fd < 0)
		return false;
	while ((got = read(fd, buf + have, sizeof(buf) - 1 - have)) > 0) {
		char *s = buf, *e;

		have += got;
		while ((e = memchr(s, '\n', buf + have - s))) {
			*e = 0;
			line(r, s, e);
			s = e + 1;
		}
		have -= s - buf;
		memmove(buf, s, have);
		/* no line is that long */
		if (have == sizeof(buf) - 1)
			have = 0;
	}
	close(fd);

	return true;
}

static void compare(struct conn *c, const struct conn *o, int64_t now, bool zero)
{
	bool anew;

	c->at = now;
	c->at0 = 0;
	if (!o) {
		/* what it did since the last round, when there was one */
		if (S.begun && now > S.last) {
			c->up = c->sent * 8000.0f / (now - S.last);
			c->down = c->got * 8000.0f / (now - S.last);
		}
		return;
	}

	anew = c->sent < o->sent || c->got < o->got;
	if (c->sum && (zero || anew))
		add(S.sums[c->sum - 1].booked, o);

	if (zero) {
		c->up = o->up;
		c->down = o->down;
	}
	else if (c->sent != o->sent || c->got != o->got) {
		uint64_t sent = anew ? 0 : o->sent, got = anew ? 0 : o->got;
		int64_t at = o->at;

		/* the engine's steps do not fit ours: over two of them */
		if (!anew && c->hw && o->at0) {
			sent = o->sent0;
			got = o->got0;
			at = o->at0;
		}
		if (now > at) {
			c->up = (c->sent - sent) * 8000.0f / (now - at);
			c->down = (c->got - got) * 8000.0f / (now - at);
		}
		if (!anew) {
			c->sent0 = o->sent;
			c->got0 = o->got;
			c->at0 = o->at;
		}
	}
	else if (c->hw && now - o->at < HW_HOLD) {
		c->up = o->up;
		c->down = o->down;
		c->at = o->at;
		c->at0 = o->at0;
		c->sent0 = o->sent0;
		c->got0 = o->got0;
	}
}

static uc_value_t *numbers(uc_vm_t *vm, int n, const uint64_t *v)
{
	uc_value_t *a = ucv_array_new_length(vm, n);
	int i;

	for (i = 0; i < n; i++)
		ucv_array_set(a, i, ucv_uint64_new(v[i]));

	return a;
}

static uc_value_t *uc_round(uc_vm_t *vm, size_t nargs)
{
	int64_t now = ucv_int64_get(uc_fn_arg(0));
	struct round r = { .usage = ucv_is_truish(uc_fn_arg(1)) };
	struct { double down, up; bool has, hw; } *by = NULL;
	uc_value_t *out, *rates = NULL, *sums = NULL;
	bool zero, all = ucv_is_truish(uc_fn_arg(2));
	uint32_t i;

	/* the sums begin: connections known before have none yet, line() gives them one */
	build_index();
	if (!read_all(&r))
		return NULL;

	/* not one connection that began anew under the same ports */
	zero = r.back && r.back * 2 >= r.had;
	if (zero)
		S.zeros++;

	for (i = 0; i < r.n; i++) {
		uint32_t o = r.list[i].at0;

		compare(&r.list[i], o ? &S.conns[o - 1] : NULL, now, zero);
	}
	/* ended: nlbwmon books the last counters of each */
	for (i = 0; i < S.n_conns; i++)
		if (!S.conns[i].seen && S.conns[i].sum)
			add(S.sums[S.conns[i].sum - 1].booked, &S.conns[i]);

	free(S.conns);
	S.conns = r.list;
	S.n_conns = r.n;
	S.cap = r.cap;

	if (S.begun && S.n_macs)
		by = calloc(S.n_macs, sizeof(*by));
	if (by) {
		for (i = 0; i < S.n_conns; i++) {
			const struct conn *c = &S.conns[i];

			if (c->src != NONE) {
				by[c->src].down += c->down;
				by[c->src].up += c->up;
				by[c->src].has = true;
				by[c->src].hw |= c->hw;
			}
			if (c->dst != NONE) {
				by[c->dst].down += c->up;
				by[c->dst].up += c->down;
				by[c->dst].has = true;
				by[c->dst].hw |= c->hw;
			}
		}
		rates = ucv_object_new(vm);
		for (i = 0; i < (uint32_t)S.n_macs; i++)
			if (by[i].has)
				ucv_object_add(rates, S.macs[i], numbers(vm, 3, (uint64_t[]){ by[i].down + 0.5, by[i].up + 0.5, by[i].hw }));
		free(by);
	}

	if (r.usage) {
		sums = ucv_object_new(vm);
		for (i = 0; i < S.n_sums; i++)
			memcpy(S.sums[i].v, S.sums[i].booked, sizeof(S.sums[i].v));
		for (i = 0; i < S.n_conns; i++)
			if (S.conns[i].sum)
				add(S.sums[S.conns[i].sum - 1].v, &S.conns[i]);
		for (i = 0; i < S.n_sums; i++) {
			struct sum *s = &S.sums[i];
			uint64_t v[4] = { s->v[0], s->v[1], s->booked[0], s->booked[1] };
			char key[40];

			if (!all && !memcmp(v, s->told, sizeof(v)))
				continue;
			memcpy(s->told, v, sizeof(v));
			snprintf(key, sizeof(key), "%s %u %u", S.macs[s->mac], s->service >> 16, s->service & 0xffff);
			ucv_object_add(sums, key, numbers(vm, 4, v));
		}
	}

	S.last = now;
	S.begun = true;

	out = ucv_object_new(vm);
	ucv_object_add(out, "rates", rates);
	ucv_object_add(out, "hw", ucv_uint64_new(r.hw));
	ucv_object_add(out, "missed", ucv_boolean_new(r.missed));
	ucv_object_add(out, "zeros", ucv_uint64_new(S.zeros));
	ucv_object_add(out, "sums", sums);

	return out;
}

/* ---------------------------------------------------------------- setup */

static uc_value_t *uc_setup(uc_vm_t *vm, size_t nargs)
{
	uc_value_t *o = uc_fn_arg(0), *nets = ucv_object_get(o, "nets", NULL);
	uc_value_t *p = ucv_object_get(o, "path", NULL), *q = ucv_object_get(o, "protocols", NULL);
	const char *path = ucv_string_get(p), *names = ucv_string_get(q);
	FILE *f = names ? fopen(names, "r") : NULL;
	char l[128];
	size_t i;

	(void)vm;
	forget();
	snprintf(S.path, sizeof(S.path), "%s", path ? path : "/proc/net/nf_conntrack");

	for (i = 0; i < ucv_array_length(nets) && S.n_nets < (int)(sizeof(S.nets) / sizeof(*S.nets)); i++) {
		uc_value_t *n = ucv_array_get(nets, i);

		S.nets[S.n_nets].mask = ucv_uint64_get(ucv_array_get(n, 1));
		S.nets[S.n_nets].net = ucv_uint64_get(ucv_array_get(n, 0)) & S.nets[S.n_nets].mask;
		S.n_nets++;
	}

	while (f && fgets(l, sizeof(l), f)) {
		unsigned proto, port;

		if (sscanf(l, "%u %u", &proto, &port) != 2 || proto > 255 || port > 65535)
			continue;
		if (!(S.n_services & 127)) {
			uint32_t *n = realloc(S.services, (S.n_services + 128) * sizeof(*n));

			if (!n)
				break;
			S.services = n;
		}
		S.services[S.n_services++] = proto << 16 | port;
	}
	if (f)
		fclose(f);
	if (S.services)
		qsort(S.services, S.n_services, sizeof(*S.services), by_number);

	return ucv_boolean_new(true);
}

/* a device keeps its number: connections and sums refer to it */
static uint16_t mac_number(const char *mac)
{
	int i;

	if (strlen(mac) != 17)
		return NONE;
	for (i = 0; i < S.n_macs; i++)
		if (!strcmp(S.macs[i], mac))
			return i;
	if (S.n_macs >= MAX_MACS)
		return NONE;
	if (!(S.n_macs & 31)) {
		void *n = realloc(S.macs, (S.n_macs + 32) * sizeof(*S.macs));

		if (!n)
			return NONE;
		S.macs = n;
	}
	strcpy(S.macs[S.n_macs], mac);

	return S.n_macs++;
}

static uc_value_t *uc_who(uc_vm_t *vm, size_t nargs)
{
	uc_value_t *o = uc_fn_arg(0), *not = uc_fn_arg(1);
	uint32_t size = 64;

	(void)vm;
	if (ucv_type(o) != UC_OBJECT)
		return NULL;
	while (size < ucv_object_length(o) * 2)
		size *= 2;
	free(S.devs);
	S.devs = calloc(size, sizeof(*S.devs));
	S.devs_size = S.devs ? size : 0;
	if (!S.devs)
		return NULL;

	ucv_object_foreach(o, ip, v) {
		const char *mac = ucv_string_get(v);
		struct dev d = { .used = true };
		uint32_t i;

		if (!mac || !address(ip, strlen(ip), &d.a) || (d.mac = mac_number(mac)) == NONE)
			continue;
		d.aside = ucv_is_truish(ucv_object_get(not, ip, NULL));
		for (i = addr_hash(&d.a) & (size - 1); S.devs[i].used; i = (i + 1) & (size - 1))
			;
		S.devs[i] = d;
	}

	return ucv_boolean_new(true);
}

/* ------------------------------------------------- ending connections */

struct msg {
	struct nlmsghdr h;
	struct nfgenmsg g;
	char attrs[160];
};

static void *attr(struct msg *m, unsigned type, const void *v, size_t n)
{
	struct nlattr *a = (void *)((char *)m + NLMSG_ALIGN(m->h.nlmsg_len));

	a->nla_type = type;
	a->nla_len = NLA_HDRLEN + n;
	if (n)
		memcpy((char *)a + NLA_HDRLEN, v, n);
	m->h.nlmsg_len = NLMSG_ALIGN(m->h.nlmsg_len) + NLA_ALIGN(a->nla_len);

	return a;
}

static void nest_end(struct msg *m, struct nlattr *a)
{
	a->nla_len = (char *)m + m->h.nlmsg_len - (char *)a;
}

/* 1: ended, 0: it was gone already, -1: refused */
static int end_one(int fd, uint8_t proto, const struct side *o)
{
	static uint32_t seq;
	struct msg m = { 0 };
	struct { struct nlmsghdr h; struct nlmsgerr e; char rest[256]; } a;
	struct nlattr *tuple, *part;
	bool v4 = is_v4(&o->src);
	size_t n = v4 ? 4 : 16;
	uint16_t sport = htons(o->sport), dport = htons(o->dport);
	ssize_t got;

	m.h.nlmsg_len = NLMSG_LENGTH(sizeof(m.g));
	m.h.nlmsg_type = NFNL_SUBSYS_CTNETLINK << 8 | IPCTNL_MSG_CT_DELETE;
	m.h.nlmsg_flags = NLM_F_REQUEST | NLM_F_ACK;
	m.h.nlmsg_seq = ++seq;
	m.g.nfgen_family = v4 ? AF_INET : AF_INET6;
	m.g.version = NFNETLINK_V0;

	/* without the tuple the kernel would drop every connection */
	tuple = attr(&m, CTA_TUPLE_ORIG | NLA_F_NESTED, NULL, 0);
	part = attr(&m, CTA_TUPLE_IP | NLA_F_NESTED, NULL, 0);
	attr(&m, v4 ? CTA_IP_V4_SRC : CTA_IP_V6_SRC, v4 ? &o->src.w[3] : o->src.w, n);
	attr(&m, v4 ? CTA_IP_V4_DST : CTA_IP_V6_DST, v4 ? &o->dst.w[3] : o->dst.w, n);
	nest_end(&m, part);
	part = attr(&m, CTA_TUPLE_PROTO | NLA_F_NESTED, NULL, 0);
	attr(&m, CTA_PROTO_NUM, &proto, 1);
	attr(&m, CTA_PROTO_SRC_PORT, &sport, 2);
	attr(&m, CTA_PROTO_DST_PORT, &dport, 2);
	nest_end(&m, part);
	nest_end(&m, tuple);

	if (send(fd, &m, m.h.nlmsg_len, 0) < 0)
		return -1;
	do
		got = recv(fd, &a, sizeof(a), 0);
	while (got >= (ssize_t)sizeof(a.h) && a.h.nlmsg_seq != seq);
	if (got < (ssize_t)(sizeof(a.h) + sizeof(a.e)) || a.h.nlmsg_type != NLMSG_ERROR)
		return -1;

	return !a.e.error ? 1 : a.e.error == -ENOENT ? 0 : -1;
}

static uc_value_t *address_text(uc_vm_t *vm, const struct addr *a)
{
	char b[INET6_ADDRSTRLEN];
	bool v4 = is_v4(a);

	(void)vm;
	if (!inet_ntop(v4 ? AF_INET : AF_INET6, v4 ? (const void *)&a->w[3] : a->w, b, sizeof(b)))
		return NULL;

	return ucv_string_new(b);
}

static uc_value_t *uc_end(uc_vm_t *vm, size_t nargs)
{
	uc_value_t *p = uc_fn_arg(0), *fn = uc_fn_arg(1);
	const char *path = ucv_string_get(p);
	struct { uint8_t proto; struct side o; } *list = NULL;
	struct timeval tv = { .tv_sec = 2 };
	unsigned n = 0, ended = 0, i;
	bool failed = false;
	char *l = NULL;
	size_t cap = 0;
	ssize_t len;
	FILE *f;
	int fd;

	if (!path || !ucv_is_callable(fn) || !(f = fopen(path, "re")))
		return NULL;

	/* first all that are to end, then end them: the table stays as it is while it is read */
	while (!failed && n < MAX_CONNS && (len = getline(&l, &cap, f)) > 0) {
		char family[8], l3[8], name[16];
		struct side o, b;
		unsigned proto;
		const char *e;
		uc_value_t *c, *yes;

		if (sscanf(l, "%7s %7s %15s %u", family, l3, name, &proto) != 4 || (proto != 6 && proto != 17))
			continue;
		e = side(l, l + len, &o);
		if (!e || !side(e, l + len, &b))
			continue;

		c = ucv_object_new(vm);
		ucv_object_add(c, "proto", ucv_string_new(proto == 6 ? "tcp" : "udp"));
		ucv_object_add(c, "from", address_text(vm, &o.src));
		ucv_object_add(c, "to", address_text(vm, &b.src));
		ucv_object_add(c, "sport", ucv_uint64_new(o.sport));
		ucv_object_add(c, "dport", ucv_uint64_new(b.sport));
		uc_vm_stack_push(vm, ucv_get(fn));
		uc_vm_stack_push(vm, c);
		if (uc_vm_call(vm, false, 1) != EXCEPTION_NONE) {
			failed = true;
			break;
		}
		yes = uc_vm_stack_pop(vm);
		if (ucv_is_truish(yes)) {
			if (!(n & 63)) {
				void *more = realloc(list, (n + 64) * sizeof(*list));

				if (!more)
					failed = true;
				else
					list = more;
			}
			if (!failed) {
				list[n].proto = proto;
				list[n++].o = o;
			}
		}
		ucv_put(yes);
	}
	free(l);
	fclose(f);

	if (n && !failed) {
		fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, NETLINK_NETFILTER);
		failed = fd < 0;
		if (!failed) {
			setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
			for (i = 0; i < n && !failed; i++) {
				int r = end_one(fd, list[i].proto, &list[i].o);

				failed = r < 0;
				ended += r > 0;
			}
			close(fd);
		}
	}
	free(list);

	return failed ? NULL : ucv_uint64_new(ended);
}

static uc_value_t *uc_reset(uc_vm_t *vm, size_t nargs)
{
	(void)vm;
	(void)nargs;
	forget();

	return ucv_boolean_new(true);
}

static const uc_function_list_t fns[] = {
	{ "setup",	uc_setup },
	{ "who",	uc_who },
	{ "round",	uc_round },
	{ "reset",	uc_reset },
	{ "end",	uc_end },
};

void uc_module_init(uc_vm_t *vm, uc_value_t *scope)
{
	(void)vm;
	uc_function_list_register(scope, fns);
}
