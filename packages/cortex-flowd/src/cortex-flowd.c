/*
 * cortex-flowd - flow recorder for DTTOS Cortex Insights
 *
 * Listens to conntrack NEW/DESTROY over netlink and blocked-packet
 * log lines from fw4 zone and rule logging via /dev/kmsg, recording
 * each flow in a ring buffer in RAM.  Exposes the ring over ubus
 * (cortex-flowd) with server-side filtering and pagination.
 *
 * Also sniffs DNS responses via AF_PACKET to learn hostnames for
 * destination addresses, and the first message of TLS connections
 * (ClientHello) for the name of the site each one is for.
 *
 * Ring size is chosen at startup from /proc/meminfo: 4096 entries on
 * 128 MB, 8192 on 256 MB, 16384 on 512 MB+.  Each entry is 56 bytes.
 * The track table (ct_id -> ring index, for matching NEW/DESTROY) is
 * allocated only in "all" mode.  New cost on the image is the daemon
 * binary and the UI; libmnl, kmod-nf-conntrack-netlink and nfnetlink
 * are already present (nlbwmon uses them).
 *
 * Noise flows (loopback, DNS, mDNS, DHCP) are filtered out.
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#define _GNU_SOURCE

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <syslog.h>
#include <stdint.h>
#include <stdbool.h>
#include <unistd.h>
#include <errno.h>
#include <time.h>
#include <signal.h>
#include <fcntl.h>
#include <ctype.h>
#include <sys/socket.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <arpa/inet.h>
#include <net/if.h>

#ifndef TEST_HOST
#include <linux/if_ether.h>
#include <linux/filter.h>
#include <netpacket/packet.h>
#endif

#include <linux/netlink.h>
#include <linux/rtnetlink.h>
#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nfnetlink_conntrack.h>
#include <linux/netfilter/nf_conntrack_common.h>

#include <libmnl/libmnl.h>
#include <libubox/uloop.h>
#include <libubox/blobmsg.h>
#include <libubus.h>

/* ------------------------------------------------------------------ */
/*  Ring sizing (chosen at startup from /proc/meminfo)                */
/* ------------------------------------------------------------------ */

#define REPLY_CAP      200

/* ------------------------------------------------------------------ */
/*  Flow record (60 bytes)                                            */
/* ------------------------------------------------------------------ */

/* No byte counts: nlbwmon sets the kernel's counters to zero every 30 s, and a
 * connection in the hardware is not counted while it has no accounting group. */
struct flow_entry {
	uint8_t  src[16];
	uint8_t  dst[16];
	uint32_t start;
	uint32_t end;
	uint16_t sport;
	uint16_t dport;
	uint8_t  family;
	uint8_t  proto;
	uint8_t  result;
	uint8_t  name_idx;
	uint16_t hostname_idx;
	uint16_t hostname_gen;
	uint8_t  in_idx;
	uint8_t  out_idx;
	uint8_t  dst_country;	/* of the remote side: the source of an incoming flow */
	uint8_t  dir;		/* enum flow_dir, by the routes when it was recorded */
	uint16_t src_mac;	/* our devices, as they were then: 0 unknown, else in mac_tbl */
	uint16_t dst_mac;
};

enum flow_dir { DIR_ANY = 0, DIR_INCOMING, DIR_OUTGOING, DIR_INTERNAL };
static const char *const DIR_NAMES[] = { NULL, "incoming", "outgoing", "internal" };

enum { FLOW_ALLOWED = 0, FLOW_BLOCKED = 1 };
#define FLOW_OFFLOAD_BIT 0x80
/* changed since the open pages were told last: it ended, it got its name */
#define FLOW_ENDED_BIT 0x40
#define FLOW_NAMED_BIT 0x20
/* it was open before the recorder knew of it: it began some time before "start" */
#define FLOW_OLDER_BIT 0x10
/* recorded after its start (its first record is gone): not in the order of the starts */
#define FLOW_LATE_BIT 0x08

/* ------------------------------------------------------------------ */
/*  Dedup: suppress zone-verdict records when a "flows " record        */
/*  already covers the same packet (same 5-tuple within 1 second).    */
/* ------------------------------------------------------------------ */

struct dedup_key {
	uint8_t  src[16];
	uint8_t  dst[16];
	uint16_t sport;
	uint16_t dport;
	uint8_t  proto;
	uint8_t  family;
	uint32_t ts;
};

#define DEDUP_CAP 4
static struct dedup_key dedup_ring[DEDUP_CAP];
static uint32_t dedup_head;

/* ------------------------------------------------------------------ */
/*  /dev/kmsg \xNN escape decoder                                      */
/* ------------------------------------------------------------------ */

static int hex_val(char c)
{
	if (c >= '0' && c <= '9') return c - '0';
	if (c >= 'a' && c <= 'f') return c - 'a' + 10;
	if (c >= 'A' && c <= 'F') return c - 'A' + 10;
	return -1;
}

static size_t kmsg_unescape(char *dst, const char *src, size_t n)
{
	size_t w = 0;
	for (size_t i = 0; i < n; i++) {
		if (src[i] == '\\' && i + 3 < n && src[i + 1] == 'x') {
			int hi = hex_val(src[i + 2]);
			int lo = hex_val(src[i + 3]);
			if (hi >= 0 && lo >= 0) {
				dst[w++] = (char)((hi << 4) | lo);
				i += 3;
				continue;
			}
		}
		dst[w++] = src[i];
	}
	dst[w] = '\0';
	return w;
}

/* Truncate to the last complete UTF-8 character boundary. */
static size_t utf8_trunc(const char *s, size_t len)
{
	size_t i = 0, good = 0;
	while (i < len) {
		uint8_t c = (uint8_t)s[i];
		size_t clen;
		if (c < 0x80)            clen = 1;
		else if ((c & 0xE0) == 0xC0) clen = 2;
		else if ((c & 0xF0) == 0xE0) clen = 3;
		else if ((c & 0xF8) == 0xF0) clen = 4;
		else break;
		if (i + clen > len) break;
		for (size_t j = 1; j < clen; j++)
			if (((uint8_t)s[i + j] & 0xC0) != 0x80) goto out;
		i += clen;
		good = i;
	}
out:
	return good;
}

#define NAME_TABLE_CAP 128
static char name_table[NAME_TABLE_CAP][64];
static uint8_t name_count;

static uint8_t name_intern(const char *s, size_t len)
{
	if (!s || !len) return 0;
	if (len >= 64) len = 63;
	len = utf8_trunc(s, len);
	if (!len) return 0;

	for (uint8_t i = 1; i <= name_count; i++) {
		if (strlen(name_table[i]) == len &&
		    !memcmp(name_table[i], s, len))
			return i;
	}

	if (name_count >= NAME_TABLE_CAP - 1)
		return 0;

	name_count++;
	memcpy(name_table[name_count], s, len);
	name_table[name_count][len] = '\0';
	return name_count;
}

/* forward declaration: defined in the clock section below */
static uint32_t mono_now(void);

/* ------------------------------------------------------------------ */
/*  DNS hostname cache: address -> hostname (40 KB RAM)               */
/* ------------------------------------------------------------------ */

#define DNS_HOST_LEN   64

struct dns_cache_entry {
	uint8_t  addr[16];
	uint8_t  family;
	uint8_t  _ce_pad;
	uint16_t host_idx;
	uint16_t host_gen;
	uint16_t _ce_pad2;
	uint32_t ts;
};

static uint32_t dns_cache_cap;
static uint32_t dns_cache_mask;
static struct dns_cache_entry *dns_cache;

static uint16_t dns_host_cap;
static char (*dns_hosts)[DNS_HOST_LEN];
static uint16_t *dns_host_gen;
static uint64_t *dns_host_age;
static uint64_t dns_age_counter;
static uint16_t dns_host_next = 1;
static uint16_t dns_host_evict = 1;
static uint32_t dns_names_lost;	/* a flow that had one of them shows its address now */

static bool host_ends(const char *host, const char *end);
static uint8_t flow_app(const struct flow_entry *f);

/* ------------------------------------------------------------------ */
/*  Applications: the web UI's list of name endings, one rule a line,   */
/*  the first that fits. Without the file no flow has an application.   */
/* ------------------------------------------------------------------ */

#ifndef APPS_PATH
#define APPS_PATH "/www/luci-static/resources/cortex/applications.json"
#endif
#define APP_MAX 255
#define APP_LEN 32

static struct app_rule { char end[44]; uint8_t app; } *app_rules;
static uint32_t app_rule_n;
static char (*app_names)[APP_LEN];	/* from 1 on */
static uint8_t app_n;
static uint8_t *dns_host_app;		/* of each name that is known */

/* How many connections each application had, by the hour for a day, in every
 * recording mode: no connection is kept for it. 0: no application of the list. */
#define APP_HOURS 24
static uint32_t (*app_sums)[APP_HOURS];
static uint32_t app_hour;

static uint8_t app_by_name(const char *s)
{
	for (unsigned i = 1; i <= app_n; i++)
		if (!strcmp(app_names[i], s)) return (uint8_t)i;
	return 0;
}

static void apps_load(const char *path)
{
	FILE *fp = fopen(path, "r");
	char line[256], end[44], name[APP_LEN];

	if (!fp) return;
	app_names = calloc(APP_MAX + 1, sizeof(*app_names));
	while (app_names && fgets(line, sizeof(line), fp)) {
		if (sscanf(line, " {\"s\":\"%43[^\"]\",\"a\":\"%31[^\"]\"", end, name) != 2) continue;
		if (!(app_rule_n % 64)) {
			struct app_rule *t = realloc(app_rules, (app_rule_n + 64) * sizeof(*t));
			if (!t) break;
			app_rules = t;
		}
		uint8_t app = app_by_name(name);
		if (!app) {
			if (app_n == APP_MAX) continue;
			app = ++app_n;
			strcpy(app_names[app], name);
		}
		strcpy(app_rules[app_rule_n].end, end);
		app_rules[app_rule_n++].app = app;
	}
	fclose(fp);
	app_sums = calloc(app_n + 1u, sizeof(*app_sums));
	app_hour = mono_now() / 3600;
}

static void apps_turn_to(uint32_t h)
{
	uint32_t gone = h - app_hour;

	for (uint32_t k = 1; k <= gone && k <= APP_HOURS; k++)
		for (unsigned i = 0; i <= app_n; i++) app_sums[i][(app_hour + k) % APP_HOURS] = 0;
	app_hour = h;
}

static void apps_turn(void) { apps_turn_to(mono_now() / 3600); }

static void app_count(uint8_t app)
{
	if (!app_sums) return;
	apps_turn();
	app_sums[app][app_hour % APP_HOURS]++;
}

static uint8_t app_of(const char *host)
{
	for (uint32_t i = 0; i < app_rule_n; i++)
		if (host_ends(host, app_rules[i].end)) return app_rules[i].app;
	return 0;
}

static char to_lower(char c)
{
	return (c >= 'A' && c <= 'Z') ? c - 'A' + 'a' : c;
}

static bool dns_is_hostname_char(char c)
{
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
	       (c >= '0' && c <= '9') || c == '-' || c == '.';
}

static uint32_t dns_host_hash_cap;
static uint32_t dns_host_hash_mask;
static uint16_t *dns_host_hash;

static uint32_t dns_name_hash(const char *s, size_t len)
{
	uint32_t h = 0x811c9dc5;
	for (size_t i = 0; i < len; i++)
		h = (h ^ (uint8_t)s[i]) * 0x01000193;
	return h;
}

#define DNS_HOST_SET_WAYS 8

static uint16_t dns_host_intern(const char *name, size_t len)
{
	if (!name || !len || !dns_hosts) return 0;
	if (len >= DNS_HOST_LEN) len = DNS_HOST_LEN - 1;

	char clean[DNS_HOST_LEN];
	size_t w = 0;
	for (size_t i = 0; i < len && w < DNS_HOST_LEN - 1; i++) {
		char c = name[i];
		if (c >= 'A' && c <= 'Z')
			c = c - 'A' + 'a';
		if (dns_is_hostname_char(c))
			clean[w++] = c;
	}
	if (!w) return 0;
	clean[w] = '\0';

	if (w > 0 && clean[w - 1] == '.') {
		clean[--w] = '\0';
		if (!w) return 0;
	}

	uint64_t age = ++dns_age_counter;
	uint32_t h = dns_name_hash(clean, w);
	uint32_t base = (h & dns_host_hash_mask) & ~(uint32_t)(DNS_HOST_SET_WAYS - 1);

	for (int s = 0; s < DNS_HOST_SET_WAYS; s++) {
		uint16_t idx = dns_host_hash[base + s];
		if (idx && idx < dns_host_cap &&
		    strlen(dns_hosts[idx]) == w && !memcmp(dns_hosts[idx], clean, w)) {
			dns_host_age[idx] = age;
			return idx;
		}
	}

	uint16_t idx;
	if (dns_host_next < dns_host_cap) {
		idx = dns_host_next++;
	} else {
		idx = dns_host_evict;
		if (++dns_host_evict >= dns_host_cap)
			dns_host_evict = 1;

		size_t old_len = strlen(dns_hosts[idx]);
		if (old_len) {
			uint32_t oh = dns_name_hash(dns_hosts[idx], old_len);
			uint32_t ob = (oh & dns_host_hash_mask) & ~(uint32_t)(DNS_HOST_SET_WAYS - 1);
			for (int s = 0; s < DNS_HOST_SET_WAYS; s++) {
				if (dns_host_hash[ob + s] == idx) {
					dns_host_hash[ob + s] = 0;
					break;
				}
			}
		}

		dns_host_gen[idx]++;
		dns_names_lost++;
	}

	int slot = -1;
	uint64_t oldest_age = UINT64_MAX;
	int oldest_slot = 0;
	for (int s = 0; s < DNS_HOST_SET_WAYS; s++) {
		uint16_t si = dns_host_hash[base + s];
		if (!si) { slot = s; break; }
		if (si < dns_host_cap && dns_host_age[si] < oldest_age) {
			oldest_age = dns_host_age[si];
			oldest_slot = s;
		}
	}
	if (slot < 0) slot = oldest_slot;

	dns_host_hash[base + slot] = idx;
	memcpy(dns_hosts[idx], clean, w + 1);
	dns_host_app[idx] = app_of(clean);
	dns_host_age[idx] = age;
	return idx;
}

static uint32_t dns_addr_hash(const uint8_t *addr, uint8_t family)
{
	uint32_t h = 0x811c9dc5;
	int len = (family == AF_INET6) ? 16 : 4;
	for (int i = 0; i < len; i++)
		h = (h ^ addr[i]) * 0x01000193;
	return h;
}

#define DNS_CACHE_SET_WAYS 8

static void dns_cache_put(const uint8_t *addr, uint8_t family, uint16_t host_idx)
{
	if (!dns_cache) return;
	uint32_t h = dns_addr_hash(addr, family);
	int alen = (family == AF_INET6) ? 16 : 4;
	uint32_t now = (uint32_t)++dns_age_counter;
	uint16_t gen = dns_host_gen ? dns_host_gen[host_idx] : 0;
	uint32_t base = (h & dns_cache_mask) & ~(uint32_t)(DNS_CACHE_SET_WAYS - 1);

	int empty = -1;
	uint32_t oldest = UINT32_MAX;
	int oldest_slot = 0;

	for (int s = 0; s < DNS_CACHE_SET_WAYS; s++) {
		struct dns_cache_entry *e = &dns_cache[base + s];
		if (e->family == 0) {
			if (empty < 0) empty = s;
			continue;
		}
		if (e->family == family && !memcmp(e->addr, addr, alen)) {
			e->host_idx = host_idx;
			e->host_gen = gen;
			e->ts = now;
			return;
		}
		if (e->ts < oldest) { oldest = e->ts; oldest_slot = s; }
	}

	int slot = (empty >= 0) ? empty : oldest_slot;
	struct dns_cache_entry *e = &dns_cache[base + slot];
	memset(e->addr, 0, 16);
	memcpy(e->addr, addr, alen);
	e->family = family;
	e->host_idx = host_idx;
	e->host_gen = gen;
	e->ts = now;
}

static uint16_t dns_cache_get(const uint8_t *addr, uint8_t family)
{
	if (!dns_cache) return 0;
	uint32_t h = dns_addr_hash(addr, family);
	int alen = (family == AF_INET6) ? 16 : 4;
	uint32_t base = (h & dns_cache_mask) & ~(uint32_t)(DNS_CACHE_SET_WAYS - 1);

	for (int s = 0; s < DNS_CACHE_SET_WAYS; s++) {
		struct dns_cache_entry *e = &dns_cache[base + s];
		if (e->family == 0) continue;
		if (e->family == family && !memcmp(e->addr, addr, alen)) {
			if (e->host_idx && e->host_idx < dns_host_cap &&
			    dns_host_gen && e->host_gen != dns_host_gen[e->host_idx])
				return 0;
			return e->host_idx;
		}
	}
	return 0;
}

static void dns_init(uint16_t host_cap, uint32_t cache_cap)
{
	dns_host_cap = host_cap;
	dns_cache_cap = cache_cap;
	dns_cache_mask = cache_cap - 1;
	dns_hosts = calloc(host_cap, DNS_HOST_LEN);
	dns_host_app = calloc(host_cap, 1);
	dns_host_gen = calloc(host_cap, sizeof(*dns_host_gen));
	dns_host_age = calloc(host_cap, sizeof(*dns_host_age));
	dns_cache = calloc(cache_cap, sizeof(*dns_cache));
	dns_host_hash_cap = host_cap * 2;
	if (dns_host_hash_cap < DNS_HOST_SET_WAYS)
		dns_host_hash_cap = DNS_HOST_SET_WAYS;
	dns_host_hash_mask = dns_host_hash_cap - 1;
	dns_host_hash = calloc(dns_host_hash_cap, sizeof(*dns_host_hash));
	dns_host_next = 1;
}

static void dns_cleanup(void)
{
	free(dns_hosts);     dns_hosts = NULL;
	free(dns_host_app);  dns_host_app = NULL;
	free(dns_host_gen);  dns_host_gen = NULL;
	free(dns_host_age);  dns_host_age = NULL;
	free(dns_cache);     dns_cache = NULL;
	free(dns_host_hash); dns_host_hash = NULL;
}

/* ------------------------------------------------------------------ */
/*  GeoIP: binary database lookup (DB-IP Lite CC-BY-4.0)              */
/* ------------------------------------------------------------------ */

#ifndef TEST_HOST

#ifndef GEOIP_V4_PATH
#define GEOIP_V4_PATH "/usr/share/cortex/geoip-v4.bin"
#endif
#ifndef GEOIP_V6_PATH
#define GEOIP_V6_PATH "/usr/share/cortex/geoip-v6.bin"
#endif

struct geoip_db {
	uint8_t *data;
	size_t   data_len;
	uint32_t n;
	uint8_t  c;
	char     codes[256][2];
	const uint8_t *starts;
	const uint8_t *idx;
};

static struct geoip_db geoip_v4, geoip_v6;

static int geoip_load(struct geoip_db *db, const char *path)
{
	memset(db, 0, sizeof(*db));

	int fd = open(path, O_RDONLY);
	if (fd < 0) return -1;

	struct stat st;
	if (fstat(fd, &st) < 0 || st.st_size <= 5) { close(fd); return -1; }

	db->data = mmap(NULL, (size_t)st.st_size, PROT_READ, MAP_SHARED, fd, 0);
	close(fd);
	if (db->data == MAP_FAILED) { db->data = NULL; return -1; }

	db->data_len = (size_t)st.st_size;
	db->n = ((uint32_t)db->data[0] << 24) | ((uint32_t)db->data[1] << 16) |
		((uint32_t)db->data[2] << 8)  | db->data[3];
	db->c = db->data[4];

	size_t hdr = 5 + (size_t)db->c * 2;
	if (hdr + (size_t)db->n * 4 + db->n > db->data_len) {
		munmap(db->data, db->data_len);
		db->data = NULL;
		return -1;
	}

	for (int i = 0; i < db->c; i++) {
		db->codes[i][0] = (char)db->data[5 + i * 2];
		db->codes[i][1] = (char)db->data[5 + i * 2 + 1];
	}

	db->starts = db->data + hdr;
	db->idx = db->data + hdr + (size_t)db->n * 4;
	return 0;
}

static void geoip_free(struct geoip_db *db)
{
	if (db->data) munmap(db->data, db->data_len);
	memset(db, 0, sizeof(*db));
}

static uint8_t geoip_lookup(const struct geoip_db *db, const uint8_t *key)
{
	if (!db->data || db->n == 0) return 0;

	int lo = 0, hi = (int)db->n - 1;
	while (lo <= hi) {
		int mid = lo + (hi - lo) / 2;
		int cmp = memcmp(db->starts + mid * 4, key, 4);
		if (cmp <= 0)
			lo = mid + 1;
		else
			hi = mid - 1;
	}

	if (hi < 0) return 0;
	uint8_t ci = db->idx[hi];
	if (ci >= db->c) return 0;
	if (db->codes[ci][0] == 'Z' && db->codes[ci][1] == 'Z') return 0;
	return ci + 1;
}

static bool geoip_is_private4(const uint8_t *addr)
{
	uint8_t a = addr[0], b = addr[1];
	if (a == 10) return true;
	if (a == 127) return true;
	if (a == 172 && b >= 16 && b <= 31) return true;
	if (a == 192 && b == 168) return true;
	if (a == 169 && b == 254) return true;
	if (a == 100 && b >= 64 && b <= 127) return true;
	if (a == 0) return true;
	return false;
}

static bool geoip_is_private6(const uint8_t *addr)
{
	if (addr[0] == 0xfc || addr[0] == 0xfd) return true;
	if (addr[0] == 0xfe && (addr[1] & 0xc0) == 0x80) return true;
	uint64_t hi = 0;
	for (int i = 0; i < 8; i++) hi |= (uint64_t)addr[i] << ((7 - i) * 8);
	if (hi == 0) return true;
	return false;
}

static uint8_t geoip_country(const uint8_t *addr, uint8_t family)
{
	if (family == AF_INET6) {
		if (geoip_is_private6(addr)) return 0;
		return geoip_lookup(&geoip_v6, addr);
	}
	if (geoip_is_private4(addr)) return 0;
	return geoip_lookup(&geoip_v4, addr);
}

static const char *geoip_code(uint8_t country_idx)
{
	static char buf[3];
	if (!country_idx) return NULL;
	uint8_t ci = country_idx - 1;
	const struct geoip_db *db = (geoip_v4.data && ci < geoip_v4.c) ? &geoip_v4 :
				    (geoip_v6.data && ci < geoip_v6.c) ? &geoip_v6 : NULL;
	if (!db) return NULL;
	buf[0] = db->codes[ci][0];
	buf[1] = db->codes[ci][1];
	buf[2] = '\0';
	return buf;
}

static uint8_t geoip_idx_from_code(const char *code)
{
	if (!code || strlen(code) != 2) return 0;
	const struct geoip_db *db = geoip_v4.data ? &geoip_v4 :
				    geoip_v6.data ? &geoip_v6 : NULL;
	if (!db) return 0;
	for (int i = 0; i < db->c; i++) {
		if (db->codes[i][0] == code[0] && db->codes[i][1] == code[1])
			return (uint8_t)(i + 1);
	}
	return 0;
}

#else
/* stubs for host tests */
static uint8_t geoip_country(const uint8_t *addr, uint8_t family)
{ (void)addr; (void)family; return 0; }
static bool geoip_is_private4(const uint8_t *addr) { (void)addr; return false; }
static bool geoip_is_private6(const uint8_t *addr) { (void)addr; return false; }
static const char *geoip_code(uint8_t ci)
{ (void)ci; return NULL; }
static uint8_t geoip_idx_from_code(const char *c)
{ (void)c; return 0; }
#endif

/* ------------------------------------------------------------------ */
/*  DNS response parser                                               */
/* ------------------------------------------------------------------ */

#define DNS_MAX_NAME    253
#define DNS_MAX_PTRS    64
#define DNS_HDR_LEN     12
#define DNS_QR_BIT      0x8000
#define DNS_TYPE_A      1
#define DNS_TYPE_AAAA   28
#define DNS_TYPE_CNAME  5

