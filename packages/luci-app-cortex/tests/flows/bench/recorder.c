/*
 * The real recorder (cortex-flowd.c) as a command, for the page's tests:
 *
 *   recorder <connections.tsv> <method> '<JSON arguments>'
 *   recorder <connections.tsv> serve		one JSON command a line, see serve()
 *
 * Only what comes from the kernel is made up: the routes and the conntrack
 * messages are built here, as netlink messages, from connections.tsv; the
 * firewall's log lines are its text. Everything from there on, the parsing,
 * the direction, the names, the countries, the filters and the answers, is
 * the recorder's own code, so the page sees what a router would send it.
 *
 * Environment: FLOWS_EPOCH (when the bench started), FLOWS_MODE,
 * FLOWS_HIDE (source ports of connections that are gone),
 * FLOWS_REVERSE=1 (the kernel lists them the other way round),
 * FLOWS_EXTRA (so many more connections), FLOWS_NOSTART=1 (all connections are
 * older than the recorder), FLOWS_FOUND=1 (it finds those as it starts, as on a router
 * that records all traffic).
 */
#include <time.h>
#include <unistd.h>
#include <stdlib.h>

static long fake_now;		/* s, and the ms within it */
static long fake_ms;
static int fake_clock(clockid_t c, struct timespec *ts)
{
	if (c != CLOCK_MONOTONIC) return clock_gettime(c, ts);
	*ts = (struct timespec){ .tv_sec = fake_now, .tv_nsec = fake_ms * 1000000 };
	return 0;
}

#include <libmnl/libmnl.h>
#include <linux/rtnetlink.h>
#include <string.h>
struct fake { int bus, at; bool events, neighbours; };
static struct mnl_socket *fake_open(int bus) { struct fake *f = calloc(1, sizeof(*f)); f->bus = bus; return (void *)f; }
static int fake_close(struct mnl_socket *s) { free(s); return 0; }
static int fake_bind(struct mnl_socket *s, unsigned groups) { ((struct fake *)s)->events = groups; return 0; }
static ssize_t fake_recv(const struct mnl_socket *s, void *buf, size_t n);
static ssize_t fake_send(struct mnl_socket *s, const void *b, size_t n)
{
	((struct fake *)s)->neighbours = ((const struct nlmsghdr *)b)->nlmsg_type == RTM_GETNEIGH;
	return n;
}
#include <net/if.h>
static char *fake_ifname(unsigned i, char *name)
{
	static const char *const names[] = { "lo", "br-lan", "pppoe-wan", "lan1.4051" };
	return i < 4 ? strcpy(name, names[i]) : NULL;
}
/* the time of day goes with it, once the records are made */
static long fake_day;
static time_t fake_time(void) { return fake_day ? fake_day + fake_now : time(NULL); }

#define clock_gettime fake_clock
#define time(p) fake_time()
#define getpid() 1	/* each call is a new process here, and one recorder on a router */
#define mnl_socket_open fake_open
#define mnl_socket_close fake_close
#define mnl_socket_bind(s, g, p) fake_bind(s, g)
#define mnl_socket_sendto(s, b, n) fake_send(s, b, n)
#define if_indextoname fake_ifname
#define mnl_socket_recvfrom fake_recv
#define mnl_socket_get_fd(s) ((void)(s), -1)
#define mnl_socket_get_portid(s) ((void)(s), 0u)
#define main flowd_main
#include FLOWD
#undef main
#undef clock_gettime
#undef time
#undef getpid

#include "tls_hello.h"

#define START 1000000L		/* the monotonic clock when the bench started */

struct line { char kind, *w[14]; int n; };
#define LINES 20000
static struct line lines[LINES];
static int n_lines;

static bool hidden(const struct line *l)
{
	char key[16], list[1024];
	snprintf(key, sizeof(key), ",%s,", l->w[4]);
	snprintf(list, sizeof(list), ",%s,", getenv("FLOWS_HIDE") ?: "");
	return strstr(list, key);
}

