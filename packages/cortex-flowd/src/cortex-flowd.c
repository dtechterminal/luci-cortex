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

#ifndef TEST_HOST
#include <linux/if_ether.h>
#include <linux/filter.h>
#include <net/if.h>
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
/*  Flow record (56 bytes)                                            */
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
};

enum flow_dir { DIR_ANY = 0, DIR_INCOMING, DIR_OUTGOING, DIR_INTERNAL };

enum { FLOW_ALLOWED = 0, FLOW_BLOCKED = 1 };
#define FLOW_OFFLOAD_BIT 0x80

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

#define NAME_TABLE_CAP 64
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
static uint64_t sni_packets;	/* what the kernel's filter let through */
static uint64_t sni_names;

static void sni_init(uint32_t cap)
{
	sni_tbl = calloc(cap, sizeof(*sni_tbl));
	sni_cap = sni_tbl ? cap : 0;
}

/* the connection's entry; else, with make, a free one or the oldest */
static struct sni_entry *sni_find(const uint8_t *src, const uint8_t *dst,
				  uint16_t sport, uint8_t family, bool make)
{
	if (!sni_cap) return NULL;

	uint32_t h = (dns_addr_hash(src, family) * 31 + dns_addr_hash(dst, family)) * 31 + sport;
	h ^= h >> 15;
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
static bool tls_client_hello_name(const uint8_t *p, size_t len, char out[DNS_HOST_LEN])
{
	/* record: type 22, version 3.x, length; handshake: type 1, length */
	if (len < 9 || p[0] != 22 || p[1] != 3 || p[5] != 1) return false;

	size_t rec = 5 + be16(p + 3), msg = 9 + ((size_t)p[6] << 16 | be16(p + 7));
	size_t end = len < rec ? len : rec;
	if (msg < end) end = msg;

	size_t pos = 9 + 2 + 32;			/* version, random */
	if (pos + 1 > end || p[pos] > 32) return false;
	pos += 1 + p[pos];				/* session */
	if (pos + 2 > end) return false;
	pos += 2 + be16(p + pos);			/* ciphers */
	if (pos + 1 > end) return false;
	pos += 1 + p[pos];				/* compression */
	if (pos + 2 > end) return false;
	size_t ext = pos + 2 + be16(p + pos);		/* extensions */
	pos += 2;
	if (ext < end) end = ext;

	while (pos + 4 <= end) {
		size_t type = be16(p + pos), n = be16(p + pos + 2);

		pos += 4;
		if (n > end - pos) return false;
		if (type == 0) {			/* server_name: one host_name */
			if (n < 5 || be16(p + pos) != n - 2 || p[pos + 2] != 0 || be16(p + pos + 3) != n - 5)
				return false;
			return sni_valid_name(p + pos + 5, n - 5, out);
		}
		pos += n;
	}
	return false;
}

static void sni_learned(const struct sni_entry *e);

/* an IP packet that the kernel's filter let through */
static void tls_deliver(const uint8_t *pkt, size_t ip, size_t len, uint16_t ethertype)
{
	uint8_t src[16] = { 0 }, dst[16] = { 0 }, family;
	char name[DNS_HOST_LEN];
	size_t tcp, total;

	if (ethertype == 0x0800) {
		if (ip + 20 > len) return;
		size_t ihl = (pkt[ip] & 0x0F) * 4;
		if (pkt[ip] >> 4 != 4 || ihl < 20 || pkt[ip + 9] != 6 || be16(pkt + ip + 6) & 0x1FFF) return;
		total = be16(pkt + ip + 2);
		tcp = ip + ihl;
		family = AF_INET;
		memcpy(src, pkt + ip + 12, 4);
		memcpy(dst, pkt + ip + 16, 4);
	} else if (ethertype == 0x86dd) {
		if (ip + 40 > len) return;
		if (pkt[ip] >> 4 != 6 || pkt[ip + 6] != 6) return;
		total = be16(pkt + ip + 4);
		if (total) total += 40;
		tcp = ip + 40;
		family = AF_INET6;
		memcpy(src, pkt + ip + 8, 16);
		memcpy(dst, pkt + ip + 24, 16);
	} else {
		return;
	}
	/* not what pads a short frame (0: put together by the kernel, longer
	 * than the field can say) */
	if (total && ip + total < len) len = ip + total;

	if (tcp + 20 > len || be16(pkt + tcp + 2) != 443) return;
	size_t data = tcp + (pkt[tcp + 12] >> 4) * 4;
	if (data < tcp + 20 || data >= len) return;

	if (!tls_client_hello_name(pkt + data, len - data, name)) return;

	/* the same packet comes by on several interfaces */
	uint16_t idx = dns_host_intern(name, strlen(name)), sport = (uint16_t)be16(pkt + tcp);
	struct sni_entry *e = idx ? sni_find(src, dst, sport, family, true) : NULL;
	if (!e) return;
	uint32_t now = mono_now();
	bool known = e->family == family && e->sport == sport && !memcmp(e->src, src, 16) && !memcmp(e->dst, dst, 16) &&
		     e->host_idx == idx && e->host_gen == dns_host_gen[idx] && now - e->ts <= SNI_FRESH;

	if (known) return;
	*e = (struct sni_entry){ .ts = now, .sport = sport, .host_idx = idx, .host_gen = dns_host_gen[idx], .family = family };
	memcpy(e->src, src, 16);
	memcpy(e->dst, dst, 16);
	sni_names++;
	sni_learned(e);
}

static void tls_handle_packet(const uint8_t *pkt, size_t len)
{
	uint16_t ethertype;
	size_t ip;

	if (frame_ip(pkt, len, &ip, &ethertype))
		tls_deliver(pkt, ip, len, ethertype);
}

static void tls_handle_raw_ip(const uint8_t *pkt, size_t len)
{
	if (len && (pkt[0] >> 4 == 4 || pkt[0] >> 4 == 6))
		tls_deliver(pkt, 0, len, pkt[0] >> 4 == 4 ? 0x0800 : 0x86dd);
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
		sni_packets++;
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
static uint32_t ring_head;
static uint32_t ring_count;
static uint32_t ring_start_time;

static uint32_t ring_write(const struct flow_entry *f)
{
	uint32_t idx = ring_head & ring_mask;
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
	uint32_t ts;
};

static struct track_entry *track_tbl;
static uint32_t track_cap;
static uint32_t track_mask;
static uint64_t track_full;

static void track_put(uint32_t ct_id, uint32_t ring_idx, uint32_t ts)
{
	if (!ct_id || !track_tbl) return;
	uint32_t idx = ct_id & track_mask;

	for (uint32_t i = 0; i < track_cap; i++) {
		uint32_t pos = (idx + i) & track_mask;

		if (!track_tbl[pos].ct_id || track_tbl[pos].ct_id == ct_id) {
			track_tbl[pos].ct_id = ct_id;
			track_tbl[pos].ring_idx = ring_idx;
			track_tbl[pos].ts = ts;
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
			return true;
		}

		if (!track_tbl[pos].ct_id)
			break;
	}

	return false;
}

static bool track_get(uint32_t ct_id, uint32_t *start_ts)
{
	if (!ct_id || !track_tbl) return false;
	uint32_t idx = ct_id & track_mask;
	for (uint32_t i = 0; i < track_cap; i++) {
		uint32_t pos = (idx + i) & track_mask;
		if (track_tbl[pos].ct_id == ct_id) {
			*start_ts = track_tbl[pos].ts;
			return true;
		}
		if (!track_tbl[pos].ct_id) break;
	}
	return false;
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
static int own_n;
static uint32_t own_at;
static bool own_read;

struct own_route { struct local_subnet net; int oif; bool mine; };
struct own_ctx {
	struct own_route *r;
	int n, wan[OWN_WANS], n_wan;
};

static void own_wan(struct own_ctx *cx, int oif)
{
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
		own_wan(cx, r.oif);
		for (; nh && RTNH_OK(nh, nhlen); nhlen -= RTNH_ALIGN(nh->rtnh_len), nh = RTNH_NEXT(nh))
			own_wan(cx, nh->rtnh_ifindex);
	} else if ((r.mine || rt->rtm_type == RTN_UNICAST) && cx->n < OWN_ROUTES) {
		cx->r[cx->n++] = r;
	}

	return MNL_CB_OK;
}

static void own_add(struct local_subnet *net)
{
	mask_subnet(net);
	for (int i = 0; i < own_n; i++)
		if (subnet_eq(&own_nets[i], net)) return;
	if (own_n < OWN_MAX)
		own_nets[own_n++] = *net;
}

static void own_set(struct own_ctx *cx)
{
	own_n = 0;
	for (int i = 0; i < cx->n; i++) {
		bool wan = false;
		for (int k = 0; k < cx->n_wan; k++)
			if (cx->wan[k] == cx->r[i].oif) wan = true;
		if (cx->r[i].mine || !wan)
			own_add(&cx->r[i].net);
	}
	own_at = mono_now();
	own_read = true;
}

static void own_refresh(uint32_t age)
{
	if (own_read && mono_now() - own_at < age)
		return;

	char buf[MNL_SOCKET_BUFFER_SIZE];
	struct mnl_socket *nl = mnl_socket_open(NETLINK_ROUTE);
	struct own_ctx cx = { .r = calloc(OWN_ROUTES, sizeof(struct own_route)) };

	/* not before the next time, also when it fails */
	own_at = mono_now();
	own_read = true;

	if (nl && cx.r && mnl_socket_bind(nl, 0, MNL_SOCKET_AUTOPID) >= 0) {
		struct timeval tv = { .tv_sec = 1 };
		setsockopt(mnl_socket_get_fd(nl), SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

		struct nlmsghdr *nlh = mnl_nlmsg_put_header(buf);
		nlh->nlmsg_type = RTM_GETROUTE;
		nlh->nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
		nlh->nlmsg_seq = 1;
		struct rtmsg *rt = mnl_nlmsg_put_extra_header(nlh, sizeof(*rt));
		rt->rtm_family = AF_UNSPEC;

		int r = MNL_CB_ERROR;
		if (mnl_socket_sendto(nl, nlh, nlh->nlmsg_len) >= 0) {
			unsigned int portid = mnl_socket_get_portid(nl);
			ssize_t n;
			while ((n = mnl_socket_recvfrom(nl, buf, sizeof(buf))) > 0) {
				r = mnl_cb_run(buf, n, 1, portid, own_route_cb, &cx);
				if (r <= MNL_CB_STOP) break;
			}
		}
		if (r == MNL_CB_STOP)
			own_set(&cx);
	}
	if (nl) mnl_socket_close(nl);
	free(cx.r);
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

/* a name that came after its connection was recorded, as it mostly does */
#define SNI_LOOK_BACK 512
static void sni_learned(const struct sni_entry *e)
{
	for (uint32_t i = 0; i < ring_count && i < SNI_LOOK_BACK; i++) {
		struct flow_entry *f = &ring[(ring_head - 1 - i) & ring_mask];

		if (f->start + 60 < e->ts) break;
		if (f->sport != e->sport || f->dport != 443 || f->proto != IPPROTO_TCP || f->family != e->family ||
		    f->end || f->result & FLOW_BLOCKED || memcmp(f->src, e->src, 16) || memcmp(f->dst, e->dst, 16))
			continue;
		if (f->dir != DIR_INTERNAL && !remote_is_src(f)) {
			f->hostname_idx = e->host_idx;
			f->hostname_gen = e->host_gen;
		}
		break;
	}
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

static int ct_data_cb(const struct nlmsghdr *nlh, void *data)
{
	(void)data;

	if (record_mode != MODE_ALL)
		return MNL_CB_OK;

	struct nfgenmsg *nfg = mnl_nlmsg_get_payload(nlh);
	int type = NFNL_MSG_TYPE(nlh->nlmsg_type);
	struct ct_parsed ct;
	const struct nlattr *attr;
	uint32_t now = mono_now();

	memset(&ct, 0, sizeof(ct));
	ct.family = nfg->nfgen_family;

	mnl_attr_for_each(attr, nlh, sizeof(*nfg)) {
		switch (mnl_attr_get_type(attr)) {
		case CTA_TUPLE_ORIG:
			parse_tuple(attr, &ct);
			break;
		case CTA_STATUS:
			ct.status = ntohl(mnl_attr_get_u32(attr));
			break;
		case CTA_TIMEOUT:
			ct.timeout = ntohl(mnl_attr_get_u32(attr));
			break;
		case CTA_ID:
			ct.ct_id = ntohl(mnl_attr_get_u32(attr));
			break;
		}
	}

	struct flow_entry f;
	memset(&f, 0, sizeof(f));
	f.family = ct.family;
	f.proto = ct.proto;
	memcpy(f.src, ct.src, 16);
	memcpy(f.dst, ct.dst, 16);
	f.sport = ct.sport;
	f.dport = ct.dport;
	f.result = FLOW_ALLOWED;
	if (ct.status & (IPS_OFFLOAD | IPS_HW_OFFLOAD))
		f.result |= FLOW_OFFLOAD_BIT;

	if (should_skip(&f))
		return MNL_CB_OK;

	if (type == IPCTNL_MSG_CT_NEW && !ct_dumping)
		sni_forget(&f, SNI_FRESH + 1);
	flow_enrich(&f);
	if (type == IPCTNL_MSG_CT_DELETE)
		sni_forget(&f, 0);

	if (type == IPCTNL_MSG_CT_NEW) {
		f.start = now;
		uint32_t idx = ring_write(&f);
		track_put(ct.ct_id, idx, now);
	} else if (type == IPCTNL_MSG_CT_DELETE) {
		uint32_t ridx, start_ts;

		if (track_pop(ct.ct_id, &ridx, &start_ts)) {
			struct flow_entry *rf = &ring[ridx & ring_mask];

			if (rf->end == 0 && rf->proto == ct.proto &&
			    rf->sport == ct.sport && rf->dport == ct.dport &&
			    !memcmp(rf->src, ct.src, 16) &&
			    !memcmp(rf->dst, ct.dst, 16)) {
				rf->end = now;
				if (ct.status & (IPS_OFFLOAD | IPS_HW_OFFLOAD))
					rf->result |= FLOW_OFFLOAD_BIT;
				return MNL_CB_OK;
			}
		}

		f.start = now;
		f.end = now;
		ring_write(&f);
	}

	return MNL_CB_OK;
}

static void ct_read_cb(struct uloop_fd *u, unsigned int events)
{
	(void)u; (void)events;

	char buf[MNL_SOCKET_BUFFER_SIZE];
	ssize_t ret;

	while ((ret = mnl_socket_recvfrom(ct_nl, buf, sizeof(buf))) > 0)
		mnl_cb_run(buf, ret, 0, 0, ct_data_cb, NULL);

	if (ret < 0 && errno == ENOBUFS)
		events_lost++;
}

static void ct_close(void)
{
	if (!ct_nl) return;
	uloop_fd_delete(&ct_ufd);
	mnl_socket_close(ct_nl);
	ct_nl = NULL;
	ct_ok = false;
}

static int ct_open(void)
{
	ct_close();

	ct_nl = mnl_socket_open(NETLINK_NETFILTER);
	if (!ct_nl)
		return -1;

	unsigned int groups =
		(1 << (NFNLGRP_CONNTRACK_NEW - 1)) |
		(1 << (NFNLGRP_CONNTRACK_DESTROY - 1));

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

static void ct_dump(void)
{
	struct mnl_socket *dump_nl = mnl_socket_open(NETLINK_NETFILTER);
	if (!dump_nl) return;

	if (mnl_socket_bind(dump_nl, 0, MNL_SOCKET_AUTOPID) < 0) {
		mnl_socket_close(dump_nl);
		return;
	}

	int fd = mnl_socket_get_fd(dump_nl);
	struct timeval tv = { .tv_sec = 5 };
	setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

	char sendbuf[MNL_SOCKET_BUFFER_SIZE];
	struct nlmsghdr *nlh = mnl_nlmsg_put_header(sendbuf);
	nlh->nlmsg_type = (NFNL_SUBSYS_CTNETLINK << 8) | IPCTNL_MSG_CT_GET;
	nlh->nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
	uint32_t seq = (uint32_t)time(NULL);
	nlh->nlmsg_seq = seq;
	struct nfgenmsg *nfh = mnl_nlmsg_put_extra_header(nlh, sizeof(*nfh));
	nfh->nfgen_family = AF_UNSPEC;
	nfh->version = NFNETLINK_V0;
	nfh->res_id = 0;

	if (mnl_socket_sendto(dump_nl, nlh, nlh->nlmsg_len) < 0) {
		mnl_socket_close(dump_nl);
		return;
	}

	int saved_mode = record_mode;
	record_mode = MODE_ALL;
	ct_dumping = true;

	char rcvbuf[MNL_SOCKET_BUFFER_SIZE];
	ssize_t ret;
	unsigned int portid = mnl_socket_get_portid(dump_nl);
	while ((ret = mnl_socket_recvfrom(dump_nl, rcvbuf, sizeof(rcvbuf))) > 0) {
		int r = mnl_cb_run(rcvbuf, ret, seq, portid, ct_data_cb, NULL);
		if (r <= MNL_CB_STOP)
			break;
	}

	record_mode = saved_mode;
	ct_dumping = false;
	mnl_socket_close(dump_nl);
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

static const char *proto_name(uint8_t p)
{
	switch (p) {
	case 6:  return "tcp";
	case 17: return "udp";
	case 1:  return "icmp";
	case 58: return "icmpv6";
	default: return "other";
	}
}

static void *flow_to_blob(const struct flow_entry *f, int64_t offset,
			  bool is_live, enum flow_dir dir)
{
	static const char *const DIR[] = { NULL, "incoming", "outgoing", "internal" };
	char src[INET6_ADDRSTRLEN], dst[INET6_ADDRSTRLEN];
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
	if (f->start) {
		blobmsg_add_u32(&b, "start", mono_to_wall(f->start, offset));
		if (f->end && !is_live) {
			blobmsg_add_u32(&b, "end", mono_to_wall(f->end, offset));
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
	if (f->dst_country) {
		const char *cc = geoip_code(f->dst_country);
		if (cc)
			blobmsg_add_string(&b, "country", cc);
	}
	if (dir)
		blobmsg_add_string(&b, "dir", DIR[dir]);
	if (remote_is_src(f))
		blobmsg_add_string(&b, "remote", "src");
	if (f->in_idx && f->in_idx <= name_count)
		blobmsg_add_string(&b, "in", name_table[f->in_idx]);
	if (f->out_idx && f->out_idx <= name_count)
		blobmsg_add_string(&b, "out", name_table[f->out_idx]);

	return tbl;
}

/* ------------------------------------------------------------------ */
/*  Unified filter: parse once, match everywhere (query/counts/live)   */
/* ------------------------------------------------------------------ */

enum {
	Q_FILTER, Q_SINCE, Q_BEFORE, Q_SEARCH, Q_OFFSET, Q_LIMIT,
	Q_DIRECTION, Q_LOCALS,
	Q_COUNTRY, Q_PROTO, Q_DPORT, Q_SRC, Q_DST, Q_POLICY, Q_LIVE,
	Q_PORTS, Q_HOSTS, Q_ADDRS,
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
};

#define COUNTRY_SET_MAX 16
#define LIST_MAX        32

struct addr_list {
	uint8_t a[LIST_MAX][16];
	uint8_t fam[LIST_MAX];
	int n;
};

struct name_list {
	char s[LIST_MAX][DNS_HOST_LEN];
	int n;
};

/* one bit per filter; the low ones are the columns of "counts" */
enum { COL_SRC, COL_DST, COL_COUNTRY, COL_PROTO, COL_PORT, COL_RESULT, COL_POLICY, COL_DIR, COL_HOST, COL_SITE, NUM_COLS, FF_OTHER = NUM_COLS };

struct flow_filter {
	int result;
	uint32_t since_mono, before_mono;
	const char *search;
	struct addr_list search_addrs;
	struct local_subnet locals[MAX_LOCALS];
	int n_locals;
	unsigned dir_mask;
	uint8_t country_set[COUNTRY_SET_MAX];
	int n_countries;
	bool country_unknown;
	bool has_country;
	uint8_t proto_filter;
	bool has_proto;
	bool proto_other;
	uint16_t ports[LIST_MAX];
	int n_ports;
	struct addr_list srcs, dsts;
	struct name_list dst_names, hosts;
	uint8_t policy_idx;
	bool has_policy;
	bool impossible;
};

/* the items of a comma-separated text: addresses go to al, other words to nl
 * (as a destination: a part of the name, or "=" and the whole name) */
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
		uint8_t fam = inet_pton(AF_INET6, tok, a) == 1 ? AF_INET6 : inet_pton(AF_INET, tok, a) == 1 ? AF_INET : 0;

		if (fam && al && al->n < LIST_MAX) {
			memcpy(al->a[al->n], a, 16);
			al->fam[al->n++] = fam;
		} else if (!fam && nl && nl->n < LIST_MAX) {
			memcpy(nl->s[nl->n++], tok, n + 1);
		}
	}
}

static bool in_addrs(const struct addr_list *l, const uint8_t *addr, uint8_t fam)
{
	for (int i = 0; i < l->n; i++)
		if (l->fam[i] == fam && !memcmp(l->a[i], addr, fam == AF_INET6 ? 16 : 4))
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

	if (tb[Q_COUNTRY]) {
		ff->has_country = true;
		const char *cc = blobmsg_get_string(tb[Q_COUNTRY]);
		char tmp[128]; snprintf(tmp, sizeof(tmp), "%s", cc);
		for (char *tok = strtok(tmp, ","); tok; tok = strtok(NULL, ",")) {
			while (*tok == ' ') tok++;
			if (!strcasecmp(tok, "unknown")) {
				ff->country_unknown = true;
			} else if (tok[0] && tok[1]) {
				char upper[3] = { (char)toupper(tok[0]), (char)toupper(tok[1]), 0 };
				uint8_t ci = geoip_idx_from_code(upper);
				if (ci && ff->n_countries < COUNTRY_SET_MAX)
					ff->country_set[ff->n_countries++] = ci;
			}
		}
		if (!ff->n_countries && !ff->country_unknown)
			ff->impossible = true;
	}

	if (tb[Q_PROTO]) {
		ff->has_proto = true;
		const char *ps = blobmsg_get_string(tb[Q_PROTO]);
		if (!strcmp(ps, "tcp"))        ff->proto_filter = 6;
		else if (!strcmp(ps, "udp"))   ff->proto_filter = 17;
		else if (!strcmp(ps, "icmp"))  ff->proto_filter = 1;
		else if (!strcmp(ps, "icmpv6")) ff->proto_filter = 58;
		else if (!strcmp(ps, "other")) ff->proto_other = true;
		else ff->impossible = true;
	}

	if (tb[Q_DPORT] && blobmsg_get_u32(tb[Q_DPORT]))
		ff->ports[ff->n_ports++] = (uint16_t)blobmsg_get_u32(tb[Q_DPORT]);
	if (tb[Q_PORTS]) {
		const char *s = blobmsg_get_string(tb[Q_PORTS]);
		for (; *s && ff->n_ports < LIST_MAX; s += strcspn(s, ","), s += *s == ',') {
			char *end;
			unsigned long v = strtoul(s, &end, 10);
			if (end != s && v <= 65535)
				ff->ports[ff->n_ports++] = (uint16_t)v;
		}
		if (!ff->n_ports) ff->impossible = true;
	}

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

	if (tb[Q_POLICY]) {
		ff->has_policy = true;
		const char *pn = blobmsg_get_string(tb[Q_POLICY]);
		ff->policy_idx = 0;
		for (uint8_t i = 1; i <= name_count; i++) {
			if (!strcmp(name_table[i], pn)) { ff->policy_idx = i; break; }
		}
		if (!ff->policy_idx) ff->impossible = true;
	}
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
	return in_addrs(&ff->search_addrs, f->src, f->family) || in_addrs(&ff->search_addrs, f->dst, f->family);
}

/* The filters that f does not pass, one bit each. counts() lists for a
 * column what its own filter hides too, so more values can be picked. */
static unsigned flow_misses(const struct flow_entry *f, const struct flow_filter *ff)
{
	unsigned miss = 0;
	const char *hn = flow_hostname(f);

	if (ff->impossible || f->start < ff->since_mono || f->start >= ff->before_mono)
		return 1u << FF_OTHER;
	if (ff->search && ff->search[0] && !search_matches(f, ff))
		return 1u << FF_OTHER;
	if (ff->hosts.n) {
		bool ok = false;
		for (int i = 0; hn && i < ff->hosts.n && !ok; i++)
			ok = host_ends(hn, ff->hosts.s[i]);
		if (!ok) miss |= 1u << COL_HOST;
	}

	if (ff->result >= 0 && (f->result & FLOW_BLOCKED) != (uint8_t)ff->result)
		miss |= 1u << COL_RESULT;

	if (ff->dir_mask && !(ff->dir_mask & (1u << flow_direction(f, ff->locals, ff->n_locals))))
		miss |= 1u << COL_DIR;

	if (ff->has_country) {
		bool ok = ff->country_unknown && f->dst_country == 0;
		for (int i = 0; i < ff->n_countries && !ok; i++)
			ok = f->dst_country == ff->country_set[i];
		if (!ok) miss |= 1u << COL_COUNTRY;
	}

	if (ff->has_proto && (ff->proto_other ? strcmp(proto_name(f->proto), "other") != 0 : f->proto != ff->proto_filter))
		miss |= 1u << COL_PROTO;

	if (ff->n_ports) {
		bool ok = false;
		for (int i = 0; i < ff->n_ports && !ok; i++)
			ok = f->dport == ff->ports[i];
		if (!ok) miss |= 1u << COL_PORT;
	}

	if (ff->srcs.n && !in_addrs(&ff->srcs, f->src, f->family))
		miss |= 1u << COL_SRC;

	if (ff->dsts.n || ff->dst_names.n) {
		bool ok = in_addrs(&ff->dsts, f->dst, f->family);
		char buf[INET6_ADDRSTRLEN];

		/* an incoming flow's name is its source's */
		if (remote_is_src(f)) hn = NULL;
		fmt_addr(f, 1, buf, sizeof(buf));
		for (int i = 0; i < ff->dst_names.n && !ok; i++)
			ok = ff->dst_names.s[i][0] == '=' ? hn && !strcmp(hn, ff->dst_names.s[i] + 1) :
			     (hn && strstr(hn, ff->dst_names.s[i])) || strstr(buf, ff->dst_names.s[i]);
		if (!ok) miss |= 1u << COL_DST;
	}

	if (ff->has_policy && f->name_idx != ff->policy_idx)
		miss |= 1u << COL_POLICY;

	return miss;
}

static bool flow_matches(const struct flow_entry *f, const struct flow_filter *ff)
{
	return !flow_misses(f, ff);
}

static int handle_query(struct ubus_context *ctx, struct ubus_object *obj,
			struct ubus_request_data *req, const char *method,
			struct blob_attr *msg)
{
	(void)obj; (void)method;

	struct blob_attr *tb[__Q_MAX];
	blobmsg_parse(query_policy, __Q_MAX, tb,
		      blob_data(msg), blob_len(msg));

	int64_t woff = wall_offset();
	struct flow_filter ff;
	parse_filters(tb, woff, &ff);

	uint32_t offset = tb[Q_OFFSET] ? blobmsg_get_u32(tb[Q_OFFSET]) : 0;
	uint32_t limit = tb[Q_LIMIT] ? blobmsg_get_u32(tb[Q_LIMIT]) : REPLY_CAP;
	if (limit > REPLY_CAP) limit = REPLY_CAP;

	blob_buf_init(&b, 0);
	void *arr = blobmsg_open_array(&b, "flows");

	uint32_t matched = 0, emitted = 0;

	for (uint32_t i = 0; i < ring_count; i++) {
		uint32_t idx = (ring_head - 1 - i) & ring_mask;
		const struct flow_entry *f = &ring[idx];

		if (!flow_matches(f, &ff)) continue;

		if (matched >= offset && emitted < limit) {
			void *tbl = flow_to_blob(f, woff, false, flow_direction(f, ff.locals, ff.n_locals));
			blobmsg_close_table(&b, tbl);
			emitted++;
		}
		matched++;
	}

	blobmsg_close_array(&b, arr);
	blobmsg_add_u32(&b, "total", matched);
	blobmsg_add_u8(&b, "has_more", matched > offset + emitted);
	ubus_send_reply(ctx, req, b.head);

	return 0;
}

static int handle_status(struct ubus_context *ctx, struct ubus_object *obj,
			 struct ubus_request_data *req, const char *method,
			 struct blob_attr *msg)
{
	(void)obj; (void)method; (void)msg;

	int64_t offset = wall_offset();

	uint32_t oldest = 0;
	if (ring_count > 0) {
		uint32_t oidx = (ring_count >= ring_cap)
			? (ring_head & ring_mask) : 0;
		oldest = mono_to_wall(ring[oidx].start, offset);
	}

	blob_buf_init(&b, 0);
	blobmsg_add_string(&b, "mode", mode_str(record_mode));
	blobmsg_add_u32(&b, "entries", ring_count);
	blobmsg_add_u32(&b, "capacity", ring_cap);
	blobmsg_add_u32(&b, "entry_bytes", (uint32_t)sizeof(struct flow_entry));
	blobmsg_add_u32(&b, "ram_bytes",
		(uint32_t)(ring_cap * sizeof(struct flow_entry) + sni_cap * sizeof(struct sni_entry) +
			   (track_tbl ? track_cap * sizeof(struct track_entry) : 0)));
	blobmsg_add_u32(&b, "oldest", oldest);
	blobmsg_add_u32(&b, "since", mono_to_wall(ring_start_time, offset));
	blobmsg_add_u32(&b, "now", (uint32_t)time(NULL));
	blobmsg_add_u8(&b, "ct_ok", ct_ok);
	blobmsg_add_u8(&b, "kmsg_ok", kmsg_ok);
	blobmsg_add_u8(&b, "dns_ok", dns_ok);
	blobmsg_add_u64(&b, "dns_packets", dns_packets);
	blobmsg_add_u8(&b, "tls_ok", sni_ok);
	blobmsg_add_u64(&b, "tls_packets", sni_packets);
	blobmsg_add_u64(&b, "tls_names", sni_names);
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
		}
		if (ct_open() == 0)
			ct_dump();
		else
			fprintf(stderr, "cortex-flowd: conntrack open failed: %s\n",
				strerror(errno));
	} else if (old == MODE_ALL && m != MODE_ALL) {
		ct_close();
		free(track_tbl);
		track_tbl = NULL;
		track_cap = 0;
		track_mask = 0;
	}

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

/* counts: scan ring or live with filters, return totals + top-N per column */

#define TOPN_DEFAULT 10
#define TOPN_MAX     250
#define CMAP_KEY_LEN DNS_HOST_LEN
#define CMAP_CAP     2048

struct cmap_entry {
	char key[CMAP_KEY_LEN];
	uint32_t count;
};

struct cmap {
	struct cmap_entry *e;
	uint32_t cap;
	uint32_t mask;
	uint32_t n;
	uint32_t rest;
};

static void cmap_init(struct cmap *m, uint32_t cap)
{
	m->e = calloc(cap, sizeof(struct cmap_entry));
	if (!m->e) { memset(m, 0, sizeof(*m)); return; }
	m->cap = cap;
	m->mask = cap - 1;
	m->n = 0;
	m->rest = 0;
}

static void cmap_add(struct cmap *m, const char *key)
{
	if (!m->e) { m->rest++; return; }
	uint32_t h = dns_name_hash(key, strlen(key));
	uint32_t idx = h & m->mask;
	for (uint32_t i = 0; i < m->cap; i++) {
		uint32_t pos = (idx + i) & m->mask;
		if (!m->e[pos].count) {
			snprintf(m->e[pos].key, CMAP_KEY_LEN, "%s", key);
			m->e[pos].count = 1;
			m->n++;
			return;
		}
		if (!strcmp(m->e[pos].key, key)) {
			m->e[pos].count++;
			return;
		}
	}
	m->rest++;
}

static void cmap_free(struct cmap *m)
{
	free(m->e);
	memset(m, 0, sizeof(*m));
}

static int cmap_cmp(const void *a, const void *b)
{
	uint32_t ca = ((const struct cmap_entry *)a)->count;
	uint32_t cb = ((const struct cmap_entry *)b)->count;
	return (ca > cb) ? -1 : (ca < cb) ? 1 : 0;
}

static void cmap_emit(struct cmap *m, const char *name, uint32_t topn)
{
	if (!m->n) {
		void *tbl = blobmsg_open_table(&b, name);
		if (m->rest) blobmsg_add_u32(&b, "_rest", m->rest);
		blobmsg_close_table(&b, tbl);
		return;
	}
	struct cmap_entry *sorted = malloc(m->n * sizeof(*sorted));
	if (!sorted) {
		void *tbl = blobmsg_open_table(&b, name);
		blobmsg_close_table(&b, tbl);
		return;
	}
	uint32_t j = 0;
	for (uint32_t i = 0; i < m->cap && j < m->n; i++)
		if (m->e[i].count) sorted[j++] = m->e[i];
	qsort(sorted, j, sizeof(*sorted), cmap_cmp);

	void *tbl = blobmsg_open_table(&b, name);
	uint32_t rest = m->rest;
	for (uint32_t i = 0; i < j; i++) {
		if (i < topn)
			blobmsg_add_u32(&b, sorted[i].key, sorted[i].count);
		else
			rest += sorted[i].count;
	}
	if (rest) blobmsg_add_u32(&b, "_rest", rest);
	blobmsg_close_table(&b, tbl);
	free(sorted);
}

/* miss: see flow_misses(); a flow that only the filter of one column hides is
 * counted in that column. -> the flow passes all filters */
static bool counts_add_flow(struct cmap cols[NUM_COLS], const struct flow_entry *f,
			    const struct flow_filter *ff)
{
	static const char *const DIR[] = { NULL, "incoming", "outgoing", "internal" };
	unsigned miss = flow_misses(f, ff);
	char buf[INET6_ADDRSTRLEN];

	if (miss & (miss - 1) || miss >> FF_OTHER)
		return false;
#define cmap_add(m, key) do { if (!miss || miss == 1u << ((m) - cols)) (cmap_add)(m, key); } while (0)
	enum flow_dir dir = flow_direction(f, ff->locals, ff->n_locals);
	if (dir) cmap_add(&cols[COL_DIR], DIR[dir]);
	fmt_addr(f, 0, buf, sizeof(buf));
	cmap_add(&cols[COL_SRC], buf);
	const char *hn = flow_hostname(f);
	if (hn) cmap_add(&cols[COL_HOST], hn);
	fmt_addr(f, 1, buf, sizeof(buf));
	cmap_add(&cols[COL_DST], buf);
	/* the destination by its name where it has one: a site has many addresses */
	if (!miss || miss == 1u << COL_DST)
		(cmap_add)(&cols[COL_SITE], hn && !remote_is_src(f) ? hn : buf);
	const char *cc = f->dst_country ? geoip_code(f->dst_country) : "unknown";
	cmap_add(&cols[COL_COUNTRY], cc ? cc : "unknown");
	cmap_add(&cols[COL_PROTO], proto_name(f->proto));
	char pbuf[8]; snprintf(pbuf, sizeof(pbuf), "%u", (unsigned)f->dport);
	cmap_add(&cols[COL_PORT], pbuf);
	cmap_add(&cols[COL_RESULT],
		 (f->result & FLOW_BLOCKED) ? "blocked" : "allowed");
	if (f->name_idx && f->name_idx <= name_count)
		cmap_add(&cols[COL_POLICY], name_table[f->name_idx]);
#undef cmap_add
	return !miss;
}

static void counts_emit(struct cmap cols[NUM_COLS], uint32_t total, uint32_t topn)
{
	static const char *col_names[NUM_COLS] = {
		"source", "destination", "country", "protocol",
		"port", "result", "policy", "direction", "hostname", "site"
	};
	blobmsg_add_u32(&b, "total", total);
	for (int c = 0; c < NUM_COLS; c++)
		cmap_emit(&cols[c], col_names[c], topn);
}

/* room for the values of a column among n flows */
static void cols_init(struct cmap cols[NUM_COLS], uint32_t n)
{
	uint32_t cap = 256;
	while (cap < n * 2 && cap < 65536) cap <<= 1;
	for (int c = 0; c < NUM_COLS; c++)
		cmap_init(&cols[c], c == COL_SRC || c == COL_DST || c == COL_PORT || c >= COL_HOST ? cap : 512);
}

static void counts_scan_ring(const struct flow_filter *ff, uint32_t topn)
{
	struct cmap cols[NUM_COLS];
	cols_init(cols, ring_count);

	uint32_t total = 0;
	for (uint32_t i = 0; i < ring_count; i++) {
		uint32_t idx = (ring_head - 1 - i) & ring_mask;
		const struct flow_entry *f = &ring[idx];
		if (!counts_add_flow(cols, f, ff)) continue;
		total++;
	}

	counts_emit(cols, total, topn);
	for (int c = 0; c < NUM_COLS; c++)
		cmap_free(&cols[c]);
}

struct live_counts_ctx {
	const struct flow_filter *ff;
	struct cmap *cols;
	uint32_t total;
};

static int live_counts_cb(const struct nlmsghdr *nlh, void *data)
{
	struct live_counts_ctx *cx = data;
	struct nfgenmsg *nfg = mnl_nlmsg_get_payload(nlh);
	const struct nlattr *attr;
	struct ct_parsed ct;

	memset(&ct, 0, sizeof(ct));
	ct.family = nfg->nfgen_family;

	mnl_attr_for_each(attr, nlh, sizeof(*nfg)) {
		switch (mnl_attr_get_type(attr)) {
		case CTA_TUPLE_ORIG:
			parse_tuple(attr, &ct);
			break;
		case CTA_STATUS:
			ct.status = ntohl(mnl_attr_get_u32(attr));
			break;
		case CTA_ID:
			ct.ct_id = ntohl(mnl_attr_get_u32(attr));
			break;
		}
	}

	struct flow_entry f;
	memset(&f, 0, sizeof(f));
	f.family = ct.family;
	f.proto = ct.proto;
	memcpy(f.src, ct.src, 16);
	memcpy(f.dst, ct.dst, 16);
	f.sport = ct.sport;
	f.dport = ct.dport;
	f.result = FLOW_ALLOWED;
	if (ct.status & (IPS_OFFLOAD | IPS_HW_OFFLOAD))
		f.result |= FLOW_OFFLOAD_BIT;

	if (should_skip(&f))
		return MNL_CB_OK;

	flow_enrich(&f);

	uint32_t start_mono = 0;
	if (ct.ct_id)
		track_get(ct.ct_id, &start_mono);
	if (start_mono)
		f.start = start_mono;

	if (!counts_add_flow(cx->cols, &f, cx->ff))
		return MNL_CB_OK;

	cx->total++;
	return MNL_CB_OK;
}

/* how many connections there are, with some room for new ones */
static uint32_t ct_count(void)
{
	FILE *fp = fopen("/proc/sys/net/netfilter/nf_conntrack_count", "r");
	unsigned n = 0;

	if (!fp || fscanf(fp, "%u", &n) != 1)
		n = 4096;
	if (fp) fclose(fp);

	return n + 64;
}

static void counts_scan_live(const struct flow_filter *ff, uint32_t topn)
{
	struct cmap cols[NUM_COLS];
	cols_init(cols, ct_count());

	struct live_counts_ctx cx = {
		.ff = ff, .cols = cols,
	};

	char sendbuf[MNL_SOCKET_BUFFER_SIZE];
	char rcvbuf[MNL_SOCKET_BUFFER_SIZE];

	struct mnl_socket *nl = mnl_socket_open(NETLINK_NETFILTER);
	if (nl && mnl_socket_bind(nl, 0, MNL_SOCKET_AUTOPID) >= 0) {
		int lfd = mnl_socket_get_fd(nl);
		struct timeval tv = { .tv_sec = 5 };
		setsockopt(lfd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

		struct nlmsghdr *nlh = mnl_nlmsg_put_header(sendbuf);
		nlh->nlmsg_type = (NFNL_SUBSYS_CTNETLINK << 8) | IPCTNL_MSG_CT_GET;
		nlh->nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
		nlh->nlmsg_seq = 1;
		struct nfgenmsg *nfh = mnl_nlmsg_put_extra_header(nlh, sizeof(*nfh));
		nfh->nfgen_family = AF_UNSPEC;
		nfh->version = NFNETLINK_V0;
		nfh->res_id = 0;

		if (mnl_socket_sendto(nl, nlh, nlh->nlmsg_len) >= 0) {
			ssize_t ret;
			unsigned int portid = mnl_socket_get_portid(nl);
			while ((ret = mnl_socket_recvfrom(nl, rcvbuf, sizeof(rcvbuf))) > 0) {
				int r = mnl_cb_run(rcvbuf, ret, 1, portid, live_counts_cb, &cx);
				if (r <= MNL_CB_STOP) break;
			}
		}
		mnl_socket_close(nl);
	} else if (nl) {
		mnl_socket_close(nl);
	}

	counts_emit(cols, cx.total, topn);
	for (int c = 0; c < NUM_COLS; c++)
		cmap_free(&cols[c]);
}

static int handle_counts(struct ubus_context *ctx, struct ubus_object *obj,
			 struct ubus_request_data *req, const char *method,
			 struct blob_attr *msg)
{
	(void)obj; (void)method;

	struct blob_attr *tb[__Q_MAX];
	blobmsg_parse(query_policy, __Q_MAX, tb,
		      blob_data(msg), blob_len(msg));

	int64_t woff = wall_offset();
	struct flow_filter ff;
	parse_filters(tb, woff, &ff);

	uint32_t topn = TOPN_DEFAULT;
	if (tb[Q_LIMIT]) {
		topn = blobmsg_get_u32(tb[Q_LIMIT]);
		if (topn > TOPN_MAX) topn = TOPN_MAX;
		if (topn == 0) topn = TOPN_DEFAULT;
	}

	bool live = tb[Q_LIVE] && blobmsg_get_bool(tb[Q_LIVE]);

	blob_buf_init(&b, 0);
	if (!live) {
		counts_scan_ring(&ff, topn);
	} else {
		counts_scan_live(&ff, topn);
	}
	ubus_send_reply(ctx, req, b.head);
	return 0;
}

/* live: netlink conntrack dump with DNS + GeoIP enrichment */

#define LIVE_CAP 500

struct live_ctx {
	const struct flow_filter *ff;
	int64_t woff;
	uint32_t offset;
	uint32_t limit;
	uint32_t total;
	uint32_t skipped;
	uint32_t emitted;
};

static int live_dump_cb(const struct nlmsghdr *nlh, void *data)
{
	struct live_ctx *lx = data;
	struct nfgenmsg *nfg = mnl_nlmsg_get_payload(nlh);
	const struct nlattr *attr;
	struct ct_parsed ct;

	memset(&ct, 0, sizeof(ct));
	ct.family = nfg->nfgen_family;

	mnl_attr_for_each(attr, nlh, sizeof(*nfg)) {
		switch (mnl_attr_get_type(attr)) {
		case CTA_TUPLE_ORIG:
			parse_tuple(attr, &ct);
			break;
		case CTA_STATUS:
			ct.status = ntohl(mnl_attr_get_u32(attr));
			break;
		case CTA_TIMEOUT:
			ct.timeout = ntohl(mnl_attr_get_u32(attr));
			break;
		case CTA_ID:
			ct.ct_id = ntohl(mnl_attr_get_u32(attr));
			break;
		}
	}

	struct flow_entry f;
	memset(&f, 0, sizeof(f));
	f.family = ct.family;
	f.proto = ct.proto;
	memcpy(f.src, ct.src, 16);
	memcpy(f.dst, ct.dst, 16);
	f.sport = ct.sport;
	f.dport = ct.dport;
	f.result = FLOW_ALLOWED;
	if (ct.status & (IPS_OFFLOAD | IPS_HW_OFFLOAD))
		f.result |= FLOW_OFFLOAD_BIT;

	if (should_skip(&f))
		return MNL_CB_OK;

	flow_enrich(&f);

	uint32_t start_mono = 0;
	if (ct.ct_id)
		track_get(ct.ct_id, &start_mono);

	if (start_mono)
		f.start = start_mono;

	if (!flow_matches(&f, lx->ff))
		return MNL_CB_OK;

	lx->total++;

	if (lx->skipped < lx->offset) {
		lx->skipped++;
		return MNL_CB_OK;
	}
	if (lx->emitted >= lx->limit)
		return MNL_CB_OK;

	void *tbl = flow_to_blob(&f, lx->woff, true, flow_direction(&f, lx->ff->locals, lx->ff->n_locals));
	if (ct.timeout)
		blobmsg_add_u32(&b, "timeout", ct.timeout);
	blobmsg_close_table(&b, tbl);
	lx->emitted++;
	return MNL_CB_OK;
}

static int handle_live(struct ubus_context *ctx, struct ubus_object *obj,
		       struct ubus_request_data *req, const char *method,
		       struct blob_attr *msg)
{
	(void)obj; (void)method;

	struct blob_attr *tb[__Q_MAX];
	blobmsg_parse(query_policy, __Q_MAX, tb,
		      blob_data(msg), blob_len(msg));

	int64_t woff = wall_offset();
	struct flow_filter ff;
	parse_filters(tb, woff, &ff);

	uint32_t offset = tb[Q_OFFSET] ? blobmsg_get_u32(tb[Q_OFFSET]) : 0;
	uint32_t limit = tb[Q_LIMIT] ? blobmsg_get_u32(tb[Q_LIMIT]) : LIVE_CAP;
	if (limit > LIVE_CAP) limit = LIVE_CAP;

	struct live_ctx lx = {
		.ff = &ff, .woff = woff,
		.offset = offset, .limit = limit,
	};

	char sendbuf[MNL_SOCKET_BUFFER_SIZE];
	char rcvbuf[MNL_SOCKET_BUFFER_SIZE];

	struct mnl_socket *nl = mnl_socket_open(NETLINK_NETFILTER);
	if (!nl) {
		blob_buf_init(&b, 0);
		void *ea = blobmsg_open_array(&b, "flows");
		blobmsg_close_array(&b, ea);
		blobmsg_add_u32(&b, "total", 0);
		ubus_send_reply(ctx, req, b.head);
		return 0;
	}
	if (mnl_socket_bind(nl, 0, MNL_SOCKET_AUTOPID) < 0) {
		mnl_socket_close(nl);
		blob_buf_init(&b, 0);
		void *ea = blobmsg_open_array(&b, "flows");
		blobmsg_close_array(&b, ea);
		blobmsg_add_u32(&b, "total", 0);
		ubus_send_reply(ctx, req, b.head);
		return 0;
	}

	{
		int lfd = mnl_socket_get_fd(nl);
		struct timeval tv = { .tv_sec = 5 };
		setsockopt(lfd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
	}

	struct nlmsghdr *nlh = mnl_nlmsg_put_header(sendbuf);
	nlh->nlmsg_type = (NFNL_SUBSYS_CTNETLINK << 8) | IPCTNL_MSG_CT_GET;
	nlh->nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
	nlh->nlmsg_seq = 1;
	struct nfgenmsg *nfh = mnl_nlmsg_put_extra_header(nlh, sizeof(*nfh));
	nfh->nfgen_family = AF_UNSPEC;
	nfh->version = NFNETLINK_V0;
	nfh->res_id = 0;

	if (mnl_socket_sendto(nl, nlh, nlh->nlmsg_len) < 0) {
		mnl_socket_close(nl);
		blob_buf_init(&b, 0);
		void *ea = blobmsg_open_array(&b, "flows");
		blobmsg_close_array(&b, ea);
		blobmsg_add_u32(&b, "total", 0);
		ubus_send_reply(ctx, req, b.head);
		return 0;
	}

	blob_buf_init(&b, 0);
	void *arr = blobmsg_open_array(&b, "flows");

	ssize_t ret;
	unsigned int portid = mnl_socket_get_portid(nl);
	while ((ret = mnl_socket_recvfrom(nl, rcvbuf, sizeof(rcvbuf))) > 0) {
		int r = mnl_cb_run(rcvbuf, ret, 1, portid, live_dump_cb, &lx);
		if (r <= MNL_CB_STOP) break;
	}

	mnl_socket_close(nl);
	blobmsg_close_array(&b, arr);
	blobmsg_add_u32(&b, "total", lx.total);
	blobmsg_add_u8(&b, "has_more", lx.total > lx.offset + lx.emitted);
	ubus_send_reply(ctx, req, b.head);
	return 0;
}

static const struct ubus_method flows_methods[] = {
	UBUS_METHOD("query", handle_query, query_policy),
	UBUS_METHOD_NOARG("status", handle_status),
	UBUS_METHOD("set_mode", handle_set_mode, sm_policy),
	UBUS_METHOD("counts", handle_counts, query_policy),
	UBUS_METHOD("live", handle_live, query_policy),
};

static struct ubus_object_type flows_type =
	UBUS_OBJECT_TYPE("cortex-flowd", flows_methods);

static struct ubus_object flows_obj = {
	.name = "cortex-flowd",
	.type = &flows_type,
	.methods = flows_methods,
	.n_methods = ARRAY_SIZE(flows_methods),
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