static int dns_read_name(const uint8_t *pkt, size_t pkt_len,
			 size_t offset, char *out, size_t out_cap)
{
	size_t w = 0;
	size_t pos = offset;
	int first_jump = -1;
	int ptrs = 0;

	while (pos < pkt_len) {
		uint8_t label_len = pkt[pos];

		if (label_len == 0) {
			if (first_jump < 0)
				first_jump = (int)(pos + 1 - offset);
			break;
		}

		if ((label_len & 0xC0) == 0xC0) {
			if (pos + 1 >= pkt_len) return -1;
			if (++ptrs > DNS_MAX_PTRS) return -1;
			if (first_jump < 0)
				first_jump = (int)(pos + 2 - offset);
			size_t ptr = ((size_t)(label_len & 0x3F) << 8) | pkt[pos + 1];
			if (ptr >= pkt_len || ptr >= pos) return -1;
			pos = ptr;
			continue;
		}

		if (label_len > 63) return -1;
		if (pos + 1 + label_len > pkt_len) return -1;

		if (w > 0 && w < out_cap - 1)
			out[w++] = '.';

		for (size_t i = 0; i < label_len && w < out_cap - 1; i++) {
			char c = (char)pkt[pos + 1 + i];
			if (c >= 'A' && c <= 'Z')
				c = c - 'A' + 'a';
			if (dns_is_hostname_char(c))
				out[w++] = c;
		}

		if (w >= DNS_MAX_NAME) return -1;

		pos += 1 + label_len;
	}

	if (first_jump < 0) return -1;
	if (w < out_cap) out[w] = '\0';
	else if (out_cap > 0) out[out_cap - 1] = '\0';

	return first_jump;
}

/* skip a name in the packet (for question section) */
static int dns_skip_name(const uint8_t *pkt, size_t pkt_len, size_t offset)
{
	size_t pos = offset;

	while (pos < pkt_len) {
		uint8_t b = pkt[pos];
		if (b == 0) return (int)(pos + 1 - offset);
		if ((b & 0xC0) == 0xC0) {
			if (pos + 1 >= pkt_len) return -1;
			return (int)(pos + 2 - offset);
		}
		if (b > 63) return -1;
		pos += 1 + b;
	}

	return -1;
}

static void dns_parse_response(const uint8_t *pkt, size_t pkt_len)
{
	if (pkt_len < DNS_HDR_LEN) return;

	uint16_t flags = ((uint16_t)pkt[2] << 8) | pkt[3];
	if (!(flags & DNS_QR_BIT)) return;

	uint16_t qdcount = ((uint16_t)pkt[4] << 8) | pkt[5];
	uint16_t ancount = ((uint16_t)pkt[6] << 8) | pkt[7];

	if (qdcount == 0 || ancount == 0) return;
	if (qdcount > 16 || ancount > 64) return;

	char qname[DNS_MAX_NAME + 1];
	qname[0] = '\0';

	/* parse first question to get the queried name */
	size_t pos = DNS_HDR_LEN;
	int qname_len = dns_read_name(pkt, pkt_len, pos, qname, sizeof(qname));
	if (qname_len < 0) return;
	pos += (size_t)qname_len;
	if (pos + 4 > pkt_len) return;
	pos += 4; /* skip QTYPE + QCLASS */

	/* skip remaining questions */
	for (uint16_t q = 1; q < qdcount; q++) {
		int skip = dns_skip_name(pkt, pkt_len, pos);
		if (skip < 0) return;
		pos += (size_t)skip;
		if (pos + 4 > pkt_len) return;
		pos += 4;
	}

	uint16_t host_idx = dns_host_intern(qname, strlen(qname));
	if (!host_idx) return;

	/* parse answer section */
	for (uint16_t a = 0; a < ancount; a++) {
		int name_skip = dns_skip_name(pkt, pkt_len, pos);
		if (name_skip < 0) return;
		pos += (size_t)name_skip;

		if (pos + 10 > pkt_len) return;

		uint16_t rtype = ((uint16_t)pkt[pos] << 8) | pkt[pos + 1];
		/* uint16_t rclass = ((uint16_t)pkt[pos + 2] << 8) | pkt[pos + 3]; */
		/* uint32_t ttl = ... */
		uint16_t rdlength = ((uint16_t)pkt[pos + 8] << 8) | pkt[pos + 9];
		pos += 10;

		if (pos + rdlength > pkt_len) return;

		if (rtype == DNS_TYPE_A && rdlength == 4) {
			uint8_t addr[16] = {0};
			memcpy(addr, pkt + pos, 4);
			dns_cache_put(addr, AF_INET, host_idx);
		} else if (rtype == DNS_TYPE_AAAA && rdlength == 16) {
			dns_cache_put(pkt + pos, AF_INET6, host_idx);
		}
		/* CNAME: we still map the A/AAAA IPs to the original qname */

		pos += rdlength;
	}
}

/* ------------------------------------------------------------------ */
/*  Packet parser: Ethernet -> IP -> UDP -> DNS                       */
/* ------------------------------------------------------------------ */

/* DNS dedup ring: skip duplicate packets seen on multiple interfaces */
#define DNS_DEDUP_CAP 16
static uint32_t dns_dedup_ring[DNS_DEDUP_CAP];
static uint32_t dns_dedup_head;

static bool dns_dedup_check(const uint8_t *dns, size_t len)
{
	uint32_t h = 0;
	size_t n = (len > 32) ? 32 : len;
	for (size_t i = 0; i < n; i++)
		h = h * 31 + dns[i];
	for (int i = 0; i < DNS_DEDUP_CAP; i++) {
		if (dns_dedup_ring[i] == h) return false;
	}
	dns_dedup_ring[dns_dedup_head++ & (DNS_DEDUP_CAP - 1)] = h;
	return true;
}

static void dns_deliver(const uint8_t *pkt, size_t ip_off, size_t len,
			uint16_t ethertype)
{
	size_t udp_off;

	if (ethertype == 0x0800) {
		if (ip_off + 20 > len) return;
		uint8_t ihl = (pkt[ip_off] & 0x0F) * 4;
		if (ihl < 20 || ip_off + ihl > len) return;
		if (pkt[ip_off + 9] != 17) return;
		uint16_t frag = ((uint16_t)pkt[ip_off + 6] << 8) | pkt[ip_off + 7];
		if (frag & 0x1FFF) return;
		udp_off = ip_off + ihl;
	} else if (ethertype == 0x86dd) {
		if (ip_off + 40 > len) return;
		if (pkt[ip_off + 6] != 17) return;
		udp_off = ip_off + 40;
	} else {
		return;
	}

	if (udp_off + 8 > len) return;
	uint16_t sport = ((uint16_t)pkt[udp_off] << 8) | pkt[udp_off + 1];
	if (sport != 53) return;

	size_t dns_off = udp_off + 8;
	if (dns_off >= len) return;

	if (dns_dedup_check(pkt + dns_off, len - dns_off))
		dns_parse_response(pkt + dns_off, len - dns_off);
}

/* where the IP packet starts in an Ethernet frame, and which kind it is */
static bool frame_ip(const uint8_t *pkt, size_t len, size_t *at, uint16_t *type)
{
	if (len < 14) return false;

	uint16_t ethertype = ((uint16_t)pkt[12] << 8) | pkt[13];
	size_t ip_off = 14;

	if (ethertype == 0x8100) {
		if (len < 18) return false;
		ethertype = ((uint16_t)pkt[16] << 8) | pkt[17];
		ip_off = 18;
	}

	if (ethertype == 0x8864) {
		if (ip_off + 8 > len) return false;
		uint16_t ppp_proto = ((uint16_t)pkt[ip_off + 6] << 8) | pkt[ip_off + 7];
		ip_off += 8;
		if (ppp_proto == 0x0021)
			ethertype = 0x0800;
		else if (ppp_proto == 0x0057)
			ethertype = 0x86dd;
		else
			return false;
	}

	*at = ip_off;
	*type = ethertype;
	return true;
}

static void dns_handle_packet(const uint8_t *pkt, size_t len)
{
	uint16_t ethertype;
	size_t ip_off;

	if (frame_ip(pkt, len, &ip_off, &ethertype))
		dns_deliver(pkt, ip_off, len, ethertype);
}

static void dns_handle_raw_ip(const uint8_t *pkt, size_t len)
{
	if (len < 1) return;
	uint8_t version = (pkt[0] >> 4) & 0x0F;
	uint16_t ethertype;

	if (version == 4)
		ethertype = 0x0800;
	else if (version == 6)
		ethertype = 0x86dd;
	else
		return;

	dns_deliver(pkt, 0, len, ethertype);
}

/* ------------------------------------------------------------------ */
/*  AF_PACKET DNS sniffer socket                                      */
/* ------------------------------------------------------------------ */

#ifndef TEST_HOST

#ifndef ARPHRD_ETHER
#define ARPHRD_ETHER 1
#endif
#ifndef ARPHRD_PPP
#define ARPHRD_PPP 512
#endif

static struct uloop_fd dns_ufd;
static int dns_sock = -1;
static bool dns_ok;
static uint64_t dns_packets;

/* BPF filter: accept only UDP sport 53 inside any encapsulation.
 *
 * Handles: plain Ethernet IPv4/IPv6, 802.1Q VLAN, PPPoE, VLAN+PPPoE,
 * and non-Ethernet interfaces (ARPHRD_PPP).  Rejects IPv4 fragments.
 * Limits the copy to 1024 bytes (enough for most DNS responses).
 *
 * Offsets: plain eth ip_off=14, VLAN ip_off=18, PPPoE ip_off=22,
 * VLAN+PPPoE ip_off=26, PPP ip_off=0.
 */

static void dns_read_cb(struct uloop_fd *u, unsigned int events)
{
	(void)u; (void)events;

	uint8_t buf[1024];
	struct sockaddr_ll sll;
	struct iovec iov = { .iov_base = buf, .iov_len = sizeof(buf) };
	struct msghdr msg = {
		.msg_name = &sll,
		.msg_namelen = sizeof(sll),
		.msg_iov = &iov,
		.msg_iovlen = 1,
	};
	ssize_t n;

	while ((n = recvmsg(dns_sock, &msg, MSG_DONTWAIT)) > 0) {
		dns_packets++;
		if (sll.sll_hatype == ARPHRD_ETHER || sll.sll_hatype == 772)
			dns_handle_packet(buf, (size_t)n);
		else
			dns_handle_raw_ip(buf, (size_t)n);
		msg.msg_namelen = sizeof(sll);
	}
}

static void dns_close(void)
{
	if (dns_sock < 0) return;
	uloop_fd_delete(&dns_ufd);
	close(dns_sock);
	dns_sock = -1;
	dns_ok = false;
}

/* Build 84-insn BPF: UDP sport 53 inside every encapsulation.
 * ACCEPT at 82, REJECT at 83.  A = hatype survives to insn 65
 * because the insn 1 jf skips the entire Ethernet path. */
static size_t dns_build_bpf(struct sock_filter *out, size_t cap)
{
	size_t p = 0;

#undef BPF_STMT
#undef BPF_JUMP
#define BPF_STMT(code, k) \
	((struct sock_filter){(unsigned short)(code), 0, 0, (k)})
#define BPF_JUMP(code, k, jt, jf) \
	((struct sock_filter){(unsigned short)(code), (jt), (jf), (k)})
#define E(stmt) do { if (p < cap) out[p] = (stmt); p++; } while (0)
#define V4(IP, acc_off, rej_off) do {                                  \
	E(BPF_STMT(BPF_LD  | BPF_B | BPF_ABS, (IP) + 9));            \
	E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 17, 0, 5));            \
	E(BPF_STMT(BPF_LD  | BPF_H | BPF_ABS, (IP) + 6));            \
	E(BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0x1FFF));              \
	E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 2));             \
	E(BPF_STMT(BPF_LDX | BPF_B | BPF_MSH, (IP)));                \
	E(BPF_STMT(BPF_LD  | BPF_H | BPF_IND, (IP)));                \
	E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 53, (acc_off), (rej_off))); \
} while (0)
#define V6(IP, acc_off, rej_off) do {                                  \
	E(BPF_STMT(BPF_LD  | BPF_B | BPF_ABS, (IP) + 6));            \
	E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 17, 0, 1));            \
	E(BPF_STMT(BPF_LD  | BPF_H | BPF_ABS, (IP) + 40));           \
	E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 53, (acc_off), (rej_off))); \
} while (0)

	/*  0 */ E(BPF_STMT(BPF_LD | BPF_W | BPF_ABS, (uint32_t)(SKF_AD_OFF + SKF_AD_HATYPE)));
	/*  1 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, ARPHRD_ETHER, 0, 63));

	/*  2 */ E(BPF_STMT(BPF_LD | BPF_H | BPF_ABS, 12));
	/*  3 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x0800, 0, 8));
	/* 4-11: eth V4(14) */
	V4(14, 70, 71);

	/* 12 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x86dd, 0, 4));
	/* 13-16: eth V6(14) */
	V6(14, 65, 66);

	/* 17 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x8100, 0, 31));

	/* 18 */ E(BPF_STMT(BPF_LD | BPF_H | BPF_ABS, 16));
	/* 19 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x0800, 0, 8));
	/* 20-27: vlan V4(18) */
	V4(18, 54, 55);

	/* 28 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x86dd, 0, 4));
	/* 29-32: vlan V6(18) */
	V6(18, 49, 50);

	/* 33 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x8864, 0, 49));

	/* 34 */ E(BPF_STMT(BPF_LD | BPF_H | BPF_ABS, 24));
	/* 35 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x0021, 1, 0));
	/* 36 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x0057, 8, 46));
	/* 37-44: vlan+pppoe V4(26) */
	V4(26, 37, 38);
	/* 45-48: vlan+pppoe V6(26) */
	V6(26, 33, 34);

	/* 49 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x8864, 0, 33));

	/* 50 */ E(BPF_STMT(BPF_LD | BPF_H | BPF_ABS, 20));
	/* 51 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x0021, 1, 0));
	/* 52 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x0057, 8, 30));
	/* 53-60: pppoe V4(22) */
	V4(22, 21, 22);
	/* 61-64: pppoe V6(22) */
	V6(22, 17, 18);

	/* --- PPP (ARPHRD_PPP): A still holds hatype from insn 0 --- */
	/* 65 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, ARPHRD_PPP, 0, 17));
	/* 66 */ E(BPF_STMT(BPF_LD | BPF_B | BPF_ABS, 0));
	/* 67 */ E(BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0xF0));
	/* 68 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x40, 1, 0));
	/* 69 */ E(BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x60, 8, 13));
	/* 70-77: ppp V4(0) */
	V4(0, 4, 5);
	/* 78-81: ppp V6(0) */
	V6(0, 0, 1);

	/* 82 */ E(BPF_STMT(BPF_RET | BPF_K, 1024));
	/* 83 */ E(BPF_STMT(BPF_RET | BPF_K, 0));

#undef E
#undef V4
#undef V6

	return p;
}

/* a socket that gets the packets of all interfaces which the filter lets
 * through; -1 on failure */
static int packet_socket(struct sock_filter *code, size_t n)
{
	/* protocol 0: no packets until the filter is there */
	int fd = n ? socket(AF_PACKET, SOCK_RAW, 0) : -1;
	struct sock_fprog bpf = { .len = (unsigned short)n, .filter = code };
	struct sockaddr_ll sll = { .sll_family = AF_PACKET, .sll_protocol = htons(ETH_P_ALL) };
	int bufsize = 65536;

	if (fd < 0)
		return -1;
	if (setsockopt(fd, SOL_SOCKET, SO_ATTACH_FILTER, &bpf, sizeof(bpf)) < 0 ||
	    bind(fd, (struct sockaddr *)&sll, sizeof(sll)) < 0) {
		close(fd);
		return -1;
	}
	setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &bufsize, sizeof(bufsize));
	fcntl(fd, F_SETFL, fcntl(fd, F_GETFL, 0) | O_NONBLOCK);

	return fd;
}

static int dns_open(void)
{
	struct sock_filter code[96];

	dns_close();
	dns_sock = packet_socket(code, dns_build_bpf(code, 96));
	if (dns_sock < 0)
		return -1;

	dns_ufd.fd = dns_sock;
	dns_ufd.cb = dns_read_cb;
	uloop_fd_add(&dns_ufd, ULOOP_READ);

	dns_ok = true;
	return 0;
}

#else /* TEST_HOST */

static bool dns_ok;
static void dns_close(void) { dns_ok = false; }
static int dns_open(void) { dns_ok = true; return 0; }

#endif /* TEST_HOST */

/* ------------------------------------------------------------------ */
/*  Server names from TLS: the first message of a connection to port   */
/*  443 (ClientHello) says in the clear which site it is for. The name */
/*  belongs to that connection, so it is better than one from DNS.     */
/*  Nothing else of the packet is kept.                                */
/* ------------------------------------------------------------------ */

#define SNI_SNAP 2048	/* bytes of a packet that are looked at */
#define SNI_WAYS 8
#define SNI_FRESH 3	/* seconds between a connection's start and its name, and back */

struct sni_entry {
	uint8_t  src[16];
	uint8_t  dst[16];
	uint32_t ts;
	uint16_t sport;
	uint16_t host_idx;
	uint16_t host_gen;
	uint8_t  family;	/* 0: free */
};

static struct sni_entry *sni_tbl;
static uint32_t sni_cap;
/* What the kernel's filter let through, and what came of it: the numbers
 * add up. The router sees a packet once per interface; the others are
 * "duplicate". split: the name, if any, is in the connection's next packet. */
static uint64_t sni_packets;
enum sni_result { SNI_NAME, SNI_SPLIT, SNI_NONE, SNI_INVALID, SNI_DUPLICATE, SNI_RESULTS };
static uint64_t sni_count[SNI_RESULTS];

static void sni_init(uint32_t cap)
{
	sni_tbl = calloc(cap, sizeof(*sni_tbl));
	sni_cap = sni_tbl ? cap : 0;
}

static uint32_t sni_key(const uint8_t *src, const uint8_t *dst, uint16_t sport, uint8_t family)
{
	uint32_t h = (dns_addr_hash(src, family) * 31 + dns_addr_hash(dst, family)) * 31 + sport;
	return h ^ h >> 15;
}

/* the connection's entry; else, with make, a free one or the oldest */
static struct sni_entry *sni_find(const uint8_t *src, const uint8_t *dst,
				  uint16_t sport, uint8_t family, bool make)
{
	if (!sni_cap) return NULL;

	uint32_t h = sni_key(src, dst, sport, family);
	struct sni_entry *set = &sni_tbl[h & (sni_cap - 1) & ~(uint32_t)(SNI_WAYS - 1)], *old = set;

	for (int i = 0; i < SNI_WAYS; i++) {
		struct sni_entry *e = &set[i];

		if (e->family == family && e->sport == sport && !memcmp(e->src, src, 16) && !memcmp(e->dst, dst, 16))
			return e;
		if (!e->family ? old->family != 0 : old->family && e->ts < old->ts)
			old = e;
	}
	return make ? old : NULL;
}

/* Only what can be the name of a host: labels of letters, digits and "-",
 * at least two, the last one not a number. -> lower case in out */
static bool sni_valid_name(const uint8_t *p, size_t len, char out[DNS_HOST_LEN])
{
	size_t label = 0;
	bool dot = false, alpha = false;

	/* a cut name would be another site's */
	if (len < 3 || len >= DNS_HOST_LEN) return false;

	for (size_t i = 0; i < len; i++) {
		char c = to_lower((char)p[i]);

		if (c == '.') {
			if (!label || p[i - 1] == '-') return false;
			label = 0;
			dot = true;
			alpha = false;
		} else {
			bool letter = c >= 'a' && c <= 'z';
			if (!letter && !(c >= '0' && c <= '9') && !(c == '-' && label)) return false;
			if (++label > 63) return false;
			alpha |= letter;
		}
		out[i] = c;
	}
	out[len] = '\0';
	return dot && label && alpha && p[len - 1] != '-';
}

static size_t be16(const uint8_t *p)
{
	return (size_t)p[0] << 8 | p[1];
}

/* The server name in a ClientHello, p..p+len being the TCP payload. When the
 * message goes on in the next packet, only what is in this one counts:
 * nothing is put together. */
static enum sni_result tls_client_hello_name(const uint8_t *p, size_t len, char out[DNS_HOST_LEN])
{
	/* record: type 22, version 3.x, length; handshake: type 1, length */
	if (len < 9 || p[0] != 22 || p[1] != 3 || p[5] != 1) return SNI_INVALID;

	size_t rec = 5 + be16(p + 3), msg = 9 + ((size_t)p[6] << 16 | be16(p + 7));
	size_t end = len < rec ? len : rec;
	if (msg < end) end = msg;
	/* what is missing at the end: in the next packet, or nowhere */
	const enum sni_result cut = end < msg ? SNI_SPLIT : SNI_INVALID;

	size_t pos = 9 + 2 + 32;			/* version, random */
	if (pos + 1 > end) return cut;
	if (p[pos] > 32) return SNI_INVALID;
	pos += 1 + p[pos];				/* session */
	if (pos + 2 > end) return cut;
	pos += 2 + be16(p + pos);			/* ciphers */
	if (pos + 1 > end) return cut;
	pos += 1 + p[pos];				/* compression */
	if (pos == msg) return SNI_NONE;		/* no extensions at all */
	if (pos + 2 > end) return cut;
	size_t ext = pos + 2 + be16(p + pos);		/* extensions */
	if (ext > msg) return SNI_INVALID;
	pos += 2;
	if (ext < end) end = ext;

	while (pos + 4 <= end) {
		size_t type = be16(p + pos), n = be16(p + pos + 2);

		pos += 4;
		if (n > ext - pos) return SNI_INVALID;
		if (n > end - pos) return cut;
		if (type == 0)				/* server_name: one host_name */
			return n >= 5 && be16(p + pos) == n - 2 && !p[pos + 2] && be16(p + pos + 3) == n - 5 &&
			       sni_valid_name(p + pos + 5, n - 5, out) ? SNI_NAME : SNI_INVALID;
		pos += n;
	}
	return pos == ext ? SNI_NONE : end < ext ? cut : SNI_INVALID;
}

static void sni_learned(const struct sni_entry *e);

/* the last connections that gave no name: each counts once */
static bool sni_again(const uint8_t *src, const uint8_t *dst, uint16_t sport, uint8_t family)
{
	static struct { uint32_t key, ts; } seen[16];
	static unsigned at;
	uint32_t key = sni_key(src, dst, sport, family), now = mono_now();

	for (size_t i = 0; i < ARRAY_SIZE(seen); i++)
		if (seen[i].key == key && seen[i].ts && now - seen[i].ts <= SNI_FRESH)
			return true;
	seen[at].key = key;
	seen[at++].ts = now ? now : 1;
	at %= ARRAY_SIZE(seen);
	return false;
}

/* an IP packet that the kernel's filter let through */
static enum sni_result tls_deliver(const uint8_t *pkt, size_t ip, size_t len, uint16_t ethertype)
{
	uint8_t src[16] = { 0 }, dst[16] = { 0 }, family;
	char name[DNS_HOST_LEN];
	size_t tcp, total;

	if (ethertype == 0x0800) {
		if (ip + 20 > len) return SNI_INVALID;
		size_t ihl = (pkt[ip] & 0x0F) * 4;
		if (pkt[ip] >> 4 != 4 || ihl < 20 || pkt[ip + 9] != 6 || be16(pkt + ip + 6) & 0x1FFF) return SNI_INVALID;
		total = be16(pkt + ip + 2);
		tcp = ip + ihl;
		family = AF_INET;
		memcpy(src, pkt + ip + 12, 4);
		memcpy(dst, pkt + ip + 16, 4);
	} else if (ethertype == 0x86dd) {
		if (ip + 40 > len) return SNI_INVALID;
		if (pkt[ip] >> 4 != 6 || pkt[ip + 6] != 6) return SNI_INVALID;
		total = be16(pkt + ip + 4);
		if (total) total += 40;
		tcp = ip + 40;
		family = AF_INET6;
		memcpy(src, pkt + ip + 8, 16);
		memcpy(dst, pkt + ip + 24, 16);
	} else {
		return SNI_INVALID;
	}
	/* not what pads a short frame (0: put together by the kernel, longer
	 * than the field can say) */
	if (total && ip + total < len) len = ip + total;