static void put_tuple(struct nlmsghdr *h, int type, const struct line *l, bool reply)
{
	const char *src = l->w[reply ? 5 : 3], *dst = l->w[reply ? 3 : 5];
	bool six = strchr(src, ':');
	uint8_t a[16];
	struct nlattr *t = mnl_attr_nest_start(h, type), *n = mnl_attr_nest_start(h, CTA_TUPLE_IP);

	inet_pton(six ? AF_INET6 : AF_INET, src, a);
	mnl_attr_put(h, six ? CTA_IP_V6_SRC : CTA_IP_V4_SRC, six ? 16 : 4, a);
	inet_pton(six ? AF_INET6 : AF_INET, dst, a);
	mnl_attr_put(h, six ? CTA_IP_V6_DST : CTA_IP_V4_DST, six ? 16 : 4, a);
	mnl_attr_nest_end(h, n);
	n = mnl_attr_nest_start(h, CTA_TUPLE_PROTO);
	mnl_attr_put_u8(h, CTA_PROTO_NUM, !strcmp(l->w[2], "tcp") ? 6 : !strcmp(l->w[2], "udp") ? 17 : six ? 58 : 1);
	mnl_attr_put_u16(h, CTA_PROTO_SRC_PORT, htons(atoi(l->w[reply ? 6 : 4])));
	mnl_attr_put_u16(h, CTA_PROTO_DST_PORT, htons(atoi(l->w[reply ? 4 : 6])));
	mnl_attr_nest_end(h, n);
	mnl_attr_nest_end(h, t);
}

static struct nlmsghdr *ct_msg(void *buf, int type, int i)
{
	const struct line *l = &lines[i];
	struct nlmsghdr *h = mnl_nlmsg_put_header(buf);
	struct nfgenmsg *g;

	h->nlmsg_type = (NFNL_SUBSYS_CTNETLINK << 8) | type;
	g = mnl_nlmsg_put_extra_header(h, sizeof(*g));
	g->nfgen_family = strchr(l->w[3], ':') ? AF_INET6 : AF_INET;
	put_tuple(h, CTA_TUPLE_ORIG, l, false);
	put_tuple(h, CTA_TUPLE_REPLY, l, true);
	mnl_attr_put_u32(h, CTA_TIMEOUT, htonl(300));
	mnl_attr_put_u32(h, CTA_ID, htonl(i + 1));
	return h;
}

/* route <local|unicast> <address/bits> <interface number> */
static struct nlmsghdr *route_msg(void *buf, const struct line *l)
{
	struct nlmsghdr *h = mnl_nlmsg_put_header(buf);
	struct rtmsg *r;
	char a[64];
	uint8_t b[16];

	snprintf(a, sizeof(a), "%s", l->w[1]);
	char *bits = strchr(a, '/');
	*bits++ = 0;
	h->nlmsg_type = RTM_NEWROUTE;
	r = mnl_nlmsg_put_extra_header(h, sizeof(*r));
	r->rtm_family = strchr(a, ':') ? AF_INET6 : AF_INET;
	r->rtm_dst_len = atoi(bits);
	r->rtm_type = !strcmp(l->w[0], "local") ? RTN_LOCAL : RTN_UNICAST;
	inet_pton(r->rtm_family, a, b);
	if (r->rtm_dst_len) mnl_attr_put(h, RTA_DST, r->rtm_family == AF_INET6 ? 16 : 4, b);
	mnl_attr_put_u32(h, RTA_OIF, atoi(l->w[2]));
	return h;
}

/* neighbour <address> <MAC> */
static struct nlmsghdr *neigh_msg(void *buf, const struct line *l)
{
	struct nlmsghdr *h = mnl_nlmsg_put_header(buf);
	struct ndmsg *n;
	uint8_t a[16], m[6];

	h->nlmsg_type = RTM_NEWNEIGH;
	n = mnl_nlmsg_put_extra_header(h, sizeof(*n));
	n->ndm_family = strchr(l->w[0], ':') ? AF_INET6 : AF_INET;
	inet_pton(n->ndm_family, l->w[0], a);
	parse_mac(l->w[1], m);
	mnl_attr_put(h, NDA_DST, n->ndm_family == AF_INET6 ? 16 : 4, a);
	mnl_attr_put(h, NDA_LLADDR, 6, m);
	return h;
}

