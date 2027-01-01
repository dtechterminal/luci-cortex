/* Made-up TLS ClientHellos in Ethernet frames, for the tests. */
#ifndef TLS_HELLO_H
#define TLS_HELLO_H

static size_t th_16(uint8_t *b, size_t at, size_t v)
{
	b[at] = (uint8_t)(v >> 8);
	b[at + 1] = (uint8_t)v;
	return at + 2;
}

/* before, after: bytes of other extensions around the name; name NULL: none */
static size_t build_hello(uint8_t *b, const char *name, size_t before, size_t after)
{
	size_t n = name ? strlen(name) : 0, p = 9;

	memset(b, 0, 43);
	p = th_16(b, p, 0x0303) + 32;
	b[p++] = 32; memset(b + p, 7, 32); p += 32;
	p = th_16(b, p, 4); p = th_16(b, p, 0x1301); p = th_16(b, p, 0x1302);
	b[p++] = 1; b[p++] = 0;
	size_t ext = p; p += 2;
	if (before) { p = th_16(b, p, 0x0a0a); p = th_16(b, p, before); memset(b + p, 0x5a, before); p += before; }
	if (name) {
		p = th_16(b, p, 0); p = th_16(b, p, n + 5); p = th_16(b, p, n + 3);
		b[p++] = 0;
		p = th_16(b, p, n); memcpy(b + p, name, n); p += n;
	}
	if (after) { p = th_16(b, p, 51); p = th_16(b, p, after); memset(b + p, 0xa5, after); p += after; }
	th_16(b, ext, p - ext - 2);
	b[0] = 22; b[1] = 3; b[2] = 1; th_16(b, 3, p - 5);
	b[5] = 1; b[6] = 0; th_16(b, 7, p - 9);
	return p;
}

/* Ethernet + IPv4 or IPv6 + TCP (with opt bytes of options) + data */
static size_t wrap_tcp(uint8_t *f, const char *src, const char *dst, uint16_t sport, uint16_t dport,
		       size_t opt, const uint8_t *data, size_t n)
{
	bool six = strchr(src, ':');
	size_t p = 14, total = 20 + opt + n;

	memset(f, 0, 14 + 40 + 20 + opt);
	memset(f, 0xff, 6);
	th_16(f, 12, six ? 0x86dd : 0x0800);
	if (six) {
		f[p] = 0x60; th_16(f, p + 4, total); f[p + 6] = 6; f[p + 7] = 64;
		inet_pton(AF_INET6, src, f + p + 8); inet_pton(AF_INET6, dst, f + p + 24);
		p += 40;
	} else {
		f[p] = 0x45; th_16(f, p + 2, total + 20); f[p + 8] = 64; f[p + 9] = 6;
		inet_pton(AF_INET, src, f + p + 12); inet_pton(AF_INET, dst, f + p + 16);
		p += 20;
	}
	th_16(f, p, sport); th_16(f, p + 2, dport);
	f[p + 12] = (uint8_t)((20 + opt) / 4 << 4); f[p + 13] = 0x18;
	p += 20 + opt;
	memcpy(f + p, data, n);
	return p + n;
}

#endif