	if (tcp + 20 > len || be16(pkt + tcp + 2) != 443) return SNI_INVALID;
	size_t data = tcp + (pkt[tcp + 12] >> 4) * 4;
	if (data < tcp + 20 || data >= len) return SNI_INVALID;

	uint16_t sport = (uint16_t)be16(pkt + tcp);
	enum sni_result r = tls_client_hello_name(pkt + data, len - data, name);
	if (r != SNI_NAME) return sni_again(src, dst, sport, family) ? SNI_DUPLICATE : r;

	/* the same packet comes by on several interfaces */
	uint16_t idx = dns_host_intern(name, strlen(name));
	struct sni_entry *e = idx ? sni_find(src, dst, sport, family, true) : NULL;
	if (!e) return SNI_INVALID;
	uint32_t now = mono_now();
	bool known = e->family == family && e->sport == sport && !memcmp(e->src, src, 16) && !memcmp(e->dst, dst, 16) &&
		     e->host_idx == idx && e->host_gen == dns_host_gen[idx] && now - e->ts <= SNI_FRESH;

	if (known) return SNI_DUPLICATE;
	*e = (struct sni_entry){ .ts = now, .sport = sport, .host_idx = idx, .host_gen = dns_host_gen[idx], .family = family };
	memcpy(e->src, src, 16);
	memcpy(e->dst, dst, 16);
	sni_learned(e);
	return SNI_NAME;
}

static void tls_handle_packet(const uint8_t *pkt, size_t len)
{
	uint16_t ethertype;
	size_t ip;

	sni_packets++;
	sni_count[frame_ip(pkt, len, &ip, &ethertype) ? tls_deliver(pkt, ip, len, ethertype) : SNI_INVALID]++;
}

static void tls_handle_raw_ip(const uint8_t *pkt, size_t len)
{
	sni_packets++;
	sni_count[len ? tls_deliver(pkt, 0, len, pkt[0] >> 4 == 6 ? 0x86dd : 0x0800) : SNI_INVALID]++;
}

/* ------------------------------------------------------------------ */
/*  AF_PACKET socket for them                                          */
/* ------------------------------------------------------------------ */

#ifndef TEST_HOST

static struct uloop_fd sni_ufd;
static int sni_sock = -1;
static bool sni_ok;

/*
 * BPF: TCP to port 443 whose data starts with a handshake record (22, 3)
 * holding a ClientHello (1), in plain, VLAN, PPPoE and PPPoE-in-VLAN frames
 * and on PPP interfaces. Everything else stays in the kernel; a read past the
 * end of a packet drops it. X: where the IP header starts, then the TCP
 * header, then the data.
 */
static size_t sni_build_bpf(struct sock_filter *out, size_t cap)
{
	enum { NEXT, REJ, PPPOE, VLAN, PPP, V4, V6, TCP,
	       A0, A14, A18, A22, A26, B0, B14, B18, B22, B26, LABELS };
	struct { uint8_t t, f; } to[96] = { { 0, 0 } };
	size_t at[LABELS] = { 0 }, n = 0;

#define OP(c, v) do { if (n < cap) out[n] = (struct sock_filter){ (unsigned short)(c), 0, 0, (uint32_t)(v) }; n++; } while (0)
#define IF(c, v, yes, no) do { if (n < 96) { to[n].t = (yes); to[n].f = (no); } OP(BPF_JMP | (c) | BPF_K, v); } while (0)
#define GO(l) do { if (n < 96) to[n].t = (l); OP(BPF_JMP | BPF_JA, 0); } while (0)
#define IS(l) at[l] = n
#define LDH(k) OP(BPF_LD | BPF_H | BPF_ABS, k)
#define XB(k) OP(BPF_LD | BPF_B | BPF_IND, k)
#define XH(k) OP(BPF_LD | BPF_H | BPF_IND, k)
#define START(l, off, v) do { IS(l); OP(BPF_LDX | BPF_W | BPF_IMM, off); GO(v); } while (0)

	OP(BPF_LD | BPF_W | BPF_ABS, SKF_AD_OFF + SKF_AD_HATYPE);
	IF(BPF_JEQ, ARPHRD_ETHER, NEXT, PPP);
	LDH(12);
	IF(BPF_JEQ, 0x0800, A14, NEXT);
	IF(BPF_JEQ, 0x86dd, B14, NEXT);
	IF(BPF_JEQ, 0x8864, PPPOE, NEXT);
	IF(BPF_JEQ, 0x8100, NEXT, REJ);
	LDH(16);
	IF(BPF_JEQ, 0x0800, A18, NEXT);
	IF(BPF_JEQ, 0x86dd, B18, NEXT);
	IF(BPF_JEQ, 0x8864, NEXT, REJ);
	LDH(24);
	IF(BPF_JEQ, 0x0021, A26, NEXT);
	IF(BPF_JEQ, 0x0057, B26, REJ);
	IS(PPPOE);
	LDH(20);
	IF(BPF_JEQ, 0x0021, A22, NEXT);
	IF(BPF_JEQ, 0x0057, B22, REJ);
	IS(PPP);
	IF(BPF_JEQ, ARPHRD_PPP, NEXT, REJ);
	OP(BPF_LD | BPF_B | BPF_ABS, 0);
	OP(BPF_ALU | BPF_AND | BPF_K, 0xF0);
	IF(BPF_JEQ, 0x40, A0, NEXT);
	IF(BPF_JEQ, 0x60, B0, REJ);
	START(A0, 0, V4); START(A14, 14, V4); START(A18, 18, V4); START(A22, 22, V4); START(A26, 26, V4);
	START(B0, 0, V6); START(B14, 14, V6); START(B18, 18, V6); START(B22, 22, V6); START(B26, 26, V6);

	IS(V4);
	XB(9);
	IF(BPF_JEQ, 6, NEXT, REJ);
	XH(6);
	IF(BPF_JSET, 0x1FFF, REJ, NEXT);
	XB(0);
	OP(BPF_ALU | BPF_AND | BPF_K, 0x0F);
	OP(BPF_ALU | BPF_LSH | BPF_K, 2);
	OP(BPF_ALU | BPF_ADD | BPF_X, 0);
	OP(BPF_MISC | BPF_TAX, 0);
	GO(TCP);
	IS(V6);
	XB(6);
	IF(BPF_JEQ, 6, NEXT, REJ);
	OP(BPF_MISC | BPF_TXA, 0);
	OP(BPF_ALU | BPF_ADD | BPF_K, 40);
	OP(BPF_MISC | BPF_TAX, 0);
	IS(TCP);
	XH(2);
	IF(BPF_JEQ, 443, NEXT, REJ);
	XB(12);
	OP(BPF_ALU | BPF_AND | BPF_K, 0xF0);
	OP(BPF_ALU | BPF_RSH | BPF_K, 2);
	OP(BPF_ALU | BPF_ADD | BPF_X, 0);
	OP(BPF_MISC | BPF_TAX, 0);
	XH(0);
	IF(BPF_JEQ, 0x1603, NEXT, REJ);
	XB(5);
	IF(BPF_JEQ, 1, NEXT, REJ);
	OP(BPF_RET | BPF_K, SNI_SNAP);
	IS(REJ);
	OP(BPF_RET | BPF_K, 0);

	if (n > cap || n > 96) return 0;
	for (size_t i = 0; i < n; i++) {
		if (BPF_CLASS(out[i].code) != BPF_JMP) continue;
		size_t t = to[i].t ? at[to[i].t] - i - 1 : 0, f = to[i].f ? at[to[i].f] - i - 1 : 0;
		if (BPF_OP(out[i].code) == BPF_JA) out[i].k = (uint32_t)t;
		else { out[i].jt = (uint8_t)t; out[i].jf = (uint8_t)f; }
	}
#undef OP
#undef IF
#undef GO
#undef IS
#undef LDH
#undef XB
#undef XH
#undef START
	return n;
}

static void sni_read_cb(struct uloop_fd *u, unsigned int events)
{
	(void)u; (void)events;

	static uint8_t buf[SNI_SNAP];
	struct sockaddr_ll sll;
	socklen_t sl = sizeof(sll);
	ssize_t n;

	while ((n = recvfrom(sni_sock, buf, sizeof(buf), MSG_DONTWAIT, (struct sockaddr *)&sll, &sl)) > 0) {
		if (sll.sll_hatype == ARPHRD_ETHER)
			tls_handle_packet(buf, (size_t)n);
		else
			tls_handle_raw_ip(buf, (size_t)n);
		sl = sizeof(sll);
	}
}

static void sni_close(void)
{
	if (sni_sock < 0) return;
	uloop_fd_delete(&sni_ufd);
	close(sni_sock);
	sni_sock = -1;
	sni_ok = false;
}

static int sni_open(void)
{
	struct sock_filter code[96];

	sni_close();
	sni_sock = packet_socket(code, sni_build_bpf(code, 96));
	if (sni_sock < 0) return -1;
	sni_ufd.fd = sni_sock;
	sni_ufd.cb = sni_read_cb;
	uloop_fd_add(&sni_ufd, ULOOP_READ);
	sni_ok = true;
	return 0;
}

#else /* TEST_HOST */

static bool sni_ok;
static void sni_close(void) { sni_ok = false; }
static int sni_open(void) { sni_ok = true; return 0; }

#endif /* TEST_HOST */

/* ------------------------------------------------------------------ */
/*  Ring buffer (allocated at startup)                                */
/* ------------------------------------------------------------------ */

static struct flow_entry *ring;
static uint32_t ring_cap;
static uint32_t ring_mask;
/* the number of the next record. The first one leaves room below for those of
 * before, which the history on a drive has, and fits a signed number */
#define RING_FIRST 0x40000000u
static uint32_t ring_head = RING_FIRST;
static uint32_t ring_count;
static uint32_t ring_start_time;

static void history_changed(const struct flow_entry *f, int n);

static uint32_t ring_first(void) { return ring_head - ring_count; }

static uint32_t ring_write(const struct flow_entry *f)
{
	uint32_t idx = ring_head & ring_mask;

	/* the oldest record makes room */
	if (ring_count == ring_cap)
		history_changed(&ring[idx], -1);
	history_changed(f, 1);
	ring[idx] = *f;
	ring_head++;
	if (ring_count < ring_cap)
		ring_count++;
	return idx;
}

/* ------------------------------------------------------------------ */
/*  Clock: CLOCK_MONOTONIC internally, wall time for replies          */
/* ------------------------------------------------------------------ */

static uint32_t mono_now(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (uint32_t)ts.tv_sec;
}

static int64_t wall_offset(void)
{
	return (int64_t)time(NULL) - (int64_t)mono_now();
}

static uint32_t mono_to_wall(uint32_t mono, int64_t offset)
{
	return (uint32_t)((int64_t)mono + offset);
}

/* ------------------------------------------------------------------ */
/*  Noise filter                                                      */
/* ------------------------------------------------------------------ */

static bool is_loopback(const uint8_t *addr, uint8_t family)
{
	if (family == AF_INET)
		return addr[0] == 127;

	static const uint8_t lo6[16] = {0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1};
	return !memcmp(addr, lo6, 16);
}

static bool should_skip(const struct flow_entry *f)
{
	if (is_loopback(f->src, f->family) || is_loopback(f->dst, f->family))
		return true;

	if (f->dport == 53 || f->sport == 53)   return true;
	if (f->dport == 5353 || f->sport == 5353) return true;
	if (f->dport == 67 || f->dport == 68)   return true;
	if (f->sport == 67 || f->sport == 68)   return true;

	return false;
}

/* ------------------------------------------------------------------ */
/*  Track table: correlate conntrack NEW -> DESTROY by conntrack ID    */
/*  Allocated only in "all" mode; freed when leaving "all".           */
/* ------------------------------------------------------------------ */

struct track_entry {
	uint32_t ct_id;
	uint32_t ring_idx;
	uint32_t ts : 31, older : 1;	/* FLOW_OLDER_BIT */
};

static struct track_entry *track_tbl;
static uint32_t track_cap;
static uint32_t track_mask;
static uint32_t track_n;
static uint64_t track_full;

static void track_put(uint32_t ct_id, uint32_t ring_idx, uint32_t ts, bool older)
{
	if (!ct_id || !track_tbl) return;
	uint32_t idx = ct_id & track_mask;

	for (uint32_t i = 0; i < track_cap; i++) {
		uint32_t pos = (idx + i) & track_mask;

		if (!track_tbl[pos].ct_id || track_tbl[pos].ct_id == ct_id) {
			/* never quite full: a search ends at a free place */
			if (!track_tbl[pos].ct_id && track_n >= track_cap - track_cap / 8)
				break;
			track_n += !track_tbl[pos].ct_id;
			track_tbl[pos].ct_id = ct_id;
			track_tbl[pos].ring_idx = ring_idx;
			track_tbl[pos].ts = ts;
			track_tbl[pos].older = older;
			return;
		}
	}

	track_full++;
}

static bool track_pop(uint32_t ct_id, uint32_t *ring_idx, uint32_t *ts)
{
	if (!ct_id || !track_tbl) return false;
	uint32_t idx = ct_id & track_mask;

	for (uint32_t i = 0; i < track_cap; i++) {
		uint32_t pos = (idx + i) & track_mask;

		if (track_tbl[pos].ct_id == ct_id) {
			*ring_idx = track_tbl[pos].ring_idx;
			*ts = track_tbl[pos].ts;

			/* Standard backward-shift deletion for open addressing.
			   Scan forward with a separate cursor; only move
			   entries whose natural slot is not in (hole, scan]. */
			uint32_t hole = pos;
			uint32_t scan = pos;
			for (;;) {
				scan = (scan + 1) & track_mask;
				if (!track_tbl[scan].ct_id)
					break;
				uint32_t natural = track_tbl[scan].ct_id & track_mask;
				bool in_arc;
				if (hole < scan)
					in_arc = (natural > hole && natural <= scan);
				else
					in_arc = (natural > hole || natural <= scan);
				if (in_arc)
					continue;
				track_tbl[hole] = track_tbl[scan];
				hole = scan;
			}
			track_tbl[hole].ct_id = 0;
			track_n--;
			return true;
		}

		if (!track_tbl[pos].ct_id)
			break;
	}

	return false;
}

static const struct track_entry *track_get(uint32_t ct_id)
{
	if (!ct_id || !track_tbl) return NULL;
	uint32_t idx = ct_id & track_mask;
	for (uint32_t i = 0; i < track_cap; i++) {
		uint32_t pos = (idx + i) & track_mask;
		if (track_tbl[pos].ct_id == ct_id) return &track_tbl[pos];
		if (!track_tbl[pos].ct_id) break;
	}
	return NULL;
}

/* ------------------------------------------------------------------ */
/*  The open connections, by conntrack ID: only while a page shows     */
/*  them live. What was told about one is kept, so that it is taken    */
/*  away again as it was added.                                        */
/* ------------------------------------------------------------------ */

struct conn_entry {
	uint32_t ct_id;		/* 0: free */
	uint32_t start : 31, older : 1;	/* FLOW_OLDER_BIT */
	uint32_t round;		/* the last picture that had it, or the one before it opened */
	uint16_t host_idx;
	uint16_t host_gen;
	uint16_t src_mac, dst_mac;
	uint8_t  country;
	uint8_t  dir;
	uint8_t  in_idx, out_idx;
};

#define CONN_MIN 1024
#define CONN_MAX 16384

static struct conn_entry *conn_tbl;
static uint32_t conn_cap, conn_n, conn_round;

static struct conn_entry *conn_slot(struct conn_entry *t, uint32_t cap, uint32_t ct_id)
{
	uint32_t i = ct_id & (cap - 1);

	while (t[i].ct_id && t[i].ct_id != ct_id)
		i = (i + 1) & (cap - 1);
	return &t[i];
}

static struct conn_entry *conn_get(uint32_t ct_id)
{
	struct conn_entry *e = conn_tbl && ct_id ? conn_slot(conn_tbl, conn_cap, ct_id) : NULL;

	return e && e->ct_id ? e : NULL;
}

/* a new one; never more than three quarters full. NULL: no room */
static struct conn_entry *conn_add(uint32_t ct_id)
{
	if (!conn_tbl || !ct_id) return NULL;
	if (conn_n >= conn_cap / 4 * 3) {
		struct conn_entry *t = conn_cap < CONN_MAX ? calloc(conn_cap * 2, sizeof(*t)) : NULL;

		if (!t) return NULL;
		for (uint32_t i = 0; i < conn_cap; i++)
			if (conn_tbl[i].ct_id)
				*conn_slot(t, conn_cap * 2, conn_tbl[i].ct_id) = conn_tbl[i];
		free(conn_tbl);
		conn_tbl = t;
		conn_cap *= 2;
	}

	struct conn_entry *e = conn_slot(conn_tbl, conn_cap, ct_id);
	e->ct_id = ct_id;
	conn_n++;
	return e;
}

static void conn_del(struct conn_entry *e)
{
	uint32_t mask = conn_cap - 1, hole = (uint32_t)(e - conn_tbl);

	/* what had to go past it moves up */
	for (uint32_t i = (hole + 1) & mask; conn_tbl[i].ct_id; i = (i + 1) & mask)
		if (((i - conn_tbl[i].ct_id) & mask) >= ((i - hole) & mask)) {
			conn_tbl[hole] = conn_tbl[i];
			hole = i;
		}
	memset(&conn_tbl[hole], 0, sizeof(*conn_tbl));
	conn_n--;
}

static void flow_since(struct flow_entry *f, uint32_t start, bool older)
{
	f->start = start;
	f->result = (f->result & (uint8_t)~FLOW_OLDER_BIT) | (older ? FLOW_OLDER_BIT : 0);
}

/* When a connection that is there already started. If nobody saw that: it was
 * before it was first seen, which is now at the latest */
static void conn_since(uint32_t ct_id, struct flow_entry *f)
{
	const struct conn_entry *e = conn_get(ct_id);
	const struct track_entry *t = track_get(ct_id);

	if (e && (!e->older || !t)) flow_since(f, e->start, e->older);
	else if (t) flow_since(f, t->ts, t->older);
	else flow_since(f, mono_now(), true);
}

/* ------------------------------------------------------------------ */
/*  Settings                                                          */
/* ------------------------------------------------------------------ */

enum { MODE_OFF = 0, MODE_BLOCKED = 1, MODE_ALL = 2 };
static int record_mode = MODE_BLOCKED;

static const char *mode_str(int m)
{
	switch (m) {
	case MODE_OFF:     return "off";
	case MODE_BLOCKED: return "blocked";
	case MODE_ALL:     return "all";
	default:           return "blocked";
	}
}

static int mode_from_str(const char *s)
{
	if (!s) return -1;
	if (!strcmp(s, "off"))     return MODE_OFF;
	if (!strcmp(s, "blocked")) return MODE_BLOCKED;
	if (!strcmp(s, "all"))     return MODE_ALL;
	return -1;
}

/* ------------------------------------------------------------------ */
/*  Error / health counters                                           */
/* ------------------------------------------------------------------ */

static uint64_t events_lost;
static bool ct_ok;
static bool kmsg_ok;

/* ------------------------------------------------------------------ */
/*  Which side of a flow is ours                                       */
/*                                                                     */
/*  Ours: the router's own addresses and every network routed to an    */
/*  interface without a default route, in any routing table. That      */
/*  takes in the LANs with their public IPv6 and the router behind a   */
/*  PPPoE passthrough, whose address and prefix have routes to its     */
/*  port. Read again when older than OWN_AGE, so a new address counts. */
/* ------------------------------------------------------------------ */

#define MAX_LOCALS 64
#define IFACE_NONE 0

struct local_subnet {
	uint8_t addr[16];
	uint8_t bits;
	uint8_t family;
};

static bool parse_cidr(const char *s, struct local_subnet *out)
{
	char buf[INET6_ADDRSTRLEN];
	const char *slash = strchr(s, '/');

	if (!slash || slash == s || (size_t)(slash - s) >= sizeof(buf))
		return false;

	memcpy(buf, s, slash - s);
	buf[slash - s] = '\0';

	int bits = atoi(slash + 1);

	memset(out, 0, sizeof(*out));

	if (strchr(buf, ':')) {
		if (bits < 0 || bits > 128) return false;
		if (inet_pton(AF_INET6, buf, out->addr) != 1) return false;
		out->family = AF_INET6;
	} else {
		if (bits < 0 || bits > 32) return false;
		if (inet_pton(AF_INET, buf, out->addr) != 1) return false;
		out->family = AF_INET;
	}

	out->bits = (uint8_t)bits;
	return true;
}

static void mask_subnet(struct local_subnet *s)
{
	int full = s->bits / 8;
	int extra = s->bits % 8;
	int len = (s->family == AF_INET6) ? 16 : 4;

	if (extra > 0) {
		s->addr[full] &= (uint8_t)(0xFF << (8 - extra));
		full++;
	}
	for (int i = full; i < len; i++)
		s->addr[i] = 0;
}

static bool is_link_local_v6(const struct local_subnet *s)
{
	return s->family == AF_INET6 && s->addr[0] == 0xfe &&
	       (s->addr[1] & 0xc0) == 0x80;
}

static bool subnet_eq(const struct local_subnet *a, const struct local_subnet *b)
{
	if (a->family != b->family || a->bits != b->bits)
		return false;
	int len = (a->family == AF_INET6) ? 16 : 4;
	return memcmp(a->addr, b->addr, len) == 0;
}

static bool addr_in_locals(const uint8_t *addr, uint8_t family,
			   const struct local_subnet *nets, int n)
{
	for (int i = 0; i < n; i++) {
		if (nets[i].family != family)
			continue;
		int full = nets[i].bits / 8;
		int extra = nets[i].bits % 8;

		if (full > 0 && memcmp(addr, nets[i].addr, full))
			continue;
		if (extra > 0) {
			uint8_t mask = (uint8_t)(0xFF << (8 - extra));
			if ((addr[full] & mask) != (nets[i].addr[full] & mask))
				continue;
		}
		return true;
	}
	return false;
}

#define OWN_MAX      256
#define OWN_ROUTES   1024
#define OWN_WANS     16
#define OWN_AGE      30

static struct local_subnet own_nets[OWN_MAX];
static uint8_t own_if[OWN_MAX];		/* the interface there (name_table); 0: the router itself */
static uint8_t own_wan_if[2];		/* IPv4, IPv6: where the Internet is, when there is one such place */
static int own_n;
static uint32_t own_at;
static bool own_read;

struct own_route { struct local_subnet net; int oif; bool mine; };
struct own_ctx {
	struct own_route *r;
	int n, wan[OWN_WANS], n_wan;
	int def[2];		/* IPv4, IPv6: the interface of the default route; -1: there are several */
};

static void own_wan(struct own_ctx *cx, int oif, int family)
{
	int *def = &cx->def[family == AF_INET6];

	if (oif) *def = !*def || *def == oif ? oif : -1;
	for (int i = 0; i < cx->n_wan; i++)
		if (cx->wan[i] == oif) return;
	if (oif && cx->n_wan < OWN_WANS)
		cx->wan[cx->n_wan++] = oif;
}