/* serve(): events that the recorder has not read yet, and what happens in the
 * middle of its next look at all connections */
static struct { int type, i; } events[65536];
static int n_events, at_event;
static bool overrun;
static json_object *meanwhile;
static void command(json_object *o);

static ssize_t fake_recv(const struct mnl_socket *s, void *buf, size_t n)
{
	struct fake *f = (void *)s;
	struct nlmsghdr *h = NULL;
	(void)n;

	if (f->events) {
		if (overrun || at_event == n_events) {
			errno = overrun ? ENOBUFS : EAGAIN;
			overrun = false;
			return -1;
		}
		h = ct_msg(buf, events[at_event].type, events[at_event].i);
		at_event++;
		return h->nlmsg_len;
	}
	if (meanwhile && f->bus != NETLINK_ROUTE && f->at > n_lines / 2) {
		json_object *list = meanwhile;
		meanwhile = NULL;
		for (size_t i = 0; i < json_object_array_length(list); i++)
			command(json_object_array_get_idx(list, i));
		json_object_put(list);
	}

	while (!h && f->at < n_lines) {
		int i = f->bus != NETLINK_ROUTE && getenv("FLOWS_REVERSE") ? n_lines - 1 - f->at : f->at;
		f->at++;
		if (f->bus == NETLINK_ROUTE ? lines[i].kind == (f->neighbours ? 'M' : 'R') : strchr("LD", lines[i].kind) && !hidden(&lines[i]))
			h = f->bus == NETLINK_ROUTE ? f->neighbours ? neigh_msg(buf, &lines[i]) : route_msg(buf, &lines[i]) : ct_msg(buf, IPCTNL_MSG_CT_NEW, i);
	}
	if (!h) {
		h = mnl_nlmsg_put_header(buf);
		h->nlmsg_type = NLMSG_DONE;
		mnl_nlmsg_put_extra_header(h, sizeof(int));
	}
	h->nlmsg_seq = 1;
	return h->nlmsg_len;
}

/* the connection's first packet, when connections.tsv says what it asks for */
static void hello(const struct line *l)
{
	uint8_t data[512], frame[700];

	for (int i = 0; i < n_lines; i++)
		if (lines[i].kind == 'T' && !strcmp(lines[i].w[0], l->w[4]))
			tls_handle_packet(frame, wrap_tcp(frame, l->w[3], l->w[5], atoi(l->w[4]), atoi(l->w[6]), 12,
				data, build_hello(data, lines[i].w[1], 40, 40)));
}

static int by_age(const void *a, const void *b)
{
	const struct line *x = a, *y = b;
	return (strchr("LHB", y->kind) ? atoi(y->w[0]) : 0) - (strchr("LHB", x->kind) ? atoi(x->w[0]) : 0);
}

/* -- serve: one recorder that goes on ------------------------------------- */

static struct uloop_timeout *timer;
int uloop_timeout_set(struct uloop_timeout *t, int ms)
{
	t->at = fake_now * 1000 + fake_ms + ms;
	t->pending = true;
	timer = t;
	return 0;
}

int ubus_notify(struct ubus_context *c, struct ubus_object *o, const char *type, struct blob_attr *msg, int timeout)
{
	(void)c; (void)o; (void)timeout;
	printf("{\"%s\":%s}\n", type, json_object_to_json_string_ext(J(msg), JSON_C_TO_STRING_PLAIN));
	return 0;
}

static const char *reply_to(const char *method, json_object *args)
{
	for (size_t i = 0; i < ARRAY_SIZE(flows_methods); i++)
		if (!strcmp(flows_methods[i].name, method) && !flows_methods[i].handler(NULL, NULL, NULL, method, (struct blob_attr *)args))
			return json_object_to_json_string_ext(J(b.head), JSON_C_TO_STRING_PLAIN);
	return NULL;
}

