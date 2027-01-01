/*
 * test_parse — standalone driver for cortex-flowd's log-prefix parser.
 * Reads mock log lines from stdin, outputs the parse result for each:
 *   rule:<name>   — accepted as a "flows " prefixed rule entry
 *   zone          — accepted as a zone verdict entry
 *   dup           — zone verdict suppressed by dedup (same 5-tuple as preceding rule)
 *   skip          — rejected
 *
 * Compile natively: cc -o test_parse test_parse.c
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <arpa/inet.h>

/* --- hex-escape decoder (from cortex-flowd) --- */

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

/* --- UTF-8 truncation (from cortex-flowd) --- */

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

/* --- name table (from cortex-flowd) --- */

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

/* --- dedup ring (from cortex-flowd) --- */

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

/* --- noise filter (from cortex-flowd) --- */

static int is_loopback(const uint8_t *addr, uint8_t family)
{
	if (family == AF_INET) return addr[0] == 127;
	static const uint8_t lo6[16] = {0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1};
	return !memcmp(addr, lo6, 16);
}

/* --- parse one log line, returns result string --- */

static const char *parse_line(const char *msg)
{
	if (!strstr(msg, "SRC=") || !strstr(msg, "DST="))
		return "skip";

	const char *in_mark = strstr(msg, "IN=");
	if (!in_mark || in_mark == msg)
		return "skip";

	size_t plen = (size_t)(in_mark - msg);
	while (plen > 0 && msg[plen - 1] == ' ')
		plen--;

	if (plen < 2 || msg[plen - 1] != ':')
		return "skip";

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
			return "skip";
	} else {
		return "skip";
	}

	uint8_t nidx = name_intern(rname, rname_len);

	/* parse IP, proto, ports */
	uint8_t src[16] = {0}, dst[16] = {0};
	uint8_t family = AF_INET, proto = 0;
	uint16_t sport = 0, dport = 0;

	const char *s = strstr(msg, "SRC=") + 4;
	char buf[64];
	int i = 0;
	while (s[i] && s[i] != ' ' && i < 63) i++;
	memcpy(buf, s, i); buf[i] = '\0';

	if (strchr(buf, ':')) {
		family = AF_INET6;
		inet_pton(AF_INET6, buf, src);
	} else {
		inet_pton(AF_INET, buf, src);
	}

	s = strstr(msg, "DST=") + 4;
	i = 0;
	while (s[i] && s[i] != ' ' && i < 63) i++;
	memcpy(buf, s, i); buf[i] = '\0';
	if (family == AF_INET6) inet_pton(AF_INET6, buf, dst);
	else inet_pton(AF_INET, buf, dst);

	const char *pr = strstr(msg, "PROTO=");
	if (pr) {
		pr += 6;
		if (!strncmp(pr, "TCP", 3))       proto = 6;
		else if (!strncmp(pr, "UDP", 3))  proto = 17;
		else if (!strncmp(pr, "ICMPv6", 6)) proto = 58;
		else if (!strncmp(pr, "ICMP", 4)) proto = 1;
		else proto = (uint8_t)atoi(pr);
	}

	const char *sp = strstr(msg, "SPT=");
	if (sp) sport = (uint16_t)atoi(sp + 4);
	const char *dp = strstr(msg, "DPT=");
	if (dp) dport = (uint16_t)atoi(dp + 4);

	if (is_loopback(src, family) || is_loopback(dst, family))
		return "skip";
	if (dport == 53 || sport == 53) return "skip";
	if (dport == 5353 || sport == 5353) return "skip";
	if (dport == 67 || dport == 68) return "skip";
	if (sport == 67 || sport == 68) return "skip";

	uint32_t ts = 1;

	if (rname) {
		uint32_t di = dedup_head++ & (DEDUP_CAP - 1);
		memcpy(dedup_ring[di].src, src, 16);
		memcpy(dedup_ring[di].dst, dst, 16);
		dedup_ring[di].sport = sport;
		dedup_ring[di].dport = dport;
		dedup_ring[di].proto = proto;
		dedup_ring[di].family = family;
		dedup_ring[di].ts = ts;
	} else {
		for (int j = 0; j < DEDUP_CAP; j++) {
			struct dedup_key *d = &dedup_ring[j];
			if (d->ts && (ts - d->ts) <= 1 &&
			    d->family == family && d->proto == proto &&
			    d->sport == sport && d->dport == dport &&
			    !memcmp(d->src, src, 16) &&
			    !memcmp(d->dst, dst, 16))
				return "dup";
		}
	}

	if (nidx)
		return name_table[nidx];
	return rname ? "rule" : "zone";
}

int main(void)
{
	char line[4096], decoded[4096];
	while (fgets(line, sizeof(line), stdin)) {
		size_t len = strlen(line);
		if (len > 0 && line[len - 1] == '\n') line[--len] = '\0';
		if (!len) continue;
		kmsg_unescape(decoded, line, len);
		printf("%s\n", parse_line(decoded));
	}
	return 0;
}