static int own_route_cb(const struct nlmsghdr *nlh, void *data)
{
	struct own_ctx *cx = data;
	const struct rtmsg *rt = mnl_nlmsg_get_payload(nlh);
	const struct nlattr *attr;
	struct own_route r = { .oif = 0 };
	const struct rtnexthop *nh = NULL;
	int nhlen = 0;

	if (nlh->nlmsg_type != RTM_NEWROUTE ||
	    (rt->rtm_family != AF_INET && rt->rtm_family != AF_INET6))
		return MNL_CB_OK;

	mnl_attr_for_each(attr, nlh, sizeof(*rt)) {
		size_t len = mnl_attr_get_payload_len(attr);

		switch (mnl_attr_get_type(attr)) {
		case RTA_DST:
			if (len == (rt->rtm_family == AF_INET6 ? 16u : 4u))
				memcpy(r.net.addr, mnl_attr_get_payload(attr), len);
			break;
		case RTA_OIF:
			if (len == 4) r.oif = (int)mnl_attr_get_u32(attr);
			break;
		case RTA_MULTIPATH:
			nh = mnl_attr_get_payload(attr);
			nhlen = (int)len;
			break;
		}
	}
	r.net.family = rt->rtm_family;
	r.net.bits = rt->rtm_dst_len;
	r.mine = rt->rtm_type == RTN_LOCAL;

	if (rt->rtm_dst_len == 0) {
		if (rt->rtm_type != RTN_UNICAST) return MNL_CB_OK;
		own_wan(cx, r.oif, rt->rtm_family);
		for (; nh && RTNH_OK(nh, nhlen); nhlen -= RTNH_ALIGN(nh->rtnh_len), nh = RTNH_NEXT(nh))
			own_wan(cx, nh->rtnh_ifindex, rt->rtm_family);
	} else if ((r.mine || rt->rtm_type == RTN_UNICAST) && cx->n < OWN_ROUTES) {
		cx->r[cx->n++] = r;
	}

	return MNL_CB_OK;
}

static uint8_t if_name_idx(int oif)
{
	char name[IF_NAMESIZE];

	return oif > 0 && if_indextoname((unsigned)oif, name) ? name_intern(name, strlen(name)) : 0;
}

static void own_add(struct local_subnet *net, uint8_t iface)
{
	mask_subnet(net);
	for (int i = 0; i < own_n; i++)
		if (subnet_eq(&own_nets[i], net)) return;
	if (own_n < OWN_MAX) {
		own_if[own_n] = iface;
		own_nets[own_n++] = *net;
	}
}

static void own_set(struct own_ctx *cx)
{
	own_n = 0;
	for (int i = 0; i < cx->n; i++) {
		bool wan = false;
		for (int k = 0; k < cx->n_wan; k++)
			if (cx->wan[k] == cx->r[i].oif) wan = true;
		if (cx->r[i].mine || !wan)
			own_add(&cx->r[i].net, cx->r[i].mine ? 0 : if_name_idx(cx->r[i].oif));
	}
	for (int i = 0; i < 2; i++)
		own_wan_if[i] = if_name_idx(cx->def[i]);
	own_at = mono_now();
	own_read = true;
}

/* all routes or neighbours the kernel has. false: it did not tell them all */
static bool rt_dump(uint16_t type, mnl_cb_t cb, void *data)
{
	char buf[MNL_SOCKET_BUFFER_SIZE];
	struct mnl_socket *nl = mnl_socket_open(NETLINK_ROUTE);
	int r = MNL_CB_ERROR;

	if (nl && mnl_socket_bind(nl, 0, MNL_SOCKET_AUTOPID) >= 0) {
		struct timeval tv = { .tv_sec = 1 };
		setsockopt(mnl_socket_get_fd(nl), SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

		struct nlmsghdr *nlh = mnl_nlmsg_put_header(buf);
		nlh->nlmsg_type = type;
		nlh->nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
		nlh->nlmsg_seq = 1;
		/* both begin with the family: any */
		mnl_nlmsg_put_extra_header(nlh, type == RTM_GETROUTE ? sizeof(struct rtmsg) : sizeof(struct ndmsg));

		if (mnl_socket_sendto(nl, nlh, nlh->nlmsg_len) >= 0) {
			unsigned int portid = mnl_socket_get_portid(nl);
			ssize_t n;
			while ((n = mnl_socket_recvfrom(nl, buf, sizeof(buf))) > 0) {
				r = mnl_cb_run(buf, n, 1, portid, cb, data);
				if (r <= MNL_CB_STOP) break;
			}
		}
	}
	if (nl) mnl_socket_close(nl);
	return r == MNL_CB_STOP;
}

static void own_refresh(uint32_t age)
{
	if (own_read && mono_now() - own_at < age)
		return;

	struct own_ctx cx = { .r = calloc(OWN_ROUTES, sizeof(struct own_route)) };

	/* not before the next time, also when it fails */
	own_at = mono_now();
	own_read = true;
	if (cx.r && rt_dump(RTM_GETROUTE, own_route_cb, &cx))
		own_set(&cx);
	free(cx.r);
}

/* the interface where an address of ours is, by the longest route. 0: the
 * router itself, or unknown */
static uint8_t own_iface(const uint8_t *addr, uint8_t family)
{
	int best = -1;

	for (int i = 0; i < own_n; i++)
		if ((best < 0 || own_nets[i].bits > own_nets[best].bits) && addr_in_locals(addr, family, &own_nets[i], 1))
			best = i;
	return best < 0 ? 0 : own_if[best];
}

/* ------------------------------------------------------------------ */
/*  The devices behind our addresses, by the kernel's neighbour table.  */
/*  A device keeps its MAC while its addresses change, IPv6 ones daily. */
/* ------------------------------------------------------------------ */

#define MAC_MAX   1024
#define NEIGH_MAX 512

static uint8_t mac_tbl[MAC_MAX][6];	/* from 1 on */
static uint16_t mac_n;
static struct neigh { uint8_t addr[16]; uint8_t family; uint16_t mac; } *neighs;
static int neigh_n;
static uint32_t neigh_at;
static bool neigh_read;

static uint16_t mac_intern(const uint8_t *mac)
{
	static const uint8_t none[6];

	if (!memcmp(mac, none, 6)) return 0;
	for (uint16_t i = 1; i <= mac_n; i++)
		if (!memcmp(mac_tbl[i], mac, 6)) return i;
	if (mac_n == MAC_MAX - 1) return 0;
	memcpy(mac_tbl[++mac_n], mac, 6);
	return mac_n;
}

static struct neigh *neigh_find(const uint8_t *addr, uint8_t family)
{
	for (int i = 0; i < neigh_n; i++)
		if (neighs[i].family == family && !memcmp(neighs[i].addr, addr, 16)) return &neighs[i];
	return NULL;
}

static int neigh_cb(const struct nlmsghdr *nlh, void *data)
{
	const struct ndmsg *nd = mnl_nlmsg_get_payload(nlh);
	const struct nlattr *attr;
	uint8_t addr[16] = { 0 };
	const uint8_t *mac = NULL;
	size_t want = nd->ndm_family == AF_INET6 ? 16 : 4;
	bool ok = false;

	(void)data;
	if (nlh->nlmsg_type != RTM_NEWNEIGH || (nd->ndm_family != AF_INET && nd->ndm_family != AF_INET6))
		return MNL_CB_OK;
	mnl_attr_for_each(attr, nlh, sizeof(*nd)) {
		size_t len = mnl_attr_get_payload_len(attr);

		if (mnl_attr_get_type(attr) == NDA_DST && len == want) {
			memcpy(addr, mnl_attr_get_payload(attr), len);
			ok = true;
		} else if (mnl_attr_get_type(attr) == NDA_LLADDR && len == 6) {
			mac = mnl_attr_get_payload(attr);
		}
	}
	if (!ok || !mac || mac[0] & 1) return MNL_CB_OK;

	struct neigh *e = neigh_find(addr, nd->ndm_family);
	if (!e) {
		/* what is gone long ago makes room; the next look brings the rest */
		if (neigh_n == NEIGH_MAX) neigh_n = 0;
		e = &neighs[neigh_n++];
		memcpy(e->addr, addr, 16);
		e->family = nd->ndm_family;
	}
	e->mac = mac_intern(mac);
	return MNL_CB_OK;
}

static void neigh_refresh(uint32_t age)
{
	if (neigh_read && mono_now() - neigh_at < age) return;
	neigh_at = mono_now();
	neigh_read = true;
	if (!neighs) neighs = calloc(NEIGH_MAX, sizeof(*neighs));
	if (neighs) rt_dump(RTM_GETNEIGH, neigh_cb, NULL);
}

static uint16_t neigh_mac(const uint8_t *addr, uint8_t family)
{
	const struct neigh *e;

	neigh_refresh(OWN_AGE);
	if (!(e = neigh_find(addr, family))) {
		neigh_refresh(5);
		e = neigh_find(addr, family);
	}
	return e ? e->mac : 0;
}

static enum flow_dir dir_of(const struct flow_entry *f, const struct local_subnet *nets, int n)
{
	bool sl = addr_in_locals(f->src, f->family, nets, n);
	bool dl = addr_in_locals(f->dst, f->family, nets, n);

	return sl ? (dl ? DIR_INTERNAL : DIR_OUTGOING) : dl ? DIR_INCOMING : DIR_ANY;
}

/* The direction kept in the record; for one that has none, by the caller's
 * networks. DIR_ANY: neither side is known to be ours. The filter and the
 * answer both take it from here. */
static enum flow_dir flow_direction(const struct flow_entry *f,
				    const struct local_subnet *nets, int n)
{
	return f->dir ? f->dir : dir_of(f, nets, n);
}

static bool addr_private(const uint8_t *addr, uint8_t family)
{
	return family == AF_INET6 ? geoip_is_private6(addr) : geoip_is_private4(addr);
}

/* the country and the name belong to the source, not the destination */
static bool remote_is_src(const struct flow_entry *f)
{
	return f->dir == DIR_INCOMING ||
	       (f->dir == DIR_ANY && addr_private(f->dst, f->family) && !addr_private(f->src, f->family));
}

static void history_named(const struct flow_entry *old, struct flow_entry *f);
static void conn_named(const struct sni_entry *e);

/* a name that came after its connection was recorded, as it mostly does */
#define SNI_LOOK_BACK 512
static void sni_learned(const struct sni_entry *e)
{
	/* one for each connection, and by the name that it asked for */
	if (!addr_private(e->dst, e->family)) app_count(dns_host_app[e->host_idx]);
	for (uint32_t i = 0; i < ring_count && i < SNI_LOOK_BACK; i++) {
		struct flow_entry *f = &ring[(ring_head - 1 - i) & ring_mask];

		if (!(f->result & FLOW_LATE_BIT) && f->start + 60 < e->ts) break;
		if (f->sport != e->sport || f->dport != 443 || f->proto != IPPROTO_TCP || f->family != e->family ||
		    f->end || f->result & FLOW_BLOCKED || memcmp(f->src, e->src, 16) || memcmp(f->dst, e->dst, 16))
			continue;
		if (f->dir != DIR_INTERNAL && !remote_is_src(f)) {
			struct flow_entry old = *f;
			f->hostname_idx = e->host_idx;
			f->hostname_gen = e->host_gen;
			history_named(&old, f);
		}
		break;
	}
	conn_named(e);
}

/* a connection starts or has ended: an older one's name is not its name */
static void sni_forget(const struct flow_entry *f, uint32_t age)
{
	struct sni_entry *e = f->proto == IPPROTO_TCP && f->dport == 443 ?
		sni_find(f->src, f->dst, f->sport, f->family, false) : NULL;

	if (e && mono_now() - e->ts >= age)
		e->family = 0;
}

static void flow_enrich(struct flow_entry *f)
{
	own_refresh(OWN_AGE);
	f->dir = dir_of(f, own_nets, own_n);
	if (f->dir == DIR_ANY) {
		/* an address that is new, perhaps */
		own_refresh(2);
		f->dir = dir_of(f, own_nets, own_n);
	}

	const uint8_t *remote = remote_is_src(f) ? f->src : f->dst;

	f->hostname_idx = dns_cache_get(remote, f->family);
	if (f->hostname_idx && f->hostname_idx < dns_host_cap)
		f->hostname_gen = dns_host_gen[f->hostname_idx];
	/* the name the client asked this very connection for */
	if (f->proto == IPPROTO_TCP && f->dport == 443 && f->dir != DIR_INTERNAL && !remote_is_src(f)) {
		const struct sni_entry *e = sni_find(f->src, f->dst, f->sport, f->family, false);

		if (e && e->host_gen == dns_host_gen[e->host_idx]) {
			f->hostname_idx = e->host_idx;
			f->hostname_gen = e->host_gen;
		}
	}
	f->dst_country = f->dir == DIR_INTERNAL ? 0 : geoip_country(remote, f->family);

	/* the two sides; what the firewall's log line says goes first */
	for (int dst = 0; dst < 2; dst++) {
		const uint8_t *addr = dst ? f->dst : f->src;
		uint8_t *iface = dst ? &f->out_idx : &f->in_idx;
		bool ours = f->dir == DIR_INTERNAL || (dst ? f->dir == DIR_INCOMING : f->dir == DIR_OUTGOING);

		if (!*iface && f->dir)
			*iface = ours ? own_iface(addr, f->family) : own_wan_if[f->family == AF_INET6];
		if (ours && own_iface(addr, f->family))
			*(dst ? &f->dst_mac : &f->src_mac) = neigh_mac(addr, f->family);
	}
}

/* ------------------------------------------------------------------ */
/*  Conntrack netlink parsing                                         */
/* ------------------------------------------------------------------ */

struct ct_parsed {
	uint8_t  family;
	uint8_t  proto;
	uint8_t  src[16];
	uint8_t  dst[16];
	uint16_t sport;
	uint16_t dport;
	uint32_t status;
	uint32_t ct_id;
	uint32_t timeout;
};

static int parse_ip(const struct nlattr *nest, struct ct_parsed *ct)
{
	const struct nlattr *attr;

	mnl_attr_for_each_nested(attr, nest) {
		switch (mnl_attr_get_type(attr)) {
		case CTA_IP_V4_SRC:
			memcpy(ct->src, mnl_attr_get_payload(attr), 4);
			ct->family = AF_INET;
			break;
		case CTA_IP_V4_DST:
			memcpy(ct->dst, mnl_attr_get_payload(attr), 4);
			break;
		case CTA_IP_V6_SRC:
			memcpy(ct->src, mnl_attr_get_payload(attr), 16);
			ct->family = AF_INET6;
			break;
		case CTA_IP_V6_DST:
			memcpy(ct->dst, mnl_attr_get_payload(attr), 16);
			break;
		}
	}

	return MNL_CB_OK;
}

static int parse_proto(const struct nlattr *nest, struct ct_parsed *ct)
{
	const struct nlattr *attr;

	mnl_attr_for_each_nested(attr, nest) {
		switch (mnl_attr_get_type(attr)) {
		case CTA_PROTO_NUM:
			ct->proto = mnl_attr_get_u8(attr);
			break;
		case CTA_PROTO_SRC_PORT:
			ct->sport = ntohs(mnl_attr_get_u16(attr));
			break;
		case CTA_PROTO_DST_PORT:
			ct->dport = ntohs(mnl_attr_get_u16(attr));
			break;
		}
	}

	return MNL_CB_OK;
}

static int parse_tuple(const struct nlattr *nest, struct ct_parsed *ct)
{
	const struct nlattr *attr;

	mnl_attr_for_each_nested(attr, nest) {
		switch (mnl_attr_get_type(attr)) {
		case CTA_TUPLE_IP:   parse_ip(attr, ct); break;
		case CTA_TUPLE_PROTO: parse_proto(attr, ct); break;
		}
	}

	return MNL_CB_OK;
}

/* ------------------------------------------------------------------ */
/*  Conntrack netlink socket                                          */
/* ------------------------------------------------------------------ */

static struct mnl_socket *ct_nl;
static struct uloop_fd ct_ufd;

static bool ct_dumping;
static bool ct_ends;	/* the ends of connections, too: nobody needs them for the counts alone */

/* a connection that began: TCP 443 counts when its name is known (sni_learned) */
static void app_began(const struct flow_entry *f)
{
	if ((f->proto != IPPROTO_TCP && f->proto != IPPROTO_UDP) || f->dir == DIR_INTERNAL || remote_is_src(f) ||
	    (f->proto == IPPROTO_TCP && f->dport == 443 && sni_ok)) return;
	app_count(flow_app(f));
}

/* a message's connection. false: nothing anybody wants to see */
static bool ct_flow(const struct nlmsghdr *nlh, struct ct_parsed *ct, struct flow_entry *f)
{
	struct nfgenmsg *nfg = mnl_nlmsg_get_payload(nlh);
	const struct nlattr *attr;

	memset(ct, 0, sizeof(*ct));
	ct->family = nfg->nfgen_family;

	mnl_attr_for_each(attr, nlh, sizeof(*nfg)) {
		switch (mnl_attr_get_type(attr)) {
		case CTA_TUPLE_ORIG:
			parse_tuple(attr, ct);
			break;
		case CTA_STATUS:
			ct->status = ntohl(mnl_attr_get_u32(attr));
			break;
		case CTA_TIMEOUT:
			ct->timeout = ntohl(mnl_attr_get_u32(attr));
			break;
		case CTA_ID:
			ct->ct_id = ntohl(mnl_attr_get_u32(attr));
			break;
		}
	}

	memset(f, 0, sizeof(*f));
	f->family = ct->family;
	f->proto = ct->proto;
	memcpy(f->src, ct->src, 16);
	memcpy(f->dst, ct->dst, 16);
	f->sport = ct->sport;
	f->dport = ct->dport;
	f->result = FLOW_ALLOWED;
	if (ct->status & (IPS_OFFLOAD | IPS_HW_OFFLOAD))
		f->result |= FLOW_OFFLOAD_BIT;

	return !should_skip(f);
}

static void conn_opened(uint32_t ct_id, const struct flow_entry *f);
static void conn_closed(uint32_t ct_id, const struct flow_entry *f);
static void history_ended(struct flow_entry *f);

static int ct_data_cb(const struct nlmsghdr *nlh, void *data)
{
	(void)data;

	int type = NFNL_MSG_TYPE(nlh->nlmsg_type);
	struct ct_parsed ct;
	struct flow_entry f;
	uint32_t now = mono_now();

	const bool keep = record_mode == MODE_ALL || conn_tbl, began = type == IPCTNL_MSG_CT_NEW && !ct_dumping;

	if ((!keep && !began) || !ct_flow(nlh, &ct, &f))
		return MNL_CB_OK;
	if (!keep) {
		own_refresh(OWN_AGE);
		f.dir = dir_of(&f, own_nets, own_n);
		f.hostname_idx = dns_cache_get(f.dst, f.family);
		if (f.hostname_idx && f.hostname_idx < dns_host_cap) f.hostname_gen = dns_host_gen[f.hostname_idx];
		app_began(&f);
		return MNL_CB_OK;
	}

	if (type == IPCTNL_MSG_CT_NEW && !ct_dumping)
		sni_forget(&f, SNI_FRESH + 1);
	flow_enrich(&f);
	if (began)
		app_began(&f);
	if (type == IPCTNL_MSG_CT_DELETE)
		sni_forget(&f, 0);

	if (type == IPCTNL_MSG_CT_NEW && !ct_dumping)
		f.start = now;
	else
		conn_since(ct.ct_id, &f);
	if (type == IPCTNL_MSG_CT_NEW) {
		conn_opened(ct.ct_id, &f);
		if (f.start != now)
			f.result |= FLOW_LATE_BIT;
		if (record_mode == MODE_ALL)
			track_put(ct.ct_id, ring_write(&f), f.start, f.result & FLOW_OLDER_BIT);
	} else if (type == IPCTNL_MSG_CT_DELETE) {
		uint32_t ridx, start_ts;

		conn_closed(ct.ct_id, &f);
		if (record_mode != MODE_ALL)
			return MNL_CB_OK;

		if (track_pop(ct.ct_id, &ridx, &start_ts)) {
			struct flow_entry *rf = &ring[ridx & ring_mask];

			if (rf->end == 0 && rf->proto == ct.proto &&
			    rf->sport == ct.sport && rf->dport == ct.dport &&
			    !memcmp(rf->src, ct.src, 16) &&
			    !memcmp(rf->dst, ct.dst, 16)) {
				rf->end = now;
				if (ct.status & (IPS_OFFLOAD | IPS_HW_OFFLOAD))
					rf->result |= FLOW_OFFLOAD_BIT;
				history_ended(rf);
				return MNL_CB_OK;
			}
		}

		f.end = now;
		if (f.start != now)
			f.result |= FLOW_LATE_BIT;
		ring_write(&f);
	}

	return MNL_CB_OK;
}

static void news_lost(void);

static void ct_read_cb(struct uloop_fd *u, unsigned int events)
{
	(void)u; (void)events;

	char buf[MNL_SOCKET_BUFFER_SIZE];
	ssize_t ret;

	while ((ret = mnl_socket_recvfrom(ct_nl, buf, sizeof(buf))) > 0)
		mnl_cb_run(buf, ret, 0, 0, ct_data_cb, NULL);

	if (ret < 0 && errno == ENOBUFS) {
		events_lost++;
		news_lost();
	}
}

static void ct_close(void)
{
	if (!ct_nl) return;
	uloop_fd_delete(&ct_ufd);
	mnl_socket_close(ct_nl);
	ct_nl = NULL;
	ct_ok = false;
}

/* open, with the events that are needed now */
static int ct_open(void)
{
	bool ends = record_mode == MODE_ALL || conn_tbl;

	if (ct_nl && ct_ends == ends) return 0;
	ct_close();
	ct_ends = ends;

	ct_nl = mnl_socket_open(NETLINK_NETFILTER);
	if (!ct_nl)
		return -1;

	unsigned int groups =
		(1 << (NFNLGRP_CONNTRACK_NEW - 1)) |
		(ends ? 1 << (NFNLGRP_CONNTRACK_DESTROY - 1) : 0);

	if (mnl_socket_bind(ct_nl, groups, MNL_SOCKET_AUTOPID) < 0) {
		mnl_socket_close(ct_nl);
		ct_nl = NULL;
		return -1;
	}

	int fd = mnl_socket_get_fd(ct_nl);
	int flags = fcntl(fd, F_GETFL, 0);
	fcntl(fd, F_SETFL, flags | O_NONBLOCK);

	int bufsize = 256 * 1024;
	setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &bufsize, sizeof(bufsize));

	ct_ufd.fd = fd;
	ct_ufd.cb = ct_read_cb;
	uloop_fd_add(&ct_ufd, ULOOP_READ);

	ct_ok = true;
	return 0;
}

/* ------------------------------------------------------------------ */
/*  Initial conntrack table dump (separate socket, dedup with track)  */
/* ------------------------------------------------------------------ */