static void event(int type, int i)
{
	/* without a socket the kernel tells nobody */
	if (!ct_nl || n_events == ARRAY_SIZE(events)) return;
	events[n_events].type = type;
	events[n_events++].i = i;
}

/*
 * {"call": [method, {arguments}]}	answers {"reply": ...}
 * {"open": [protocol, source, port, destination, port]}, {"close": source port}
 * {"blocked": log line}, {"dns": [address, name]}, {"hello": [source, port, destination, name]}
 * {"read": true}	the recorder reads what the kernel has told
 * {"lose": true}	the kernel could not tell everything
 * {"meanwhile": [commands]}	happens during the next look at all connections
 * {"day": n}	the router's time of day is set, so many seconds later than it was
 * {"ms": n}		time goes by; news come as {"flows": ...} before {"now": s}
 */
static void command(json_object *o)
{
	json_object_object_foreach(o, k, v) {
#define ITEM(i) json_object_get_string(json_object_array_get_idx(v, i))
		if (!strcmp(k, "call")) {
			const char *r = reply_to(ITEM(0), json_object_array_get_idx(v, 1));
			printf("{\"reply\":%s}\n", r ?: "null");
		} else if (!strcmp(k, "open")) {
			struct line *l = &lines[n_lines];
			if (n_lines == LINES) exit(4);
			*l = (struct line){ .kind = 'L', .n = 7, .w = { "0", "0" } };
			for (int i = 0; i < 5; i++) l->w[2 + i] = strdup(ITEM(i));
			event(IPCTNL_MSG_CT_NEW, n_lines++);
		} else if (!strcmp(k, "close")) {
			for (int i = n_lines - 1; i >= 0; i--)
				if (strchr("LD", lines[i].kind) && !strcmp(lines[i].w[4], json_object_get_string(v))) {
					event(IPCTNL_MSG_CT_DELETE, i);
					lines[i].kind = 'x';
					break;
				}
		} else if (!strcmp(k, "blocked")) {
			parse_blocked_line(json_object_get_string(v));
		} else if (!strcmp(k, "dns")) {
			uint8_t a[16] = { 0 };
			bool six = strchr(ITEM(0), ':');
			inet_pton(six ? AF_INET6 : AF_INET, ITEM(0), a);
			dns_cache_put(a, six ? AF_INET6 : AF_INET, dns_host_intern(ITEM(1), strlen(ITEM(1))));
		} else if (!strcmp(k, "hello")) {
			uint8_t data[512], frame[700];
			tls_handle_packet(frame, wrap_tcp(frame, ITEM(0), ITEM(2), atoi(ITEM(1)), 443, 12, data, build_hello(data, ITEM(3), 40, 40)));
		} else if (!strcmp(k, "read")) {
			if (ct_nl) ct_read_cb(NULL, 0);
			if (at_event == n_events) at_event = n_events = 0;
		} else if (!strcmp(k, "lose")) {
			at_event = n_events = 0;
			overrun = ct_nl;
		} else if (!strcmp(k, "meanwhile")) {
			meanwhile = json_object_get(v);
		} else if (!strcmp(k, "day")) {
			fake_day += json_object_get_int64(v);
		} else if (!strcmp(k, "ms")) {
			long end = fake_now * 1000 + fake_ms + json_object_get_int64(v), t = end;
			if (timer && timer->pending && timer->at <= end) {
				t = timer->at;
				fake_now = t / 1000; fake_ms = t % 1000;
				timer->pending = false;
				timer->cb(timer);
			}
			fake_now = end / 1000; fake_ms = end % 1000;
			printf("{\"now\":%ld}\n", (long)mono_to_wall(fake_now, wall_offset()));
		}
	}
}

static int serve(void)
{
	static char line[65536];

	flows_obj.has_subscribers = true;
	if (record_mode == MODE_ALL) ct_open();
	while (fgets(line, sizeof(line), stdin)) {
		json_object *o = json_tokener_parse(line);
		if (!o) return 5;
		command(o);
		json_object_put(o);
		fflush(stdout);
	}
	return 0;
}