/* every connection the kernel knows now -> cb. false: it could not be asked */
static bool ct_scan(mnl_cb_t cb, void *data)
{
	char buf[MNL_SOCKET_BUFFER_SIZE];
	struct mnl_socket *nl = mnl_socket_open(NETLINK_NETFILTER);
	struct timeval tv = { .tv_sec = 5 };
	bool ok = false;

	if (!nl) return false;
	if (mnl_socket_bind(nl, 0, MNL_SOCKET_AUTOPID) >= 0) {
		setsockopt(mnl_socket_get_fd(nl), SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

		struct nlmsghdr *nlh = mnl_nlmsg_put_header(buf);
		nlh->nlmsg_type = (NFNL_SUBSYS_CTNETLINK << 8) | IPCTNL_MSG_CT_GET;
		nlh->nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
		nlh->nlmsg_seq = 1;
		struct nfgenmsg *nfh = mnl_nlmsg_put_extra_header(nlh, sizeof(*nfh));
		nfh->nfgen_family = AF_UNSPEC;
		nfh->version = NFNETLINK_V0;
		nfh->res_id = 0;

		if (mnl_socket_sendto(nl, nlh, nlh->nlmsg_len) >= 0) {
			unsigned int portid = mnl_socket_get_portid(nl);
			ssize_t n;
			int r = MNL_CB_OK;

			while (r > MNL_CB_STOP && (n = mnl_socket_recvfrom(nl, buf, sizeof(buf))) > 0)
				r = mnl_cb_run(buf, n, 1, portid, cb, data);
			ok = r == MNL_CB_STOP;
		}
	}
	mnl_socket_close(nl);
	return ok;
}

static void ct_dump(void)
{
	int saved_mode = record_mode;

	record_mode = MODE_ALL;
	ct_dumping = true;
	ct_scan(ct_data_cb, NULL);
	record_mode = saved_mode;
	ct_dumping = false;
}

/* ------------------------------------------------------------------ */
/*  Blocked-packet log reader (/dev/kmsg)                             */
/* ------------------------------------------------------------------ */

static struct uloop_fd kmsg_ufd;
static int kmsg_fd = -1;

static void parse_blocked_line(const char *msg)
{
	if (record_mode == MODE_OFF)
		return;

	if (!strstr(msg, "SRC=") || !strstr(msg, "DST="))
		return;

	const char *in_mark = strstr(msg, "IN=");
	if (!in_mark || in_mark == msg)
		return;

	size_t plen = (size_t)(in_mark - msg);

	while (plen > 0 && msg[plen - 1] == ' ')
		plen--;

	if (plen < 2 || msg[plen - 1] != ':')
		return;

	const char *rname = NULL;
	size_t rname_len = 0;

	if (plen > 12 && !memcmp(msg, "flows drop ", 11)) {
		rname = msg + 11;
		rname_len = plen - 12;
	} else if (plen > 14 && !memcmp(msg, "flows reject ", 13)) {
		rname = msg + 13;
		rname_len = plen - 14;
	} else if (!memcmp(msg, "drop ", 5) || !memcmp(msg, "reject ", 7)) {
		size_t off = (msg[0] == 'd') ? 5 : 7;
		const char *end = msg + plen;

		if (plen > off + 4 && !memcmp(end - 4, " in:", 4))
			;
		else if (plen > off + 5 && !memcmp(end - 5, " out:", 5))
			;
		else if (plen > off + 9 && !memcmp(end - 9, " forward:", 9))
			;
		else if (plen > off + 10 && !memcmp(end - 10, " ct state:", 10))
			;
		else
			return;
	} else {
		return;
	}

	uint8_t nidx = name_intern(rname, rname_len);

	struct flow_entry f;
	memset(&f, 0, sizeof(f));
	f.result = FLOW_BLOCKED;
	f.name_idx = nidx;
	f.start = mono_now();
	f.end = f.start;

	const char *s = strstr(msg, "SRC=") + 4;
	char buf[64];
	int i = 0;
	while (s[i] && s[i] != ' ' && i < 63) i++;
	memcpy(buf, s, i);
	buf[i] = '\0';

	if (strchr(buf, ':')) {
		f.family = AF_INET6;
		inet_pton(AF_INET6, buf, f.src);
	} else {
		f.family = AF_INET;
		inet_pton(AF_INET, buf, f.src);
	}

	s = strstr(msg, "DST=") + 4;
	i = 0;
	while (s[i] && s[i] != ' ' && i < 63) i++;
	memcpy(buf, s, i);
	buf[i] = '\0';

	if (f.family == AF_INET6)
		inet_pton(AF_INET6, buf, f.dst);
	else
		inet_pton(AF_INET, buf, f.dst);

	const char *pr = strstr(msg, "PROTO=");
	if (pr) {
		pr += 6;
		if (!strncmp(pr, "TCP", 3))       f.proto = 6;
		else if (!strncmp(pr, "UDP", 3))  f.proto = 17;
		else if (!strncmp(pr, "ICMPv6", 6)) f.proto = 58;
		else if (!strncmp(pr, "ICMP", 4)) f.proto = 1;
		else f.proto = (uint8_t)atoi(pr);
	}

	const char *sp = strstr(msg, "SPT=");
	if (sp) f.sport = (uint16_t)atoi(sp + 4);

	const char *dp = strstr(msg, "DPT=");
	if (dp) f.dport = (uint16_t)atoi(dp + 4);

	if (should_skip(&f))
		return;

	/* parse IN= and OUT= interface names */
	{
		const char *inv = in_mark + 3;
		int ilen = 0;
		while (inv[ilen] && inv[ilen] != ' ' && ilen < 63) ilen++;
		if (ilen > 0)
			f.in_idx = name_intern(inv, (size_t)ilen);

		const char *outp = strstr(msg, "OUT=");
		if (outp) {
			outp += 4;
			int olen = 0;
			while (outp[olen] && outp[olen] != ' ' && olen < 63) olen++;
			if (olen > 0)
				f.out_idx = name_intern(outp, (size_t)olen);
		}
	}

	flow_enrich(&f);

	if (rname) {
		uint32_t di = dedup_head++ & (DEDUP_CAP - 1);
		memcpy(dedup_ring[di].src, f.src, 16);
		memcpy(dedup_ring[di].dst, f.dst, 16);
		dedup_ring[di].sport = f.sport;
		dedup_ring[di].dport = f.dport;
		dedup_ring[di].proto = f.proto;
		dedup_ring[di].family = f.family;
		dedup_ring[di].ts = f.start;
	} else {
		for (int i = 0; i < DEDUP_CAP; i++) {
			struct dedup_key *d = &dedup_ring[i];
			if (d->ts && (f.start - d->ts) <= 1 &&
			    d->family == f.family && d->proto == f.proto &&
			    d->sport == f.sport && d->dport == f.dport &&
			    !memcmp(d->src, f.src, 16) &&
			    !memcmp(d->dst, f.dst, 16))
				return;
		}
	}

	ring_write(&f);
}

static void kmsg_read_cb(struct uloop_fd *u, unsigned int events)
{
	(void)u; (void)events;

	char buf[4096], decoded[4096];
	ssize_t n;

	while ((n = read(kmsg_fd, buf, sizeof(buf) - 1)) > 0) {
		buf[n] = '\0';
		char *semi = strchr(buf, ';');
		if (!semi) continue;
		char *msg = semi + 1;
		if (*msg == ' ') continue;
		char *nl = strchr(msg, '\n');
		if (nl) *nl = '\0';
		kmsg_unescape(decoded, msg, strlen(msg));
		parse_blocked_line(decoded);
	}
}

static void kmsg_close(void)
{
	if (kmsg_fd < 0) return;
	uloop_fd_delete(&kmsg_ufd);
	close(kmsg_fd);
	kmsg_fd = -1;
	kmsg_ok = false;
}

static int kmsg_open(void)
{
	kmsg_close();

	kmsg_fd = open("/dev/kmsg", O_RDONLY | O_NONBLOCK);
	if (kmsg_fd < 0)
		return -1;

	lseek(kmsg_fd, 0, SEEK_END);

	kmsg_ufd.fd = kmsg_fd;
	kmsg_ufd.cb = kmsg_read_cb;
	uloop_fd_add(&kmsg_ufd, ULOOP_READ);

	kmsg_ok = true;
	return 0;
}

/* ------------------------------------------------------------------ */
/*  ubus methods                                                      */
/* ------------------------------------------------------------------ */

static struct ubus_context *ubus_ctx;
static struct blob_buf b;

static const char *fmt_addr(const struct flow_entry *f, int which,
			    char *buf, size_t len)
{
	const uint8_t *addr = (which == 0) ? f->src : f->dst;
	int af = (f->family == AF_INET6) ? AF_INET6 : AF_INET;
	inet_ntop(af, addr, buf, len);
	return buf;
}

static const char *const PROTO_NAMES[] = { "other", "tcp", "udp", "icmp", "icmpv6" };
#define NUM_PROTOS 5

static unsigned proto_idx(uint8_t proto)
{
	return proto == 6 ? 1 : proto == 17 ? 2 : proto == 1 ? 3 : proto == 58 ? 4 : 0;
}

static const char *proto_name(uint8_t proto)
{
	return PROTO_NAMES[proto_idx(proto)];
}

static const char *fmt_mac(const uint8_t *m, char buf[18])
{
	snprintf(buf, 18, "%02x:%02x:%02x:%02x:%02x:%02x", m[0], m[1], m[2], m[3], m[4], m[5]);
	return buf;
}

static void *flow_to_blob(const struct flow_entry *f, int64_t offset,
			  bool is_live, enum flow_dir dir, uint8_t in, uint8_t out)
{
	char src[INET6_ADDRSTRLEN], dst[INET6_ADDRSTRLEN], mac[18];
	void *tbl = blobmsg_open_table(&b, NULL);

	blobmsg_add_string(&b, "src", fmt_addr(f, 0, src, sizeof(src)));
	blobmsg_add_string(&b, "dst", fmt_addr(f, 1, dst, sizeof(dst)));
	blobmsg_add_u32(&b, "sport", f->sport);
	blobmsg_add_u32(&b, "dport", f->dport);
	blobmsg_add_string(&b, "proto", proto_name(f->proto));
	blobmsg_add_string(&b, "result",
		(f->result & FLOW_BLOCKED) ? "blocked" : "allowed");
	if (f->name_idx && f->name_idx <= name_count)
		blobmsg_add_string(&b, "rule", name_table[f->name_idx]);
	/* "before": nobody saw it start, only that it was open by then */
	if (f->start) {
		bool older = f->result & FLOW_OLDER_BIT;

		blobmsg_add_u32(&b, older ? "before" : "start", mono_to_wall(f->start, offset));
		if (f->end && !is_live) {
			blobmsg_add_u32(&b, "end", mono_to_wall(f->end, offset));
			if (!older)
				blobmsg_add_u32(&b, "dur", f->end - f->start);
		}
	}
	if (f->result & FLOW_OFFLOAD_BIT)
		blobmsg_add_u8(&b, "offload", true);
	blobmsg_add_string(&b, "family",
		f->family == AF_INET6 ? "ipv6" : "ipv4");
	if (f->hostname_idx && f->hostname_idx < dns_host_cap &&
	    f->hostname_gen == dns_host_gen[f->hostname_idx])
		blobmsg_add_string(&b, "hostname", dns_hosts[f->hostname_idx]);
	if (flow_app(f))
		blobmsg_add_string(&b, "app", app_names[flow_app(f)]);
	if (f->src_mac)
		blobmsg_add_string(&b, "src_mac", fmt_mac(mac_tbl[f->src_mac], mac));
	if (f->dst_mac)
		blobmsg_add_string(&b, "dst_mac", fmt_mac(mac_tbl[f->dst_mac], mac));
	if (f->dst_country) {
		const char *cc = geoip_code(f->dst_country);
		if (cc)
			blobmsg_add_string(&b, "country", cc);
	}
	if (dir)
		blobmsg_add_string(&b, "dir", DIR_NAMES[dir]);
	if (remote_is_src(f))
		blobmsg_add_string(&b, "remote", "src");
	if (in && in <= name_count)
		blobmsg_add_string(&b, "in", name_table[in]);
	if (out && out <= name_count)
		blobmsg_add_string(&b, "out", name_table[out]);

	return tbl;
}

/* ------------------------------------------------------------------ */
/*  Unified filter: parse once, match everywhere (query/counts/live)   */
/* ------------------------------------------------------------------ */

enum {
	Q_FILTER, Q_SINCE, Q_BEFORE, Q_SEARCH, Q_OFFSET, Q_LIMIT,
	Q_DIRECTION, Q_LOCALS,
	Q_COUNTRY, Q_PROTO, Q_DPORT, Q_SRC, Q_DST, Q_POLICY, Q_LIVE,
	Q_PORTS, Q_HOSTS, Q_ADDRS, Q_COUNTS, Q_WATCH,
	Q_SRC_DEV, Q_DST_DEV, Q_SRC_MAC, Q_DST_MAC, Q_DST_IP, Q_SRC_PORTS, Q_SRC_COUNTRY, Q_DST_COUNTRY,
	Q_IN, Q_OUT, Q_APP, Q_NOT, Q_VIA, Q_COLS, Q_FROM, Q_KEEP, Q_STEP,
	__Q_MAX,
};

static const struct blobmsg_policy query_policy[__Q_MAX] = {
	[Q_FILTER]    = { .name = "filter",    .type = BLOBMSG_TYPE_STRING },
	[Q_SINCE]     = { .name = "since",     .type = BLOBMSG_TYPE_INT32 },
	[Q_BEFORE]    = { .name = "before",    .type = BLOBMSG_TYPE_INT32 },
	[Q_SEARCH]    = { .name = "search",    .type = BLOBMSG_TYPE_STRING },
	[Q_OFFSET]    = { .name = "offset",    .type = BLOBMSG_TYPE_INT32 },
	[Q_LIMIT]     = { .name = "limit",     .type = BLOBMSG_TYPE_INT32 },
	[Q_DIRECTION] = { .name = "direction", .type = BLOBMSG_TYPE_STRING },
	[Q_LOCALS]    = { .name = "locals",    .type = BLOBMSG_TYPE_ARRAY },
	[Q_COUNTRY]   = { .name = "country",   .type = BLOBMSG_TYPE_STRING },
	[Q_PROTO]     = { .name = "proto",     .type = BLOBMSG_TYPE_STRING },
	[Q_DPORT]     = { .name = "dport",     .type = BLOBMSG_TYPE_INT32 },
	[Q_SRC]       = { .name = "src",       .type = BLOBMSG_TYPE_STRING },
	[Q_DST]       = { .name = "dst",       .type = BLOBMSG_TYPE_STRING },
	[Q_POLICY]    = { .name = "policy",    .type = BLOBMSG_TYPE_STRING },
	[Q_LIVE]      = { .name = "live",      .type = BLOBMSG_TYPE_BOOL },
	/* lists, separated by commas: destination ports; endings of the remote
	   side's name (".example.net"); addresses whose device name matches the
	   search text */
	[Q_PORTS]     = { .name = "ports",     .type = BLOBMSG_TYPE_STRING },
	[Q_HOSTS]     = { .name = "hosts",     .type = BLOBMSG_TYPE_STRING },
	[Q_ADDRS]     = { .name = "addrs",     .type = BLOBMSG_TYPE_STRING },
	/* query and live: the counts with the list, so many values each; the
	   page that hears of every change to this answer */
	[Q_COUNTS]    = { .name = "counts",    .type = BLOBMSG_TYPE_INT32 },
	[Q_WATCH]     = { .name = "watch",     .type = BLOBMSG_TYPE_STRING },
	/* lists again. A device is a MAC, or an address without one. in and out:
	   interfaces, "-" is the router itself */
	[Q_SRC_DEV]     = { .name = "src_device",  .type = BLOBMSG_TYPE_STRING },
	[Q_DST_DEV]     = { .name = "dst_device",  .type = BLOBMSG_TYPE_STRING },
	[Q_SRC_MAC]     = { .name = "src_mac",     .type = BLOBMSG_TYPE_STRING },
	[Q_DST_MAC]     = { .name = "dst_mac",     .type = BLOBMSG_TYPE_STRING },
	[Q_DST_IP]      = { .name = "dst_ip",      .type = BLOBMSG_TYPE_STRING },
	[Q_SRC_PORTS]   = { .name = "src_ports",   .type = BLOBMSG_TYPE_STRING },
	[Q_SRC_COUNTRY] = { .name = "src_country", .type = BLOBMSG_TYPE_STRING },
	[Q_DST_COUNTRY] = { .name = "dst_country", .type = BLOBMSG_TYPE_STRING },
	[Q_IN]          = { .name = "in",          .type = BLOBMSG_TYPE_STRING },
	[Q_OUT]         = { .name = "out",         .type = BLOBMSG_TYPE_STRING },
	[Q_APP]         = { .name = "app",         .type = BLOBMSG_TYPE_STRING },
	/* the filters that leave out what they name, by their names here */
	[Q_NOT]         = { .name = "not",         .type = BLOBMSG_TYPE_STRING },
	/* "network/bits interface", ...: what is in there has its way out by that
	   interface, whatever the router's own is */
	[Q_VIA]         = { .name = "via",         .type = BLOBMSG_TYPE_STRING },
	/* the counts that are wanted (COL_NAMES); none: all */
	[Q_COLS]        = { .name = "cols",        .type = BLOBMSG_TYPE_STRING },
	/* counts, with since: how many were allowed and blocked in each so many seconds */
	[Q_STEP]        = { .name = "step",        .type = BLOBMSG_TYPE_INT32 },
	/* only flows recorded before the one with this number */
	[Q_FROM]        = { .name = "from",        .type = BLOBMSG_TYPE_INT32 },
	/* records that leave the memory are on a drive: the page's watch is not told */
	[Q_KEEP]        = { .name = "keep",        .type = BLOBMSG_TYPE_BOOL },
};

#define COUNTRY_SET_MAX 64
#define LIST_MAX        64
#define VIA_MAX         4
#define KEY_MAC         0xff	/* instead of a family: a MAC */

struct addr_list {
	uint8_t a[LIST_MAX][16];
	uint8_t fam[LIST_MAX];
	int n;
};

struct name_list {
	char s[LIST_MAX][DNS_HOST_LEN];
	int n;
};

struct cc_set {
	uint8_t c[COUNTRY_SET_MAX];
	int n;
	bool on, unknown;
};

/* one bit per filter; the low ones are the columns of "counts" */
enum {
	COL_SRC, COL_DST, COL_COUNTRY, COL_PROTO, COL_PORT, COL_RESULT, COL_POLICY, COL_DIR, COL_HOST, COL_SITE,
	COL_SRC_DEV, COL_DST_DEV, COL_SRC_MAC, COL_DST_MAC, COL_DST_IP, COL_SRC_PORT, COL_SRC_COUNTRY, COL_DST_COUNTRY, COL_IN, COL_OUT, COL_APP, COL_CLIENT,
	NUM_COLS, FF_OTHER = NUM_COLS
};

struct flow_filter {
	int result;
	uint32_t since_mono, before_mono;
	const char *search;
	struct addr_list search_addrs;
	struct local_subnet locals[MAX_LOCALS];
	int n_locals;
	unsigned dir_mask;
	struct cc_set country, src_country, dst_country;
	unsigned protos;	/* bits of PROTO_NAMES */
	uint16_t ports[LIST_MAX], src_ports[LIST_MAX];
	int n_ports, n_src_ports;
	struct addr_list srcs, dsts, src_devs, dst_devs, src_macs, dst_macs, dst_ips;
	struct name_list dst_names, hosts;
	struct name_list policies, ins, outs;	/* by their names: one may block for the first time later */
	uint8_t apps[32];	/* a bit each */
	bool has_apps;
	struct { struct local_subnet net; uint8_t iface; } via[VIA_MAX];
	int n_via;
	unsigned not;		/* bits: these leave out what they name */
	unsigned cols;		/* bits: the counts that are wanted */
	bool impossible;
	bool keep;
};

static bool parse_mac(const char *s, uint8_t *m)
{
	unsigned v[6];
	char end;

	if (sscanf(s, "%2x:%2x:%2x:%2x:%2x:%2x%c", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5], &end) != 6) return false;
	for (int i = 0; i < 6; i++) m[i] = (uint8_t)v[i];
	return true;
}

/* the items of a comma-separated text: addresses and MACs go to al, other words
 * to nl (as a destination: a part of the name, or "=" and the whole name) */
static void parse_list(const char *s, struct addr_list *al, struct name_list *nl)
{
	while (*s) {
		char tok[DNS_HOST_LEN];
		size_t n = 0;

		while (*s == ' ' || *s == ',') s++;
		for (; *s && *s != ','; s++)
			if (n < sizeof(tok)) tok[n++] = (*s >= 'A' && *s <= 'Z') ? *s - 'A' + 'a' : *s;
		if (!n || n >= sizeof(tok)) continue;
		tok[n] = '\0';

		uint8_t a[16] = { 0 };
		uint8_t fam = inet_pton(AF_INET6, tok, a) == 1 ? AF_INET6 : inet_pton(AF_INET, tok, a) == 1 ? AF_INET :
			al && parse_mac(tok, a) ? KEY_MAC : 0;

		if (fam && al && al->n < LIST_MAX) {
			memcpy(al->a[al->n], a, 16);
			al->fam[al->n++] = fam;
		} else if (!fam && nl && nl->n < LIST_MAX) {
			memcpy(nl->s[nl->n++], tok, n + 1);
		}
	}
}

/* names as they are, one a line (a rule's name may have a comma) */
static void parse_names(const char *s, struct name_list *nl)
{
	while (*s && nl->n < LIST_MAX) {
		size_t n = strcspn(s, "\n");

		if (n && n < DNS_HOST_LEN) {
			memcpy(nl->s[nl->n], s, n);
			nl->s[nl->n++][n] = '\0';
		}
		s += n + (s[n] == '\n');
	}
}

static bool parse_countries(const char *s, struct cc_set *set)
{
	set->on = true;
	for (; *s; s += strcspn(s, ","), s += *s == ',') {
		while (*s == ' ') s++;
		if (!strncasecmp(s, "unknown", 7)) {
			set->unknown = true;
		} else if (isalpha((unsigned char)s[0]) && isalpha((unsigned char)s[1])) {
			char upper[3] = { (char)toupper(s[0]), (char)toupper(s[1]), 0 };
			uint8_t ci = geoip_idx_from_code(upper);

			if (ci && set->n < COUNTRY_SET_MAX) set->c[set->n++] = ci;
		}
	}
	return set->n || set->unknown;
}

static bool parse_ports(const char *s, uint16_t *ports, int *n)
{
	for (; *s && *n < LIST_MAX; s += strcspn(s, ","), s += *s == ',') {
		char *end;
		unsigned long v = strtoul(s, &end, 10);

		if (end != s && v <= 65535) ports[(*n)++] = (uint16_t)v;
	}
	return *n > 0;
}

static bool in_names(const struct name_list *l, const char *name)
{
	for (int i = 0; i < l->n; i++)
		if (!strcmp(l->s[i], name)) return true;
	return false;
}

static bool in_countries(const struct cc_set *set, uint8_t cc)
{
	if (!cc) return set->unknown;
	for (int i = 0; i < set->n; i++)
		if (set->c[i] == cc) return true;
	return false;
}

static bool in_ports(const uint16_t *ports, int n, uint16_t port)
{
	for (int i = 0; i < n; i++)
		if (ports[i] == port) return true;
	return false;
}

/* -> the bits of the names in a list that are in a table */
static unsigned parse_bits(const char *s, const char *const *names, int n)
{
	unsigned bits = 0;

	for (; *s; s += strcspn(s, ","), s += *s == ',')
		for (int i = 0; i < n; i++)
			if (names[i] && strlen(names[i]) == strcspn(s, ",") && !strncmp(s, names[i], strlen(names[i])))
				bits |= 1u << i;
	return bits;
}

/* "not": the filter of each column */
static const char *const COL_FILTERS[NUM_COLS] = {
	[COL_SRC] = "src", [COL_SITE] = "dst", [COL_DST_IP] = "dst_ip", [COL_COUNTRY] = "country", [COL_PROTO] = "proto", [COL_PORT] = "ports",
	[COL_RESULT] = "filter", [COL_POLICY] = "policy", [COL_DIR] = "direction", [COL_HOST] = "hosts",
	[COL_SRC_DEV] = "src_device", [COL_DST_DEV] = "dst_device", [COL_SRC_MAC] = "src_mac", [COL_DST_MAC] = "dst_mac",
	[COL_SRC_PORT] = "src_ports", [COL_SRC_COUNTRY] = "src_country", [COL_DST_COUNTRY] = "dst_country",
	[COL_IN] = "in", [COL_OUT] = "out", [COL_APP] = "app",
};
static const char *const COL_NAMES[NUM_COLS] = {
	"source", "destination", "country", "protocol",
	"port", "result", "policy", "direction", "hostname", "site",
	"src_device", "dst_device", "src_mac", "dst_mac", "dst_ip", "src_port", "src_country", "dst_country",
	"in", "out", "app", "client"
};

static bool in_addrs(const struct addr_list *l, const uint8_t *addr, uint8_t fam)
{
	for (int i = 0; i < l->n; i++)
		if (l->fam[i] == fam && !memcmp(l->a[i], addr, fam == AF_INET6 ? 16 : fam == KEY_MAC ? 6 : 4))
			return true;
	return false;
}

static void parse_filters(struct blob_attr **tb, int64_t woff, struct flow_filter *ff)
{
	memset(ff, 0, sizeof(*ff));
	ff->result = -1;
	ff->before_mono = UINT32_MAX;

	if (tb[Q_FILTER]) {
		const char *fs = blobmsg_get_string(tb[Q_FILTER]);
		if (!strcmp(fs, "blocked"))      ff->result = FLOW_BLOCKED;
		else if (!strcmp(fs, "allowed")) ff->result = FLOW_ALLOWED;
		else ff->impossible = true;
	}

	if (tb[Q_SINCE]) {
		uint32_t w = blobmsg_get_u32(tb[Q_SINCE]);
		int64_t m = (int64_t)w - woff;
		ff->since_mono = (m < 0) ? 0 : (m > (int64_t)UINT32_MAX) ? UINT32_MAX : (uint32_t)m;
	}
	if (tb[Q_BEFORE]) {
		uint32_t w = blobmsg_get_u32(tb[Q_BEFORE]);
		int64_t m = (int64_t)w - woff;
		ff->before_mono = (m < 0) ? 0 : (m > (int64_t)UINT32_MAX) ? UINT32_MAX : (uint32_t)m;
	}

	if (tb[Q_SEARCH]) {
		ff->search = blobmsg_get_string(tb[Q_SEARCH]);
		if (blobmsg_data_len(tb[Q_SEARCH]) > 129)
			ff->search = NULL;
	}

	if (tb[Q_LOCALS]) {
		struct blob_attr *cur; int rem;
		blobmsg_for_each_attr(cur, tb[Q_LOCALS], rem) {
			if (ff->n_locals >= MAX_LOCALS) break;
			if (blobmsg_type(cur) != BLOBMSG_TYPE_STRING) continue;
			struct local_subnet cand;
			if (!parse_cidr(blobmsg_get_string(cur), &cand)) continue;
			if (is_link_local_v6(&cand)) continue;
			mask_subnet(&cand);
			bool dup = false;
			for (int i = 0; i < ff->n_locals; i++)
				if (subnet_eq(&ff->locals[i], &cand)) { dup = true; break; }
			if (!dup) ff->locals[ff->n_locals++] = cand;
		}
	}

	if (tb[Q_DIRECTION]) {
		const char *ds = blobmsg_get_string(tb[Q_DIRECTION]);
		char tmp[64]; snprintf(tmp, sizeof(tmp), "%s", ds);
		bool any_valid = false;
		for (char *tok = strtok(tmp, ","); tok; tok = strtok(NULL, ",")) {
			if (!strcmp(tok, "incoming"))       { ff->dir_mask |= (1u << DIR_INCOMING); any_valid = true; }
			else if (!strcmp(tok, "outgoing"))  { ff->dir_mask |= (1u << DIR_OUTGOING); any_valid = true; }
			else if (!strcmp(tok, "internal"))  { ff->dir_mask |= (1u << DIR_INTERNAL); any_valid = true; }
		}
		if (!any_valid) ff->impossible = true;
		if (ff->dir_mask == ((1u << DIR_INCOMING) | (1u << DIR_OUTGOING) | (1u << DIR_INTERNAL)))
			ff->dir_mask = 0;
	}

	{
		const struct { int q; struct cc_set *set; } cc[] = {
			{ Q_COUNTRY, &ff->country }, { Q_SRC_COUNTRY, &ff->src_country }, { Q_DST_COUNTRY, &ff->dst_country },
		};
		for (unsigned i = 0; i < 3; i++)
			if (tb[cc[i].q] && !parse_countries(blobmsg_get_string(tb[cc[i].q]), cc[i].set))
				ff->impossible = true;
	}

	if (tb[Q_PROTO]) {
		ff->protos = parse_bits(blobmsg_get_string(tb[Q_PROTO]), PROTO_NAMES, NUM_PROTOS);
		if (!ff->protos) ff->impossible = true;
	}

	if (tb[Q_DPORT] && blobmsg_get_u32(tb[Q_DPORT]))
		ff->ports[ff->n_ports++] = (uint16_t)blobmsg_get_u32(tb[Q_DPORT]);
	if (tb[Q_PORTS] && !parse_ports(blobmsg_get_string(tb[Q_PORTS]), ff->ports, &ff->n_ports))
		ff->impossible = true;
	if (tb[Q_SRC_PORTS] && !parse_ports(blobmsg_get_string(tb[Q_SRC_PORTS]), ff->src_ports, &ff->n_src_ports))
		ff->impossible = true;

	if (tb[Q_SRC]) {
		parse_list(blobmsg_get_string(tb[Q_SRC]), &ff->srcs, NULL);
		if (!ff->srcs.n) ff->impossible = true;
	}
	if (tb[Q_DST]) {
		parse_list(blobmsg_get_string(tb[Q_DST]), &ff->dsts, &ff->dst_names);
		if (!ff->dsts.n && !ff->dst_names.n) ff->impossible = true;
	}
	if (tb[Q_HOSTS]) {
		parse_list(blobmsg_get_string(tb[Q_HOSTS]), NULL, &ff->hosts);
		if (!ff->hosts.n) ff->impossible = true;
	}
	if (tb[Q_ADDRS])
		parse_list(blobmsg_get_string(tb[Q_ADDRS]), &ff->search_addrs, NULL);

	{
		const struct { int q; struct addr_list *al; struct name_list *nl; } l[] = {
			{ Q_SRC_DEV, &ff->src_devs, NULL }, { Q_DST_DEV, &ff->dst_devs, NULL },
			{ Q_SRC_MAC, &ff->src_macs, NULL }, { Q_DST_MAC, &ff->dst_macs, NULL },
			{ Q_DST_IP, &ff->dst_ips, NULL },
			{ Q_POLICY, NULL, &ff->policies }, { Q_IN, NULL, &ff->ins }, { Q_OUT, NULL, &ff->outs },
		};
		for (unsigned i = 0; i < sizeof(l) / sizeof(l[0]); i++) {
			if (!tb[l[i].q]) continue;
			if (l[i].al) parse_list(blobmsg_get_string(tb[l[i].q]), l[i].al, NULL);
			else parse_names(blobmsg_get_string(tb[l[i].q]), l[i].nl);
			if (l[i].al ? !l[i].al->n : !l[i].nl->n) ff->impossible = true;
		}
	}
	if (tb[Q_APP]) {
		struct name_list nl = { .n = 0 };

		/* one that nobody visited yet has no number, and no flow */
		ff->has_apps = true;
		parse_names(blobmsg_get_string(tb[Q_APP]), &nl);
		for (int i = 0; i < nl.n; i++) {
			uint8_t app = app_by_name(nl.s[i]);
			if (app) ff->apps[app / 8] |= (uint8_t)(1u << app % 8);
		}
		if (!nl.n) ff->impossible = true;
	}
	if (tb[Q_VIA]) {
		const char *v = blobmsg_get_string(tb[Q_VIA]);

		for (; *v && ff->n_via < VIA_MAX; v += strcspn(v, ","), v += *v == ',') {
			char net[64], ifname[IF_NAMESIZE];

			if (sscanf(v, " %63[^ ,] %15[^ ,]", net, ifname) != 2 ||
			    !parse_cidr(net, &ff->via[ff->n_via].net)) continue;
			mask_subnet(&ff->via[ff->n_via].net);
			ff->via[ff->n_via++].iface = name_intern(ifname, strlen(ifname));
		}
	}
	if (tb[Q_NOT]) ff->not = parse_bits(blobmsg_get_string(tb[Q_NOT]), COL_FILTERS, NUM_COLS);
	ff->keep = tb[Q_KEEP] && blobmsg_get_bool(tb[Q_KEEP]);
	ff->cols = (1u << NUM_COLS) - 1;
	if (tb[Q_COLS]) ff->cols = parse_bits(blobmsg_get_string(tb[Q_COLS]), COL_NAMES, NUM_COLS);
}

static const char *flow_hostname(const struct flow_entry *f)
{
	if (f->hostname_idx && f->hostname_idx < dns_host_cap &&
	    f->hostname_gen == dns_host_gen[f->hostname_idx])
		return dns_hosts[f->hostname_idx];
	return NULL;
}

static bool ci_strstr(const char *haystack, const char *needle)
{
	if (!needle[0]) return true;
	for (const char *p = haystack; *p; p++) {
		const char *h = p, *n = needle;
		while (*h && *n && to_lower(*h) == to_lower(*n)) { h++; n++; }
		if (!*n) return true;
	}
	return false;
}

/* ".example.net" is the ending of "www.example.net" and the whole of "example.net" */
static bool host_ends(const char *host, const char *end)
{
	size_t h = strlen(host), e = strlen(end);

	if (h >= e) return !strcmp(host + h - e, end);
	return h + 1 == e && end[0] == '.' && !strcmp(host, end + 1);
}

/* a device is named by its MAC, or its address */
static bool is_device(const struct addr_list *l, const struct flow_entry *f, bool dst)
{
	uint16_t mac = dst ? f->dst_mac : f->src_mac;

	return (mac && in_addrs(l, mac_tbl[mac], KEY_MAC)) || in_addrs(l, dst ? f->dst : f->src, f->family);
}

static bool search_matches(const struct flow_entry *f, const struct flow_filter *ff)
{
	const char *q = ff->search, *hn = flow_hostname(f);
	char buf[INET6_ADDRSTRLEN];

	if (ci_strstr(fmt_addr(f, 0, buf, sizeof(buf)), q) || ci_strstr(fmt_addr(f, 1, buf, sizeof(buf)), q))
		return true;
	snprintf(buf, sizeof(buf), "%u", (unsigned)f->dport);
	if (ci_strstr(buf, q) || ci_strstr(proto_name(f->proto), q) || (hn && ci_strstr(hn, q)))
		return true;
	if (f->name_idx && f->name_idx <= name_count && ci_strstr(name_table[f->name_idx], q))
		return true;
	return is_device(&ff->search_addrs, f, false) || is_device(&ff->search_addrs, f, true);
}

static uint8_t flow_app(const struct flow_entry *f)
{
	return f->hostname_idx && f->dir != DIR_INTERNAL && !remote_is_src(f) && flow_hostname(f) ?
		dns_host_app[f->hostname_idx] : 0;
}

/* an address is that of our own device: one in the house, or the router */
static bool side_ours(const struct flow_entry *f, bool dst, enum flow_dir dir)
{
	return dir == DIR_INTERNAL || dir == (dst ? DIR_INCOMING : DIR_OUTGOING) || (dst ? f->dst_mac : f->src_mac);
}

/* the interfaces of both sides, with the ways out that "via" names. 0: none */
static void flow_ifaces(const struct flow_entry *f, const struct flow_filter *ff, uint8_t *in, uint8_t *out)
{
	*in = f->in_idx <= name_count ? f->in_idx : 0;
	*out = f->out_idx <= name_count ? f->out_idx : 0;
	for (int i = 0; i < ff->n_via; i++) {
		if (f->dir == DIR_OUTGOING && addr_in_locals(f->src, f->family, &ff->via[i].net, 1))
			*out = ff->via[i].iface;
		else if (f->dir == DIR_INCOMING && addr_in_locals(f->dst, f->family, &ff->via[i].net, 1))
			*in = ff->via[i].iface;
	}
}

static bool is_mac(const struct addr_list *l, uint16_t mac)
{
	return mac && in_addrs(l, mac_tbl[mac], KEY_MAC);
}

/* The filters that f does not pass, one bit each. counts() lists for a
 * column what its own filter hides too, so more values can be picked. */
static unsigned flow_misses(const struct flow_entry *f, const struct flow_filter *ff)
{
	unsigned miss = 0;
	const char *hn = flow_hostname(f);

/* "not" turns a filter around */
#define CHECK(col, on, ok) \
	do { if ((on) && !(ok) == !(ff->not & 1u << (col))) miss |= 1u << (col); } while (0)

	/* one whose start is not known counts where it is shown: when it was first seen */
	if (ff->impossible || f->start < ff->since_mono || f->start >= ff->before_mono)
		return 1u << FF_OTHER;
	if (ff->search && ff->search[0] && !search_matches(f, ff))
		return 1u << FF_OTHER;
	if (ff->hosts.n) {
		bool ok = false;
		for (int i = 0; hn && i < ff->hosts.n && !ok; i++)
			ok = host_ends(hn, ff->hosts.s[i]);
		CHECK(COL_HOST, true, ok);
	}
	CHECK(COL_RESULT, ff->result >= 0, (f->result & FLOW_BLOCKED) == (uint8_t)ff->result);
	CHECK(COL_PROTO, ff->protos, ff->protos & 1u << proto_idx(f->proto));
	CHECK(COL_PORT, ff->n_ports, in_ports(ff->ports, ff->n_ports, f->dport));
	CHECK(COL_SRC_PORT, ff->n_src_ports, in_ports(ff->src_ports, ff->n_src_ports, f->sport));
	CHECK(COL_SRC, ff->srcs.n, in_addrs(&ff->srcs, f->src, f->family));
	CHECK(COL_DST_IP, ff->dst_ips.n, in_addrs(&ff->dst_ips, f->dst, f->family));
	CHECK(COL_SRC_MAC, ff->src_macs.n, is_mac(&ff->src_macs, f->src_mac));
	CHECK(COL_DST_MAC, ff->dst_macs.n, is_mac(&ff->dst_macs, f->dst_mac));
	CHECK(COL_COUNTRY, ff->country.on, in_countries(&ff->country, f->dst_country));
	CHECK(COL_SRC_COUNTRY, ff->src_country.on,
	      remote_is_src(f) && in_countries(&ff->src_country, f->dst_country));
	CHECK(COL_DST_COUNTRY, ff->dst_country.on,
	      f->dir != DIR_INTERNAL && !remote_is_src(f) && in_countries(&ff->dst_country, f->dst_country));
	if (ff->has_apps) {
		uint8_t app = flow_app(f);
		CHECK(COL_APP, true, app && ff->apps[app / 8] & 1u << app % 8);
	}
	CHECK(COL_POLICY, ff->policies.n,
	      f->name_idx && f->name_idx <= name_count && in_names(&ff->policies, name_table[f->name_idx]));

	if (ff->dir_mask || ff->src_devs.n || ff->dst_devs.n) {
		enum flow_dir dir = flow_direction(f, ff->locals, ff->n_locals);

		CHECK(COL_DIR, ff->dir_mask, ff->dir_mask & 1u << dir);
		CHECK(COL_SRC_DEV, ff->src_devs.n, side_ours(f, false, dir) && is_device(&ff->src_devs, f, false));
		CHECK(COL_DST_DEV, ff->dst_devs.n, side_ours(f, true, dir) && is_device(&ff->dst_devs, f, true));
	}
	if (ff->ins.n || ff->outs.n) {
		uint8_t in, out;

		flow_ifaces(f, ff, &in, &out);
		CHECK(COL_IN, ff->ins.n, in_names(&ff->ins, in ? name_table[in] : "-"));
		CHECK(COL_OUT, ff->outs.n, in_names(&ff->outs, out ? name_table[out] : "-"));
	}

	if (ff->dsts.n || ff->dst_names.n) {
		bool ok = in_addrs(&ff->dsts, f->dst, f->family);
		char buf[INET6_ADDRSTRLEN];

		/* an incoming flow's name is its source's */
		if (remote_is_src(f)) hn = NULL;
		fmt_addr(f, 1, buf, sizeof(buf));
		for (int i = 0; i < ff->dst_names.n && !ok; i++)
			ok = ff->dst_names.s[i][0] == '=' ? hn && !strcmp(hn, ff->dst_names.s[i] + 1) :
			     (hn && strstr(hn, ff->dst_names.s[i])) || strstr(buf, ff->dst_names.s[i]);
		CHECK(COL_SITE, true, ok);
	}
#undef CHECK

	return miss;
}

static bool flow_matches(const struct flow_entry *f, const struct flow_filter *ff)
{
	return !flow_misses(f, ff);
}

static unsigned watch_count(bool live);

static int handle_status(struct ubus_context *ctx, struct ubus_object *obj,
			 struct ubus_request_data *req, const char *method,
			 struct blob_attr *msg)
{
	(void)obj; (void)method; (void)msg;

	int64_t offset = wall_offset();

	uint32_t oldest = 0;
	if (ring_count > 0) {
		uint32_t seq = ring_first();

		while (seq != ring_head - 1 && ring[seq & ring_mask].result & FLOW_LATE_BIT) seq++;
		oldest = mono_to_wall(ring[seq & ring_mask].start, offset);
	}

	blob_buf_init(&b, 0);
	blobmsg_add_string(&b, "mode", mode_str(record_mode));
	blobmsg_add_u32(&b, "entries", ring_count);
	blobmsg_add_u32(&b, "capacity", ring_cap);
	blobmsg_add_u32(&b, "entry_bytes", (uint32_t)sizeof(struct flow_entry));
	blobmsg_add_u32(&b, "ram_bytes",
		(uint32_t)(ring_cap * sizeof(struct flow_entry) + sni_cap * sizeof(struct sni_entry) +
			   (track_tbl ? track_cap * sizeof(struct track_entry) : 0)));
	blobmsg_add_u32(&b, "list_max", LIST_MAX);
	blobmsg_add_u32(&b, "oldest", oldest);
	blobmsg_add_u32(&b, "since", mono_to_wall(ring_start_time, offset));
	blobmsg_add_u32(&b, "now", (uint32_t)time(NULL));
	blobmsg_add_u8(&b, "ct_ok", ct_ok);
	blobmsg_add_u8(&b, "kmsg_ok", kmsg_ok);
	blobmsg_add_u8(&b, "dns_ok", dns_ok);
	blobmsg_add_u64(&b, "dns_packets", dns_packets);
	blobmsg_add_u8(&b, "tls_ok", sni_ok);
	blobmsg_add_u64(&b, "tls_packets", sni_packets);
	blobmsg_add_u64(&b, "tls_names", sni_count[SNI_NAME]);
	blobmsg_add_u64(&b, "tls_split", sni_count[SNI_SPLIT]);
	blobmsg_add_u64(&b, "tls_noname", sni_count[SNI_NONE]);
	blobmsg_add_u64(&b, "tls_invalid", sni_count[SNI_INVALID]);
	blobmsg_add_u64(&b, "tls_duplicate", sni_count[SNI_DUPLICATE]);
	blobmsg_add_u32(&b, "watches", watch_count(false));
	blobmsg_add_u8(&b, "following", conn_tbl != NULL);
	blobmsg_add_u64(&b, "events_lost", events_lost);
	blobmsg_add_u64(&b, "track_full", track_full);
	{
		uint32_t dns_used = 0;
		for (uint32_t i = 0; i < dns_cache_cap; i++)
			if (dns_cache[i].family) dns_used++;
		blobmsg_add_u32(&b, "dns_cache_used", dns_used);
		blobmsg_add_u32(&b, "dns_hosts_used", dns_host_next > 0 ? dns_host_next - 1 : 0);
	}
	ubus_send_reply(ctx, req, b.head);

	return 0;
}

enum { SM_MODE, __SM_MAX };
static const struct blobmsg_policy sm_policy[__SM_MAX] = {
	[SM_MODE] = { .name = "mode", .type = BLOBMSG_TYPE_STRING },
};

static int handle_set_mode(struct ubus_context *ctx, struct ubus_object *obj,
			   struct ubus_request_data *req, const char *method,
			   struct blob_attr *msg)
{
	(void)obj; (void)method;

	struct blob_attr *tb[__SM_MAX];
	blobmsg_parse(sm_policy, __SM_MAX, tb, blob_data(msg), blob_len(msg));

	if (!tb[SM_MODE])
		return UBUS_STATUS_INVALID_ARGUMENT;

	int m = mode_from_str(blobmsg_get_string(tb[SM_MODE]));
	if (m < 0)
		return UBUS_STATUS_INVALID_ARGUMENT;

	int old = record_mode;
	record_mode = m;

	if (old != MODE_ALL && m == MODE_ALL) {
		if (!track_tbl) {
			track_cap = ring_cap;
			track_mask = track_cap - 1;
			track_tbl = calloc(track_cap, sizeof(*track_tbl));
			track_n = 0;
		}
		if (ct_open() == 0)
			ct_dump();
		else
			fprintf(stderr, "cortex-flowd: conntrack open failed: %s\n",
				strerror(errno));
	} else if (old == MODE_ALL && m != MODE_ALL) {
		if (m == MODE_OFF) ct_close(); else ct_open();
		free(track_tbl);
		track_tbl = NULL;
		track_cap = 0;
		track_mask = 0;
	}
	if (old != m)
		news_lost();

	if (old == MODE_OFF && m != MODE_OFF) {
		if (dns_open() < 0)
			fprintf(stderr, "cortex-flowd: DNS socket open failed: %s\n",
				strerror(errno));
		if (sni_open() < 0)
			fprintf(stderr, "cortex-flowd: TLS socket open failed: %s\n",
				strerror(errno));
	} else if (m == MODE_OFF && old != MODE_OFF) {
		dns_close();
		sni_close();
	}

	if (m == MODE_OFF)
		uloop_end();

	blob_buf_init(&b, 0);
	blobmsg_add_string(&b, "mode", mode_str(record_mode));
	ubus_send_reply(ctx, req, b.head);
	return 0;
}

/* ------------------------------------------------------------------ */
/*  Counts: how often each value of a column occurs                    */
/* ------------------------------------------------------------------ */

#define TOPN_DEFAULT 10
#define TOPN_MAX     250

/* an address (fam), or a number in a[] */
struct ckey {
	uint8_t a[16];
	uint8_t fam;
	uint8_t col;	/* the column + 1. 0: free */
};

struct cmap_entry {
	struct ckey k;
	int32_t n;
};

struct cmap {
	struct cmap_entry *e;
	uint32_t cap, max;	/* it grows up to max */
	uint32_t n;
	uint32_t rest;
};

static void cmap_init(struct cmap *m, uint32_t cap, uint32_t max)
{
	*m = (struct cmap){ .e = calloc(cap, sizeof(struct cmap_entry)), .cap = cap, .max = max };
}

static void cmap_free(struct cmap *m)
{
	free(m->e);
	memset(m, 0, sizeof(*m));
}

static bool cmap_add(struct cmap *m, const struct ckey *k, int32_t n);

static void cmap_grow(struct cmap *m)
{
	struct cmap big;

	cmap_init(&big, m->cap * 2, m->max);
	if (!big.e) return;
	big.rest = m->rest;
	for (uint32_t i = 0; i < m->cap; i++)
		if (m->e[i].k.col) cmap_add(&big, &m->e[i].k, m->e[i].n);
	free(m->e);
	*m = big;
}

/* false: no room, it went to the rest */
static bool cmap_add(struct cmap *m, const struct ckey *k, int32_t n)
{
	uint32_t i = dns_name_hash((const char *)k, sizeof(*k));

	if (m->e && m->n >= m->cap / 4 * 3 && m->cap < m->max)
		cmap_grow(m);
	if (m->e)
		for (i &= m->cap - 1; ; i = (i + 1) & (m->cap - 1)) {
			struct cmap_entry *e = &m->e[i];

			if (e->k.col && memcmp(&e->k, k, sizeof(*k))) continue;
			if (!e->k.col) {
				if (m->n >= m->cap / 4 * 3) break;
				e->k = *k;
				m->n++;
			}
			e->n += n;
			return true;
		}
	m->rest += n;
	return false;
}