int main(int argc, char **argv)
{
	static char text[65536], buf[8192];
	FILE *fp = argc >= 3 ? fopen(argv[1], "r") : NULL;
	if (!fp) return 2;
	text[fread(text, 1, sizeof(text) - 1, fp)] = 0;
	fclose(fp);

	for (char *s = strtok(text, "\n"); s && n_lines < 512; s = strtok(NULL, "\n")) {
		struct line *l = &lines[n_lines];
		if (*s == '#' || !(s = strchr(s, '\t')) ) continue;
		l->kind = s[-1];
		for (s++; s && l->n < 14; l->n++) {
			l->w[l->n] = s;
			if ((s = strchr(s, '\t'))) *s++ = 0;
		}
		n_lines++;
	}
	for (int i = 0, n = atoi(getenv("FLOWS_EXTRA") ?: "0"); i < n && n_lines < 2048; i++) {
		static char port[2048][8];
		snprintf(port[i], sizeof(port[i]), "%d", 50000 + i);
		lines[n_lines++] = (struct line){ 'D', { "0", "0", "tcp", "192.0.2.10", port[i], "198.51.100.20", "443" }, 7 };
	}
	if (getenv("FLOWS_NOSTART"))
		for (int i = 0; i < n_lines; i++)
			if (lines[i].kind == 'L') lines[i].kind = 'D';
	/* as things happened: the oldest first */
	qsort(lines, n_lines, sizeof(*lines), by_age);

	ring_cap = track_cap = atoi(getenv("FLOWS_RING") ?: "4096");
	ring_mask = track_mask = ring_cap - 1;
	ring = calloc(ring_cap, sizeof(*ring));
	track_tbl = calloc(track_cap, sizeof(*track_tbl));
	dns_init(2048, 4096);
	apps_load(APPS_PATH);
	sni_init(1024);
	geoip_load(&geoip_v4, GEOIP_V4_PATH);
	geoip_load(&geoip_v6, GEOIP_V6_PATH);
	record_mode = mode_from_str(getenv("FLOWS_MODE") ?: "all");
	ring_start_time = fake_now = START - 7200;
	ct_ok = kmsg_ok = dns_ok = sni_ok = true;

	for (int i = 0; i < n_lines; i++) {
		struct line *l = &lines[i];
		if (l->kind == 'N') {			/* a DNS answer the recorder saw */
			uint8_t a[16] = { 0 };
			bool six = strchr(l->w[0], ':');
			inet_pton(six ? AF_INET6 : AF_INET, l->w[0], a);
			dns_cache_put(a, six ? AF_INET6 : AF_INET, dns_host_intern(l->w[1], strlen(l->w[1])));
		}
	}
	ct_dumping = true;
	for (int i = 0; i < n_lines && getenv("FLOWS_FOUND"); i++)
		if (lines[i].kind == 'D') ct_data_cb(ct_msg(buf, IPCTNL_MSG_CT_NEW, i), NULL);
	ct_dumping = false;
	for (int i = 0; i < n_lines; i++) {
		struct line *l = &lines[i];
		if (!strchr("LHB", l->kind)) continue;
		fake_now = START - atoi(l->w[0]);
		if (l->kind == 'B') { parse_blocked_line(l->w[1]); continue; }
		ct_data_cb(ct_msg(buf, IPCTNL_MSG_CT_NEW, i), NULL);
		hello(l);
		if (l->kind == 'L' && !hidden(l)) continue;
		fake_now = l->kind == 'H' ? fake_now + atoi(l->w[1]) : START;
		ct_data_cb(ct_msg(buf, IPCTNL_MSG_CT_DELETE, i), NULL);
	}

	/* one reading for both clocks: a second that begins in between would move every start by one */
	time_t day = time(NULL);
	fake_now = START + day - (getenv("FLOWS_EPOCH") ? atol(getenv("FLOWS_EPOCH")) : day);
	fake_day = day - fake_now;
	if (!strcmp(argv[2], "serve"))
		return serve();
	const char *r = reply_to(argv[2], json_tokener_parse(argc > 3 ? argv[3] : "{}"));
	if (r) puts(r);
	return r ? 0 : 3;
}