/* the value of a flow in a column. false: it has none there */
static bool flow_key(const struct flow_entry *f, const struct flow_filter *ff, int col, struct ckey *k)
{
	const bool named = flow_hostname(f) != NULL;
	uint32_t v = 0;

	memset(k, 0, sizeof(*k));
	k->col = (uint8_t)(col + 1);
	/* the destination by its name where it has one: a site has many addresses */
	if (col == COL_SITE)
		col = named && !remote_is_src(f) ? COL_HOST : COL_DST;

	switch (col) {
	case COL_SRC:
	case COL_DST:
	case COL_DST_IP:
		memcpy(k->a, col == COL_SRC ? f->src : f->dst, 16);
		k->fam = f->family;
		return true;
	case COL_HOST:
		v = (uint32_t)f->hostname_gen << 16 | f->hostname_idx;
		if (!named) return false;
		break;
	case COL_SRC_DEV:
	case COL_DST_DEV:
	case COL_SRC_MAC:
	case COL_DST_MAC:
	case COL_CLIENT: {	/* our side; between two of ours: the one that began */
		enum flow_dir dir = flow_direction(f, ff->locals, ff->n_locals);
		bool dst = col == COL_DST_DEV || col == COL_DST_MAC ||
			   (col == COL_CLIENT && !side_ours(f, false, dir));
		uint16_t mac = dst ? f->dst_mac : f->src_mac;

		if (mac) {
			memcpy(k->a, mac_tbl[mac], 6);
			k->fam = KEY_MAC;
			return true;
		}
		if (col == COL_SRC_MAC || col == COL_DST_MAC || !side_ours(f, dst, dir)) return false;
		memcpy(k->a, dst ? f->dst : f->src, 16);
		k->fam = f->family;
		return true;
	}
	case COL_SRC_COUNTRY:
	case COL_DST_COUNTRY:
		if (f->dir == DIR_INTERNAL || remote_is_src(f) != (col == COL_SRC_COUNTRY)) return false;
		/* fall through */
	case COL_COUNTRY: v = geoip_code(f->dst_country) ? f->dst_country : 0; break;
	case COL_SRC_PORT: v = f->sport; break;
	case COL_IN:
	case COL_OUT: {
		uint8_t in, out;

		flow_ifaces(f, ff, &in, &out);
		v = col == COL_IN ? in : out;
		break;
	}
	case COL_APP:
		if (!(v = flow_app(f))) return false;
		break;
	case COL_PROTO:   v = strcmp(proto_name(f->proto), "other") ? f->proto : 0; break;
	case COL_PORT:    v = f->dport; break;
	case COL_RESULT:  v = f->result & FLOW_BLOCKED; break;
	case COL_POLICY:
		v = f->name_idx;
		if (!v || v > name_count) return false;
		break;
	case COL_DIR:
		v = flow_direction(f, ff->locals, ff->n_locals);
		if (!v) return false;
		break;
	}
	memcpy(k->a, &v, sizeof(v));
	return true;
}

/* -> as text; NULL: a name that is forgotten by now */
static const char *key_text(const struct ckey *k, char buf[INET6_ADDRSTRLEN])
{
	uint32_t v;

	if (k->fam == KEY_MAC)
		return fmt_mac(k->a, buf);
	if (k->fam)
		return inet_ntop(k->fam == AF_INET6 ? AF_INET6 : AF_INET, k->a, buf, INET6_ADDRSTRLEN);
	memcpy(&v, k->a, sizeof(v));
	switch (k->col - 1) {
	case COL_SRC_COUNTRY:
	case COL_DST_COUNTRY:
	case COL_COUNTRY: return v ? geoip_code((uint8_t)v) : "unknown";
	case COL_IN:
	case COL_OUT:     return v ? name_table[v] : "-";
	case COL_APP:     return app_names[v];
	case COL_PROTO:   return proto_name((uint8_t)v);
	case COL_RESULT:  return v ? "blocked" : "allowed";
	case COL_POLICY:  return name_table[v];
	case COL_DIR:     return DIR_NAMES[v];
	case COL_SRC_PORT:
	case COL_PORT:
		snprintf(buf, INET6_ADDRSTRLEN, "%u", (unsigned)v);
		return buf;
	}
	return dns_host_gen[v & 0xffff] == v >> 16 ? dns_hosts[v & 0xffff] : NULL;
}

static int cmap_cmp(const void *a, const void *b)
{
	int32_t ca = ((const struct cmap_entry *)a)->n;
	int32_t cb = ((const struct cmap_entry *)b)->n;
	return (ca > cb) ? -1 : (ca < cb) ? 1 : 0;
}

static void cmap_emit(struct cmap *m, const char *name, uint32_t topn)
{
	struct cmap_entry *sorted = m->n ? malloc(m->n * sizeof(*sorted)) : NULL;
	char buf[INET6_ADDRSTRLEN];
	uint32_t j = 0, rest = m->rest;
	void *tbl = blobmsg_open_table(&b, name);

	for (uint32_t i = 0; sorted && i < m->cap; i++)
		if (m->e[i].k.col) sorted[j++] = m->e[i];
	if (sorted)
		qsort(sorted, j, sizeof(*sorted), cmap_cmp);
	for (uint32_t i = 0; i < j; i++) {
		const char *text = i < topn ? key_text(&sorted[i].k, buf) : NULL;

		if (text) blobmsg_add_u32(&b, text, (uint32_t)sorted[i].n);
		else rest += (uint32_t)sorted[i].n;
	}
	if (rest) blobmsg_add_u32(&b, "_rest", rest);
	blobmsg_close_table(&b, tbl);
	free(sorted);
}

/* A flow counts in every column when it passes all filters, and in one column
 * when only that column's own filter hides it (miss: see flow_misses()).
 * This says it for the lists and for the changes that the pages are told. */
static bool counts_in(unsigned miss, int col)
{
	return !miss || miss == 1u << col;
}

static void counts_add_flow(struct cmap cols[NUM_COLS], const struct flow_entry *f,
			    const struct flow_filter *ff, unsigned miss)
{
	struct ckey k;

	for (int c = 0; c < NUM_COLS; c++)
		if (ff->cols & 1u << c && counts_in(miss, c) && flow_key(f, ff, c, &k))
			cmap_add(&cols[c], &k, 1);
}

static void cols_init(struct cmap cols[NUM_COLS], unsigned wanted)
{
	for (int c = 0; c < NUM_COLS; c++) {
		if (wanted & 1u << c) cmap_init(&cols[c], 128, 65536);
		else memset(&cols[c], 0, sizeof(cols[c]));
	}
}

static void cols_emit(struct cmap cols[NUM_COLS], unsigned wanted, uint32_t total, uint32_t topn)
{
	blobmsg_add_u32(&b, "total", total);
	for (int c = 0; c < NUM_COLS; c++) {
		if (!(wanted & 1u << c)) continue;
		cmap_emit(&cols[c], COL_NAMES[c], topn);
		cmap_free(&cols[c]);
	}
}

static uint32_t topn_of(struct blob_attr *a)
{
	uint32_t n = a ? blobmsg_get_u32(a) : 0;

	return !n ? TOPN_DEFAULT : n > TOPN_MAX ? TOPN_MAX : n;
}

/* ------------------------------------------------------------------ */
/*  News for the open pages                                            */
/*                                                                     */
/*  A page with History or Live open has a "watch" here, which         */
/*  cortex-live opens with the page's event stream and closes with it. */
/*  The page's own question (query or live, offset 0) names the watch: */
/*  the answer and the news that follow it are then one sequence. Each */
/*  message says from which number to which it goes; a page that sees a */
/*  gap asks once more. Filters are applied here, by flow_misses(), for */
/*  the answers and for the news alike.                                 */
/*                                                                     */
/*  At most one message a second and watch, WATCH_ROWS connections in   */
/*  it ("more": so many others). Nothing waits here but what fits into  */
/*  the next message, and without a watch nothing at all is done.       */
/* ------------------------------------------------------------------ */

#define WATCH_MAX  6	/* uhttpd has five streams at most */
#define WATCH_ID   24
#define WATCH_ROWS 100
#define WATCH_FEW  30	/* in a flood, which nobody can read: and no counts, the page asks again */
#define WATCH_IDS  400	/* connections that are over, in one message */
#define WATCH_KEYS 1024	/* values whose count changed */
#define NEWS_FIRST 300	/* ms after the first change: its name comes within that */
#define NEWS_GAP   1000	/* ms between two messages */

struct watch {
	char id[WATCH_ID];
	bool set;		/* its page has asked */
	bool live;
	bool again;		/* something got lost: the page shall ask once more */
	struct flow_filter ff;
	char search[130];
	uint32_t ver, sent;	/* changes so far; those the page knows */
	uint32_t names_lost;
	uint32_t more;
	int32_t total;
	struct cmap delta;	/* of all columns */
	uint32_t head, low;	/* history: the next record; the oldest one on the page */
	uint32_t round;		/* live: conn_round of its picture */
	int64_t woff;		/* the time of day of its rows */
	struct flow_entry *rows;
	uint32_t *ids, *gone;
	uint32_t n_rows, n_gone;
};

static struct ubus_object flows_obj;
static struct watch *watches[WATCH_MAX];
static bool ring_dirty;		/* a record has FLOW_ENDED_BIT or FLOW_NAMED_BIT */
static struct uloop_timeout news_timer;
static int64_t news_last;

/* TLS connections that just opened: their names come a little later */
static struct { uint32_t key, ct_id; } conn_recent[256];
static uint8_t conn_recent_at;

#define for_each_watch(w, is_live) \
	for (int _i = 0; _i < WATCH_MAX; _i++) \
		if (((w) = watches[_i]) && (w)->set && (w)->live == (is_live))

static int64_t mono_ms(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static unsigned watch_count(bool live)
{
	unsigned n = 0;

	for (int i = 0; i < WATCH_MAX; i++)
		n += watches[i] && (!live || (watches[i]->set && watches[i]->live));
	return n;
}

static struct watch *watch_find(struct blob_attr *id)
{
	for (int i = 0; id && i < WATCH_MAX; i++)
		if (watches[i] && !strcmp(watches[i]->id, blobmsg_get_string(id)))
			return watches[i];
	return NULL;
}

/* nobody looks at the open connections any more */
static void conn_stop(void)
{
	if (!conn_tbl || watch_count(true)) return;
	free(conn_tbl);
	conn_tbl = NULL;
	conn_cap = conn_n = 0;
	ct_open();
}

/* forgets what waits; what it knows is the state of now */
static void watch_clear(struct watch *w)
{
	w->again = false;
	w->more = w->n_rows = w->n_gone = 0;
	w->total = 0;
	w->delta.n = w->delta.rest = 0;
	if (w->delta.e)
		memset(w->delta.e, 0, w->delta.cap * sizeof(*w->delta.e));
	w->head = ring_head;
	w->sent = w->ver;
}

static void watch_unset(struct watch *w)
{
	w->set = false;
	cmap_free(&w->delta);
	free(w->rows);
	free(w->ids);
	free(w->gone);
	w->rows = NULL;
	w->ids = w->gone = NULL;
}

static void watch_free(int i)
{
	if (!watches[i]) return;
	watch_unset(watches[i]);
	free(watches[i]);
	watches[i] = NULL;
}

/* the page's question. false: no memory */
static bool watch_set(struct watch *w, const struct flow_filter *ff, bool live)
{
	watch_unset(w);
	w->live = live;
	w->ff = *ff;
	snprintf(w->search, sizeof(w->search), "%s", ff->search ? ff->search : "");
	w->ff.search = w->search;
	w->names_lost = dns_names_lost;
	w->low = 0;
	w->woff = wall_offset();
	cmap_init(&w->delta, WATCH_KEYS, WATCH_KEYS);
	/* nobody lists all destinations unless asked to */
	if (w->ff.cols == (1u << NUM_COLS) - 1) w->ff.cols &= ~(1u << COL_DST);
	if (live) {
		w->rows = calloc(WATCH_ROWS, sizeof(*w->rows));
		w->ids = calloc(WATCH_ROWS, sizeof(*w->ids));
		w->gone = calloc(WATCH_IDS, sizeof(*w->gone));
	}
	if (!w->delta.e || (live && (!w->rows || !w->ids || !w->gone))) {
		watch_unset(w);
		return false;
	}
	watch_clear(w);
	w->set = true;
	return true;
}

static void news_send(struct watch *w);

static void news_tick(struct uloop_timeout *t)
{
	(void)t;

	news_last = mono_ms();
	for (int i = 0; i < WATCH_MAX; i++)
		if (watches[i] && watches[i]->set && watches[i]->ver != watches[i]->sent)
			news_send(watches[i]);
	for (uint32_t i = 0; ring_dirty && i < ring_count; i++)
		ring[i].result &= (uint8_t)~(FLOW_ENDED_BIT | FLOW_NAMED_BIT);
	ring_dirty = false;
}

/* w has news */
static void news(struct watch *w)
{
	w->ver++;
	if (news_timer.pending) return;

	int64_t wait = news_last + NEWS_GAP - mono_ms();
	news_timer.cb = news_tick;
	uloop_timeout_set(&news_timer, wait > NEWS_GAP || wait < NEWS_FIRST ? NEWS_FIRST : (int)wait);
}

/* events that never came, another recording mode: the pages ask anew */
static void news_lost(void)
{
	for (int i = 0; i < WATCH_MAX; i++)
		if (watches[i] && watches[i]->set) {
			watches[i]->again = true;
			news(watches[i]);
		}
}

/* f comes (n 1) or goes (n -1). -> it passes the filters */
static bool watch_counts(struct watch *w, const struct flow_entry *f, int32_t n)
{
	unsigned miss = flow_misses(f, &w->ff);
	bool any = false;
	struct ckey k;

	for (int c = 0; c < NUM_COLS; c++)
		if (w->ff.cols & 1u << c && counts_in(miss, c) && flow_key(f, &w->ff, c, &k)) {
			any = true;
			if (!cmap_add(&w->delta, &k, n))
				w->again = true;
		}
	if (!miss) w->total += n;
	if (any || !miss) news(w);
	return !miss;
}

/* -- history -- */

static void history_changed(const struct flow_entry *f, int n)
{
	struct watch *w;

	for_each_watch(w, false)
		if (n > 0 || !w->ff.keep)
			watch_counts(w, f, n);
}

static void history_ended(struct flow_entry *f)
{
	struct watch *w;

	for_each_watch(w, false)
		if (flow_matches(f, &w->ff)) {
			f->result |= FLOW_ENDED_BIT;
			ring_dirty = true;
			news(w);
		}
}

static void history_named(const struct flow_entry *old, struct flow_entry *f)
{
	struct watch *w;

	if (old->hostname_idx == f->hostname_idx && old->hostname_gen == f->hostname_gen)
		return;
	for_each_watch(w, false) {
		watch_counts(w, old, -1);
		watch_counts(w, f, 1);
		f->result |= FLOW_NAMED_BIT;
		ring_dirty = true;
	}
}

static void flow_row(const struct flow_entry *f, uint32_t id, int64_t woff, bool live, const struct flow_filter *ff)
{
	uint8_t in, out;

	flow_ifaces(f, ff, &in, &out);
	void *tbl = flow_to_blob(f, woff, live, flow_direction(f, ff->locals, ff->n_locals), in, out);

	blobmsg_add_u32(&b, "i", id);
	blobmsg_close_table(&b, tbl);
}

/* -- live -- */

/* the connection is in the next message already */
static uint32_t live_waiting(const struct watch *w, uint32_t ct_id)
{
	uint32_t i = 0;

	while (i < w->n_rows && w->ids[i] != ct_id) i++;
	return i;
}

/* told: the page may have it, with another name */
static void live_add(struct watch *w, uint32_t ct_id, const struct flow_entry *f, bool told)
{
	uint32_t i = live_waiting(w, ct_id);

	if (i < w->n_rows) told = w->rows[i].result & FLOW_NAMED_BIT;

	if (i == WATCH_ROWS)	/* the newest ones are told */
		i = w->more++ % WATCH_ROWS;
	else if (i == w->n_rows)
		w->n_rows++;
	w->rows[i] = *f;
	if (told) w->rows[i].result |= FLOW_NAMED_BIT;
	w->ids[i] = ct_id;
}

static void live_drop(struct watch *w, uint32_t ct_id)
{
	uint32_t i = live_waiting(w, ct_id);

	if (i < w->n_rows) {
		bool told = w->rows[i].result & FLOW_NAMED_BIT;

		w->n_rows--;
		w->rows[i] = w->rows[w->n_rows];
		w->ids[i] = w->ids[w->n_rows];
		if (!told) return;
	}
	if (w->n_gone < WATCH_IDS) w->gone[w->n_gone++] = ct_id;
	else w->again = true;
}

static void conn_keep(struct conn_entry *e, const struct flow_entry *f)
{
	e->host_idx = f->hostname_idx;
	e->host_gen = f->hostname_gen;
	e->country = f->dst_country;
	e->dir = f->dir;
	e->src_mac = f->src_mac;
	e->dst_mac = f->dst_mac;
	e->in_idx = f->in_idx;
	e->out_idx = f->out_idx;
	e->start = f->start;
	e->older = !!(f->result & FLOW_OLDER_BIT);
}

/* f as the pages were told */
static struct flow_entry conn_told(const struct conn_entry *e, const struct flow_entry *f)
{
	struct flow_entry o = *f;

	o.hostname_idx = e->host_idx;
	o.hostname_gen = e->host_gen;
	o.dst_country = e->country;
	o.dir = e->dir;
	o.src_mac = e->src_mac;
	o.dst_mac = e->dst_mac;
	o.in_idx = e->in_idx;
	o.out_idx = e->out_idx;
	flow_since(&o, e->start, e->older);
	o.end = 0;
	return o;
}

static void conn_opened(uint32_t ct_id, const struct flow_entry *f)
{
	struct conn_entry *e;
	struct watch *w;

	if (!conn_tbl) return;
	if ((e = conn_get(ct_id))) {
		/* a list had it before its event came: now its start is known */
		if (!e->older || f->result & FLOW_OLDER_BIT) return;
		e->start = f->start;
		e->older = false;
		struct flow_entry o = conn_told(e, f);
		for_each_watch(w, true)
			if (e->round >= w->round && flow_matches(&o, &w->ff)) {
				live_add(w, ct_id, &o, true);
				news(w);
			}
		return;
	}
	if (!(e = conn_add(ct_id))) {
		for_each_watch(w, true) {
			w->again = true;
			news(w);
		}
		return;
	}
	conn_keep(e, f);
	e->round = conn_round;
	if (f->proto == IPPROTO_TCP && f->dport == 443) {
		conn_recent[conn_recent_at].key = sni_key(f->src, f->dst, f->sport, f->family);
		conn_recent[conn_recent_at++].ct_id = ct_id;
	}
	for_each_watch(w, true)
		if (watch_counts(w, f, 1))
			live_add(w, ct_id, f, false);
}

static void conn_closed(uint32_t ct_id, const struct flow_entry *f)
{
	struct conn_entry *e = conn_get(ct_id);
	struct watch *w;

	if (!e) return;
	struct flow_entry o = conn_told(e, f);
	for_each_watch(w, true)
		if (e->round >= w->round && watch_counts(w, &o, -1))
			live_drop(w, ct_id);
	conn_del(e);
}

/* another name, or country, than the pages were told */
static void conn_changed(struct conn_entry *e, const struct flow_entry *f)
{
	struct flow_entry o = conn_told(e, f);
	struct watch *w;

	if (o.hostname_idx == f->hostname_idx && o.hostname_gen == f->hostname_gen &&
	    o.dst_country == f->dst_country && o.dir == f->dir &&
	    o.src_mac == f->src_mac && o.dst_mac == f->dst_mac)
		return;
	for_each_watch(w, true)
		if (e->round >= w->round) {
			bool had = watch_counts(w, &o, -1);

			if (watch_counts(w, f, 1)) live_add(w, e->ct_id, f, true);
			else if (had) live_drop(w, e->ct_id);
		}
	conn_keep(e, f);
}

static void conn_named(const struct sni_entry *s)
{
	uint32_t key;

	if (!conn_tbl) return;
	key = sni_key(s->src, s->dst, s->sport, s->family);
	for (uint8_t n = 0, i = conn_recent_at; n < 255; n++) {
		struct conn_entry *e;

		if (conn_recent[--i].key != key || !conn_recent[i].ct_id) continue;
		if (!(e = conn_get(conn_recent[i].ct_id))) return;

		struct flow_entry f = { .family = s->family, .proto = IPPROTO_TCP, .sport = s->sport, .dport = 443 };
		memcpy(f.src, s->src, 16);
		memcpy(f.dst, s->dst, 16);
		f = conn_told(e, &f);
		if (f.dir == DIR_INTERNAL || remote_is_src(&f)) return;
		f.hostname_idx = s->host_idx;
		f.hostname_gen = s->host_gen;
		conn_changed(e, &f);
		return;
	}
}

/* -- the message -- */

static void add_ids(const char *name, const uint32_t *v, uint32_t n)
{
	if (!n) return;
	void *arr = blobmsg_open_array(&b, name);
	for (uint32_t i = 0; i < n; i++)
		blobmsg_add_u32(&b, NULL, v[i]);
	blobmsg_close_array(&b, arr);
}

static void news_send(struct watch *w)
{
	static uint32_t ends[2 * WATCH_IDS], gone[WATCH_IDS];
	uint32_t n = 0, n_ends = 0, n_gone = 0, more = w->more;
	int64_t woff = wall_offset();

	blob_buf_init(&b, 0);
	blobmsg_add_string(&b, "watch", w->id);
	blobmsg_add_u32(&b, "from", w->sent);
	blobmsg_add_u32(&b, "ver", w->ver);

	void *arr = blobmsg_open_array(&b, "flows");
	uint32_t fresh = ring_head - w->head, max = WATCH_ROWS;

	if (w->live) {
		/* backwards from the newest */
		uint32_t at = more ? more - 1 : w->n_rows - 1;

		if (more) max = WATCH_FEW;
		for (; n < w->n_rows && n < max; n++) {
			uint32_t i = (at + WATCH_ROWS - n) % WATCH_ROWS;
			/* a hole: one that went again */
			if (i < w->n_rows) flow_row(&w->rows[i], w->ids[i], woff, true, &w->ff);
		}
		more += w->n_rows - n;
	} else {
		if (fresh > ring_count) {
			more += fresh - ring_count;
			fresh = ring_count;
		}
		for (uint32_t i = 0, m = 0; i < fresh && max == WATCH_ROWS; i++)
			if (flow_matches(&ring[(ring_head - 1 - i) & ring_mask], &w->ff) && ++m > WATCH_ROWS)
				max = WATCH_FEW;
		for (uint32_t i = 0; i < (ring_dirty ? ring_count : fresh); i++) {
			uint32_t seq = ring_head - 1 - i;
			const struct flow_entry *f = &ring[seq & ring_mask];
			bool changed = i >= fresh;

			if (changed && seq < w->low) break;
			if (changed && !(f->result & (FLOW_ENDED_BIT | FLOW_NAMED_BIT))) continue;
			if (!flow_matches(f, &w->ff)) {
				if (!changed || !(f->result & FLOW_NAMED_BIT)) continue;
				if (n_gone < WATCH_IDS) gone[n_gone++] = seq;
				else more++;
			} else if (changed && !(f->result & FLOW_NAMED_BIT)) {
				if (n_ends < 2 * WATCH_IDS) {
					ends[n_ends++] = seq;
					ends[n_ends++] = f->end - f->start;
				}
				else more++;
			} else if (n < max) {
				flow_row(f, seq, woff, false, &w->ff);
				n++;
			} else {
				more++;
			}
		}
	}
	blobmsg_close_array(&b, arr);
	add_ids("gone", w->live ? w->gone : gone, w->live ? w->n_gone : n_gone);
	add_ids("ends", ends, n_ends);

	if (w->total) blobmsg_add_u32(&b, "total", (uint32_t)w->total);
	if (w->delta.n && max == WATCH_ROWS) {
		void *counts = blobmsg_open_table(&b, "counts");
		for (int c = 0; c < NUM_COLS; c++) {
			char buf[INET6_ADDRSTRLEN];
			void *tbl = NULL;

			for (uint32_t i = 0; i < w->delta.cap; i++) {
				const struct cmap_entry *e = &w->delta.e[i];
				const char *text = e->k.col == c + 1 && e->n ? key_text(&e->k, buf) : NULL;

				if (!text) continue;
				if (!tbl) tbl = blobmsg_open_table(&b, COL_NAMES[c]);
				blobmsg_add_u32(&b, text, (uint32_t)e->n);
			}
			if (tbl) blobmsg_close_table(&b, tbl);
		}
		blobmsg_close_table(&b, counts);
	}
	if (more) blobmsg_add_u32(&b, "more", more);
	/* records older than this one are gone */
	if (!w->live && !w->ff.keep) blobmsg_add_u32(&b, "first", ring_first());
	/* the router's clock was set: every time on the page is another one now */
	if (w->again || llabs(woff - w->woff) > 2) blobmsg_add_u8(&b, "again", true);
	/* a name was forgotten: its flows count by their address now, which nobody is told */
	if (w->names_lost != dns_names_lost) blobmsg_add_u8(&b, "stale", true);

	watch_clear(w);
	ubus_notify(ubus_ctx, &flows_obj, "flows", b.head, -1);
}

/* ------------------------------------------------------------------ */
/*  query, live, counts                                                */
/* ------------------------------------------------------------------ */

#define LIVE_CAP 500
#define BARS_MAX 400

/* the columns of a chart: flows by the time they began, those where it is known */
struct bars {
	int64_t from;
	uint32_t step, n;
	uint32_t count[2][BARS_MAX];	/* FLOW_ALLOWED, FLOW_BLOCKED */
};

struct answer_ctx {
	struct flow_filter ff;
	int64_t woff;
	uint32_t offset, limit;
	uint32_t total, emitted;
	uint32_t from, seen;	/* rows older than this one (0: all), and how many passed */
	uint32_t last;		/* the last one in the list */
	bool rows;		/* counts has none */
	struct cmap *cols;	/* or no counts */
	uint32_t topn;
	struct watch *w;	/* this answer is its picture */
	struct bars *bars;	/* or none */
};

static void answer_add(struct answer_ctx *lx, const struct flow_entry *f, uint32_t id, bool live)
{
	unsigned miss = flow_misses(f, &lx->ff);

	if (lx->cols)
		counts_add_flow(lx->cols, f, &lx->ff, miss);
	if (miss) return;
	lx->total++;
	if (lx->bars && !(f->result & FLOW_OLDER_BIT)) {
		int64_t t = f->start + lx->woff - lx->bars->from;

		if (t >= 0 && t / lx->bars->step < lx->bars->n)
			lx->bars->count[f->result & FLOW_BLOCKED][t / lx->bars->step]++;
	}
	if (!lx->rows || (lx->from && id >= lx->from)) return;
	if (lx->seen++ >= lx->offset && lx->emitted < lx->limit) {
		flow_row(f, id, lx->woff, live, &lx->ff);
		lx->emitted++;
		lx->last = id;
	}
}

static int live_dump_cb(const struct nlmsghdr *nlh, void *data)
{
	struct answer_ctx *lx = data;
	struct ct_parsed ct;
	struct flow_entry f;

	if (!ct_flow(nlh, &ct, &f))
		return MNL_CB_OK;

	flow_enrich(&f);
	conn_since(ct.ct_id, &f);

	struct conn_entry *e = conn_get(ct.ct_id);
	if (e) {
		struct flow_entry o = conn_told(e, &f);

		/* the name it had when it opened stays; the address may have
		 * another one by now */
		bool named = flow_hostname(&o) != NULL;
		if ((!named && flow_hostname(&f)) || (!o.dir && f.dir) ||
		    (!o.src_mac && f.src_mac) || (!o.dst_mac && f.dst_mac)) {
			if (named) {
				f.hostname_idx = o.hostname_idx;
				f.hostname_gen = o.hostname_gen;
			}
			conn_changed(e, &f);
		} else {
			f = o;
		}
	}
	if (lx->w) {
		/* the other pages hear of it here; its event will be no news then */
		if (!e) {
			conn_opened(ct.ct_id, &f);
			e = conn_get(ct.ct_id);
		}
		if (e) e->round = conn_round;
		else lx->w->again = true;
	}
	answer_add(lx, &f, ct.ct_id, true);
	return MNL_CB_OK;
}

/* The open connections as the first picture of a watch. Events that came
 * before are read first, those that come meanwhile after it: a connection
 * that the picture has is not news, one it lacks cannot go. */
static void live_picture(struct answer_ctx *lx)
{
	struct watch *w = lx->w, *o;
	bool stale = false;

	if (!conn_tbl) {
		conn_cap = CONN_MIN;
		conn_n = 0;
		conn_tbl = calloc(conn_cap, sizeof(*conn_tbl));
		memset(conn_recent, 0, sizeof(conn_recent));
	}
	if (!conn_tbl || ct_open() < 0) {
		watch_unset(w);
		lx->w = NULL;
		conn_stop();
		ct_scan(live_dump_cb, lx);
		return;
	}

	ct_read_cb(NULL, 0);
	w->set = false;
	w->round = ++conn_round;
	w->again = false;
	bool ok = ct_scan(live_dump_cb, lx), again = w->again || !ok;
	watch_clear(w);
	w->set = true;
	ct_read_cb(NULL, 0);

	/* what ended without an event */
	for (uint32_t i = 0; ok && i < conn_cap; i++)
		while (conn_tbl[i].ct_id && conn_tbl[i].round != conn_round) {
			conn_del(&conn_tbl[i]);
			stale = true;
		}
	for_each_watch(o, true)
		if (o == w ? again : stale) {
			o->again = true;
			news(o);
		}
}

/* as many columns as there are from "since" to now */
static struct bars *bars_new(struct blob_attr *since, struct blob_attr *step)
{
	uint32_t s = step ? blobmsg_get_u32(step) : 0;
	int64_t from = since ? blobmsg_get_u32(since) : 0, span = (int64_t)time(NULL) - from;
	struct bars *v;

	if (!s || !from || span <= 0 || (span - 1) / s >= BARS_MAX || !(v = calloc(1, sizeof(*v))))
		return NULL;
	v->from = from;
	v->step = s;
	v->n = (span - 1) / s + 1;
	return v;
}

static void bars_emit(struct bars *v)
{
	static const char *const NAME[2] = { [FLOW_ALLOWED] = "allowed", [FLOW_BLOCKED] = "blocked" };
	void *tbl = blobmsg_open_table(&b, "bars");

	blobmsg_add_u32(&b, "from", (uint32_t)v->from);
	blobmsg_add_u32(&b, "step", v->step);
	for (int k = 0; k < 2; k++) {
		void *arr = blobmsg_open_array(&b, NAME[k]);

		for (uint32_t i = 0; i < v->n; i++)
			blobmsg_add_u32(&b, NULL, v->count[k][i]);
		blobmsg_close_array(&b, arr);
	}
	blobmsg_close_table(&b, tbl);
}

static int answer(struct ubus_context *ctx, struct ubus_request_data *req,
		  struct blob_attr *msg, bool rows, bool live)
{
	struct blob_attr *tb[__Q_MAX];
	struct cmap cols[NUM_COLS];
	struct answer_ctx lx = { .woff = wall_offset(), .rows = rows, .limit = rows ? live ? LIVE_CAP : REPLY_CAP : 0 };
	struct watch *w;
	void *arr = NULL;

	blobmsg_parse(query_policy, __Q_MAX, tb, blob_data(msg), blob_len(msg));
	parse_filters(tb, lx.woff, &lx.ff);

	if (!rows) {
		live = tb[Q_LIVE] && blobmsg_get_bool(tb[Q_LIVE]);
		lx.topn = topn_of(tb[Q_LIMIT]);
		tb[Q_WATCH] = NULL;
		if (!live) lx.bars = bars_new(tb[Q_SINCE], tb[Q_STEP]);
	} else {
		if (tb[Q_FROM]) lx.from = blobmsg_get_u32(tb[Q_FROM]);
		if (tb[Q_OFFSET]) lx.offset = blobmsg_get_u32(tb[Q_OFFSET]);
		if (tb[Q_LIMIT] && blobmsg_get_u32(tb[Q_LIMIT]) < lx.limit) lx.limit = blobmsg_get_u32(tb[Q_LIMIT]);
		lx.topn = tb[Q_COUNTS] ? topn_of(tb[Q_COUNTS]) : 0;
	}
	if (lx.topn) {
		lx.cols = cols;
		cols_init(cols, lx.ff.cols);
	}

	w = watch_find(tb[Q_WATCH]);
	/* a further page of the list leaves the watch as it is */
	if (w && !lx.offset && !lx.from) {
		if (watch_set(w, &lx.ff, live)) lx.w = w;
		if (!live) conn_stop();
	}

	blob_buf_init(&b, 0);
	if (rows) arr = blobmsg_open_array(&b, "flows");
	if (live && lx.w) {
		live_picture(&lx);
	} else if (live) {
		ct_scan(live_dump_cb, &lx);
	} else {
		for (uint32_t i = 0; i < ring_count; i++) {
			uint32_t seq = ring_head - 1 - i;
			answer_add(&lx, &ring[seq & ring_mask], seq, false);
		}
	}
	if (!rows) {
		cols_emit(cols, lx.ff.cols, lx.total, lx.topn);
		if (lx.bars) {
			bars_emit(lx.bars);
			free(lx.bars);
		}
	} else {
		bool more = lx.seen > lx.offset + lx.emitted;

		blobmsg_close_array(&b, arr);
		blobmsg_add_u32(&b, "total", lx.total);
		blobmsg_add_u8(&b, "has_more", more);
		if (lx.cols) {
			arr = blobmsg_open_table(&b, "counts");
			cols_emit(cols, lx.ff.cols, lx.total, lx.topn);
			blobmsg_close_table(&b, arr);
		}
		if (!live) blobmsg_add_u32(&b, "first", ring_first());
		if (lx.w) blobmsg_add_u32(&b, "ver", lx.w->sent);
		if (w && w->set && !live) w->low = !more ? 0 : lx.emitted ? lx.last : w->low;
	}
	ubus_send_reply(ctx, req, b.head);
	return 0;
}

static int handle_query(struct ubus_context *ctx, struct ubus_object *obj,
			struct ubus_request_data *req, const char *method,
			struct blob_attr *msg)
{
	(void)obj; (void)method;
	return answer(ctx, req, msg, true, false);
}

static int handle_live(struct ubus_context *ctx, struct ubus_object *obj,
		       struct ubus_request_data *req, const char *method,
		       struct blob_attr *msg)
{
	(void)obj; (void)method;
	return answer(ctx, req, msg, true, true);
}

static int handle_counts(struct ubus_context *ctx, struct ubus_object *obj,
			 struct ubus_request_data *req, const char *method,
			 struct blob_attr *msg)
{
	(void)obj; (void)method;
	return answer(ctx, req, msg, false, false);
}

/* -- cortex-live opens and closes the watches, and listens to them -- */

enum { W_ID, W_ON, __W_MAX };
static const struct blobmsg_policy watch_policy[__W_MAX] = {
	[W_ID] = { .name = "id", .type = BLOBMSG_TYPE_STRING },
	[W_ON] = { .name = "on", .type = BLOBMSG_TYPE_BOOL },
};

static int handle_watch(struct ubus_context *ctx, struct ubus_object *obj,
			struct ubus_request_data *req, const char *method,
			struct blob_attr *msg)
{
	struct blob_attr *tb[__W_MAX];
	bool on, ok = false;

	(void)obj; (void)method;
	blobmsg_parse(watch_policy, __W_MAX, tb, blob_data(msg), blob_len(msg));
	if (!tb[W_ID] || !tb[W_ON] || !*blobmsg_get_string(tb[W_ID]) ||
	    strlen(blobmsg_get_string(tb[W_ID])) >= WATCH_ID)
		return UBUS_STATUS_INVALID_ARGUMENT;

	on = blobmsg_get_bool(tb[W_ON]);
	for (int i = 0; i < WATCH_MAX && !ok; i++) {
		struct watch *w = watches[i];

		if (w && !strcmp(w->id, blobmsg_get_string(tb[W_ID]))) {
			if (!on) watch_free(i);
			ok = true;
		}
	}
	for (int i = 0; i < WATCH_MAX && on && !ok; i++)
		if (!watches[i] && (watches[i] = calloc(1, sizeof(struct watch)))) {
			strcpy(watches[i]->id, blobmsg_get_string(tb[W_ID]));
			ok = true;
		}
	conn_stop();

	blob_buf_init(&b, 0);
	blobmsg_add_u8(&b, "ok", ok);
	ubus_send_reply(ctx, req, b.head);
	return 0;
}

static void watch_subscribed(struct ubus_context *ctx, struct ubus_object *obj)
{
	(void)ctx;
	if (obj->has_subscribers) return;
	for (int i = 0; i < WATCH_MAX; i++)
		watch_free(i);
	conn_stop();
}

/* -- records: for the history on a drive (cortex-flow-history) -- */

/* { after, limit, ids, locals, via }: the records after that one, the oldest first, each
 * with its value in the columns that a list entry does not name; those of ids
 * that are over by now; which records there are. */
enum { R_AFTER, R_LIMIT, R_IDS, __R_MAX };
static const struct blobmsg_policy records_policy[__R_MAX] = {
	[R_AFTER] = { .name = "after", .type = BLOBMSG_TYPE_INT32 },
	[R_LIMIT] = { .name = "limit", .type = BLOBMSG_TYPE_INT32 },
	[R_IDS]   = { .name = "ids",   .type = BLOBMSG_TYPE_ARRAY },
};

static void record_row(uint32_t id, int64_t woff, const struct flow_filter *ff)
{
	static const int more[] = { COL_SITE, COL_SRC_DEV, COL_DST_DEV, COL_SRC_COUNTRY, COL_DST_COUNTRY, COL_CLIENT };
	const struct flow_entry *f = &ring[id & ring_mask];
	char buf[INET6_ADDRSTRLEN];
	struct ckey k;

	flow_row(f, id, woff, false, ff);
	void *tbl = blobmsg_open_table(&b, NULL);
	for (unsigned i = 0; i < ARRAY_SIZE(more); i++)
		if (flow_key(f, ff, more[i], &k) && key_text(&k, buf))
			blobmsg_add_string(&b, COL_NAMES[more[i]], key_text(&k, buf));
	blobmsg_close_table(&b, tbl);
}

static int handle_records(struct ubus_context *ctx, struct ubus_object *obj,
			  struct ubus_request_data *req, const char *method,
			  struct blob_attr *msg)
{
	struct blob_attr *tb[__R_MAX], *q[__Q_MAX], *cur;
	struct flow_filter ff;
	uint32_t id = ring_first(), n = 0, limit;
	int64_t woff = wall_offset();
	char run[24];
	void *arr;
	int rem;

	(void)obj; (void)method;
	blobmsg_parse(records_policy, __R_MAX, tb, blob_data(msg), blob_len(msg));
	blobmsg_parse(query_policy, __Q_MAX, q, blob_data(msg), blob_len(msg));
	parse_filters(q, woff, &ff);	/* locals and via say something about a record too */
	if (tb[R_AFTER] && blobmsg_get_u32(tb[R_AFTER]) >= id && blobmsg_get_u32(tb[R_AFTER]) < ring_head)
		id = blobmsg_get_u32(tb[R_AFTER]) + 1;
	limit = tb[R_LIMIT] ? blobmsg_get_u32(tb[R_LIMIT]) : 0;
	if (limit > REPLY_CAP) limit = REPLY_CAP;

	blob_buf_init(&b, 0);
	/* the numbers begin anew with each start of the recorder */
	snprintf(run, sizeof(run), "%d.%u", (int)getpid(), ring_start_time);
	blobmsg_add_string(&b, "run", run);
	blobmsg_add_u32(&b, "first", ring_first());
	blobmsg_add_u32(&b, "next", ring_head);
	blobmsg_add_u32(&b, "capacity", ring_cap);
	/* in pairs: the list entry, and its other columns */
	arr = blobmsg_open_array(&b, "flows");
	for (; id != ring_head && n < limit; id++, n++)
		record_row(id, woff, &ff);
	blobmsg_close_array(&b, arr);
	arr = blobmsg_open_array(&b, "ended");
	if (tb[R_IDS])
		blobmsg_for_each_attr(cur, tb[R_IDS], rem) {
			if (blobmsg_type(cur) != BLOBMSG_TYPE_INT32) continue;
			id = blobmsg_get_u32(cur);
			if (id - ring_first() < ring_count && ring[id & ring_mask].end)
				record_row(id, woff, &ff);
		}
	blobmsg_close_array(&b, arr);
	ubus_send_reply(ctx, req, b.head);
	return 0;
}

/* the day's connections of each application: { since, apps: { name: n }, other: n } */
static int handle_apps(struct ubus_context *ctx, struct ubus_object *obj,
		       struct ubus_request_data *req, const char *method,
		       struct blob_attr *msg)
{
	(void)obj; (void)method; (void)msg;
	uint32_t from = mono_now(), day = APP_HOURS * 3600;

	from = from > day && from - day > ring_start_time ? from - day : ring_start_time;
	blob_buf_init(&b, 0);
	blobmsg_add_u32(&b, "since", mono_to_wall(from, wall_offset()));
	if (app_sums) {
		uint32_t n[APP_MAX + 1] = { 0 };

		apps_turn();
		for (unsigned i = 0; i <= app_n; i++)
			for (int h = 0; h < APP_HOURS; h++) n[i] += app_sums[i][h];
		void *t = blobmsg_open_table(&b, "apps");
		for (unsigned i = 1; i <= app_n; i++)
			if (n[i]) blobmsg_add_u32(&b, app_names[i], n[i]);
		blobmsg_close_table(&b, t);
		blobmsg_add_u32(&b, "other", n[0]);
	}
	ubus_send_reply(ctx, req, b.head);
	return 0;
}

/* the same by the hour: { first: when the oldest hour began, hours: { name: [ 24 numbers ] } } */
static int handle_app_hours(struct ubus_context *ctx, struct ubus_object *obj,
			    struct ubus_request_data *req, const char *method,
			    struct blob_attr *msg)
{
	(void)obj; (void)method; (void)msg;
	blob_buf_init(&b, 0);
	if (app_sums) {
		apps_turn();
		/* the router may run for less than a day: then the oldest hours are before its start */
		int64_t first = ((int64_t)app_hour - (APP_HOURS - 1)) * 3600 + wall_offset();

		blobmsg_add_u32(&b, "first", (uint32_t)first);
		void *t = blobmsg_open_table(&b, "hours");
		for (unsigned i = 1; i <= app_n; i++) {
			uint32_t n = 0;

			for (int h = 0; h < APP_HOURS; h++) n += app_sums[i][h];
			if (!n) continue;
			void *a = blobmsg_open_array(&b, app_names[i]);
			for (uint32_t h = 1; h <= APP_HOURS; h++)
				blobmsg_add_u32(&b, NULL, app_sums[i][(app_hour + h) % APP_HOURS]);
			blobmsg_close_array(&b, a);
		}
		blobmsg_close_table(&b, t);
	}
	ubus_send_reply(ctx, req, b.head);
	return 0;
}

static const struct ubus_method flows_methods[] = {
	UBUS_METHOD_NOARG("app_hours", handle_app_hours),
	UBUS_METHOD_NOARG("apps", handle_apps),
	UBUS_METHOD("query", handle_query, query_policy),
	UBUS_METHOD_NOARG("status", handle_status),
	UBUS_METHOD("set_mode", handle_set_mode, sm_policy),
	UBUS_METHOD("counts", handle_counts, query_policy),
	UBUS_METHOD("live", handle_live, query_policy),
	UBUS_METHOD("watch", handle_watch, watch_policy),
	UBUS_METHOD("records", handle_records, records_policy),
};

static struct ubus_object_type flows_type =
	UBUS_OBJECT_TYPE("cortex-flowd", flows_methods);

static struct ubus_object flows_obj = {
	.name = "cortex-flowd",
	.type = &flows_type,
	.methods = flows_methods,
	.n_methods = ARRAY_SIZE(flows_methods),
	.subscribe_cb = watch_subscribed,
};

/* ------------------------------------------------------------------ */
/*  UCI config reader                                                 */
/* ------------------------------------------------------------------ */

static void read_config(void)
{
	FILE *fp = popen("uci -q get cortex.flows.mode", "r");
	if (!fp)
		return;

	char buf[16] = "";
	if (fgets(buf, sizeof(buf), fp)) {
		char *nl = strchr(buf, '\n');
		if (nl) *nl = '\0';
		int m = mode_from_str(buf);
		if (m >= 0)
			record_mode = m;
	}

	pclose(fp);
}

/* ------------------------------------------------------------------ */
/*  Ring size from RAM                                                */
/* ------------------------------------------------------------------ */

static unsigned long read_memtotal_kb(void)
{
	FILE *fp = fopen("/proc/meminfo", "r");
	if (!fp)
		return 0;
	char line[128];
	unsigned long kb = 0;
	while (fgets(line, sizeof(line), fp)) {
		if (sscanf(line, "MemTotal: %lu kB", &kb) == 1)
			break;
	}
	fclose(fp);
	return kb;
}

static uint32_t ring_size_for_ram(void)
{
	unsigned long kb = read_memtotal_kb();
	if (kb >= 512 * 1024)  return 16384;
	if (kb >= 256 * 1024)  return 8192;
	return 4096;
}

static void dns_size_for_ram(uint16_t *host_cap, uint32_t *cache_cap)
{
	unsigned long kb = read_memtotal_kb();
	if (kb >= 512 * 1024)      { *host_cap = 8192; *cache_cap = 16384; }
	else if (kb >= 256 * 1024) { *host_cap = 4096; *cache_cap = 8192;  }
	else                       { *host_cap = 2048; *cache_cap = 4096;  }
}

/* ------------------------------------------------------------------ */
/*  Main                                                              */
/* ------------------------------------------------------------------ */

int main(void)
{
	/* procd logs what goes to stderr as an error: only failures go there */
	openlog("cortex-flowd", 0, LOG_DAEMON);
	ring_start_time = mono_now();
	record_mode = MODE_BLOCKED;
	read_config();

	if (record_mode == MODE_OFF) {
		syslog(LOG_INFO, "mode=off, exiting");
		return 0;
	}

	ring_cap = ring_size_for_ram();
	ring_mask = ring_cap - 1;
	ring = calloc(ring_cap, sizeof(*ring));
	if (!ring) {
		fprintf(stderr, "cortex-flowd: ring alloc failed\n");
		return 1;
	}

	uloop_init();

	ubus_ctx = ubus_connect(NULL);
	if (!ubus_ctx) {
		fprintf(stderr, "cortex-flowd: ubus_connect failed\n");
		free(ring);
		return 1;
	}

	ubus_add_uloop(ubus_ctx);

	if (ubus_add_object(ubus_ctx, &flows_obj)) {
		fprintf(stderr, "cortex-flowd: ubus_add_object failed\n");
		ubus_free(ubus_ctx);
		free(ring);
		return 1;
	}

	{
		uint16_t hcap; uint32_t ccap;
		dns_size_for_ram(&hcap, &ccap);
		dns_init(hcap, ccap);
		sni_init(ring_cap / 4);
	}
	apps_load(APPS_PATH);
#ifndef TEST_HOST
	geoip_load(&geoip_v4, GEOIP_V4_PATH);
	geoip_load(&geoip_v6, GEOIP_V6_PATH);
#endif

	if (dns_open() < 0)
		fprintf(stderr, "cortex-flowd: DNS socket open failed: %s\n",
			strerror(errno));
	if (sni_open() < 0)
		fprintf(stderr, "cortex-flowd: TLS socket open failed: %s\n",
			strerror(errno));

	if (record_mode == MODE_ALL) {
		track_cap = ring_cap;
		track_mask = track_cap - 1;
		track_tbl = calloc(track_cap, sizeof(*track_tbl));
		if (ct_open() < 0)
			fprintf(stderr, "cortex-flowd: conntrack netlink failed: %s\n",
				strerror(errno));
		else
			ct_dump();
	} else if (ct_open() < 0) {
		fprintf(stderr, "cortex-flowd: conntrack netlink failed: %s\n", strerror(errno));
	}

	if (kmsg_open() < 0)
		fprintf(stderr, "cortex-flowd: kmsg open failed: %s\n",
			strerror(errno));

	syslog(LOG_INFO, "running, mode=%s ring=%u (%u KB) ct=%s kmsg=%s dns=%s tls=%s",
		mode_str(record_mode), ring_cap,
		(uint32_t)(ring_cap * sizeof(*ring) / 1024),
		ct_ok ? "ok" : "off", kmsg_ok ? "ok" : "off",
		dns_ok ? "ok" : "off", sni_ok ? "ok" : "off");

	uloop_run();

	for (int i = 0; i < WATCH_MAX; i++)
		watch_free(i);
	ct_close();
	kmsg_close();
	dns_close();
	sni_close();
	dns_cleanup();
	free(sni_tbl);
	free(track_tbl);
	free(ring);
	ubus_free(ubus_ctx);
	uloop_done();

	return 0;
}
