/*
 * Measures what the two kernel filters (DNS answers, TLS ClientHellos) let
 * through; see main().
 */

#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <poll.h>
#include <sys/wait.h>
#include <net/if.h>

#define main cortex_flowd_main
#include "../src/cortex-flowd.c"
#undef main

static void drain_dns(int timeout_ms)
{
	if (dns_sock < 0) return;
	struct pollfd pfd = { .fd = dns_sock, .events = POLLIN };

	while (poll(&pfd, 1, timeout_ms) > 0) {
		uint8_t buf[2048];
		ssize_t n = recv(dns_sock, buf, sizeof(buf), MSG_DONTWAIT);
		if (n > 0) {
			dns_packets++;
			dns_handle_packet(buf, (size_t)n);
		} else {
			break;
		}
		timeout_ms = 50;
	}
}

static size_t build_dns_rsp(uint8_t *buf, size_t cap,
			    const char *qname,
			    uint16_t rtype, const void *rdata, uint16_t rdlen)
{
	size_t pos = 0;

	if (pos + 12 > cap) return 0;
	buf[pos++] = 0x00; buf[pos++] = 0x01;
	buf[pos++] = 0x81; buf[pos++] = 0x80;
	buf[pos++] = 0x00; buf[pos++] = 0x01;
	buf[pos++] = 0x00; buf[pos++] = 0x01;
	buf[pos++] = 0x00; buf[pos++] = 0x00;
	buf[pos++] = 0x00; buf[pos++] = 0x00;

	const char *p = qname;
	while (*p) {
		const char *dot = strchr(p, '.');
		size_t llen = dot ? (size_t)(dot - p) : strlen(p);
		if (pos + 1 + llen > cap) return 0;
		buf[pos++] = (uint8_t)llen;
		memcpy(buf + pos, p, llen);
		pos += llen;
		p += llen;
		if (dot) p++;
	}
	buf[pos++] = 0;
	if (pos + 4 > cap) return 0;
	buf[pos++] = (uint8_t)(rtype >> 8);
	buf[pos++] = (uint8_t)(rtype);
	buf[pos++] = 0x00; buf[pos++] = 0x01;

	if (pos + 12 + rdlen > cap) return 0;
	buf[pos++] = 0xC0; buf[pos++] = 0x0C;
	buf[pos++] = (uint8_t)(rtype >> 8);
	buf[pos++] = (uint8_t)(rtype);
	buf[pos++] = 0x00; buf[pos++] = 0x01;
	buf[pos++] = 0x00; buf[pos++] = 0x00;
	buf[pos++] = 0x01; buf[pos++] = 0x2C;
	buf[pos++] = (uint8_t)(rdlen >> 8);
	buf[pos++] = (uint8_t)(rdlen);
	memcpy(buf + pos, rdata, rdlen);
	pos += rdlen;

	return pos;
}

static int send_raw(const char *ifname, const uint8_t *frame, size_t len)
{
	int fd = socket(AF_PACKET, SOCK_RAW, htons(ETH_P_ALL));
	if (fd < 0) return -1;

	unsigned int ifindex = if_nametoindex(ifname);
	if (!ifindex) { close(fd); return -1; }

	struct sockaddr_ll sa = {
		.sll_family = AF_PACKET,
		.sll_ifindex = (int)ifindex,
		.sll_halen = 6
	};

	ssize_t r = sendto(fd, frame, len, 0, (struct sockaddr *)&sa, sizeof(sa));
	close(fd);
	return (r > 0) ? 0 : -1;
}

static size_t wrap_ipv4_udp(uint8_t *frame, size_t cap,
			    const uint8_t *dns, size_t dns_len)
{
	size_t pos = 0;

	if (pos + 14 > cap) return 0;
	memset(frame, 0xff, 6);
	memset(frame + 6, 0, 6);
	frame[12] = 0x08; frame[13] = 0x00;
	pos = 14;

	if (pos + 20 > cap) return 0;
	memset(frame + pos, 0, 20);
	frame[pos] = 0x45;
	uint16_t ip_total = (uint16_t)(20 + 8 + dns_len);
	frame[pos + 2] = (uint8_t)(ip_total >> 8);
	frame[pos + 3] = (uint8_t)(ip_total);
	frame[pos + 8] = 64;
	frame[pos + 9] = 17;
	frame[pos + 12] = 192; frame[pos + 13] = 0; frame[pos + 14] = 2; frame[pos + 15] = 53;
	frame[pos + 16] = 192; frame[pos + 17] = 0; frame[pos + 18] = 2; frame[pos + 19] = 1;
	pos += 20;

	if (pos + 8 > cap) return 0;
	frame[pos] = 0x00; frame[pos + 1] = 53;
	frame[pos + 2] = 0x10; frame[pos + 3] = 0x00;
	uint16_t udp_len = (uint16_t)(8 + dns_len);
	frame[pos + 4] = (uint8_t)(udp_len >> 8);
	frame[pos + 5] = (uint8_t)(udp_len);
	pos += 8;

	if (pos + dns_len > cap) return 0;
	memcpy(frame + pos, dns, dns_len);
	pos += dns_len;
	return pos;
}

static size_t wrap_vlan(uint8_t *frame, size_t cap,
			const uint8_t *inner, size_t inner_len, uint16_t vid)
{
	if (inner_len < 14 || inner_len + 4 > cap) return 0;

	memcpy(frame, inner, 12);
	frame[12] = 0x81; frame[13] = 0x00;
	frame[14] = (uint8_t)(vid >> 8);
	frame[15] = (uint8_t)(vid);
	memcpy(frame + 16, inner + 12, inner_len - 12);
	return inner_len + 4;
}

static size_t wrap_pppoe(uint8_t *frame, size_t cap,
			 const uint8_t *inner, size_t inner_len)
{
	if (inner_len < 14) return 0;
	size_t ip_len = inner_len - 14;
	size_t needed = 14 + 8 + ip_len;
	if (needed > cap) return 0;

	size_t pos = 0;
	memset(frame, 0xff, 6);
	memset(frame + 6, 0, 6);
	frame[12] = 0x88; frame[13] = 0x64;
	pos = 14;

	frame[pos] = 0x11;
	frame[pos + 1] = 0x00;
	frame[pos + 2] = 0x00; frame[pos + 3] = 0x01;
	uint16_t pppoe_payload = (uint16_t)(2 + ip_len);
	frame[pos + 4] = (uint8_t)(pppoe_payload >> 8);
	frame[pos + 5] = (uint8_t)(pppoe_payload);
	if (inner[12] == 0x08 && inner[13] == 0x00) {
		frame[pos + 6] = 0x00; frame[pos + 7] = 0x21;
	} else {
		frame[pos + 6] = 0x00; frame[pos + 7] = 0x57;
	}
	pos += 8;

	memcpy(frame + pos, inner + 14, ip_len);
	pos += ip_len;
	return pos;
}


/*
 * How many packets reach the process (not part of run.sh): of 10000 others
 * and 10 of its own, per kind of frame, for both filters. Inside "unshare -Urn",
 * with veth0 and veth1 up.
 */
#include "tls_hello.h"

int main(void)
{
	static const char *const kind[] = { "plain", "vlan", "pppoe", "pppoe in vlan" };
	static const char *const what[] = { "UDP", "TCP 443, no hello", "DNS answers", "TLS hellos" };
	static const int many[] = { 10000, 10000, 10, 10 };
	uint8_t data[512], f[1500], a[1500], b2[1500];

	ring_cap = 4096; ring_mask = 4095; ring = calloc(4096, sizeof(*ring));
	dns_init(2048, 4096); sni_init(1024);
	if (dns_open() < 0 || sni_open() < 0) return 77;
	int s = socket(AF_PACKET, SOCK_RAW, 0);
	struct sockaddr_ll sa = { .sll_family = AF_PACKET, .sll_ifindex = if_nametoindex("veth0"), .sll_halen = 6 };

	for (int k = 0; k < 4; k++)
		for (int w = 0; w < 4; w++) {
			dns_packets = sni_packets = sni_count[SNI_NAME] = 0;
			for (int i = 0; i < many[w]; i++) {
				uint8_t r[4] = { 203, 0, 113, (uint8_t)i }, *p = f;
				char n[40];
				size_t l, fl;

				snprintf(n, sizeof(n), "k%d-%d.example.net", k, i);
				if (w == 1 || w == 3) {
					l = build_hello(data, n, 20, 20);
					if (w == 1) data[0] = 23;	/* application data */
					fl = wrap_tcp(f, "192.0.2.1", "203.0.113.9", (uint16_t)(2000 + i), 443, 12, data, l);
				} else {
					l = build_dns_rsp(data, sizeof(data), n, 1, r, 4);
					fl = wrap_ipv4_udp(f, sizeof(f), data, l);
					if (w == 0) th_16(f, 34, 443);
				}
				if (k == 1) { fl = wrap_vlan(a, sizeof(a), f, fl, 4051); p = a; }
				if (k >= 2) { fl = wrap_pppoe(a, sizeof(a), f, fl); p = a; }
				if (k == 3) { fl = wrap_vlan(b2, sizeof(b2), a, fl, 4051); p = b2; }
				sendto(s, p, fl, 0, (void *)&sa, sizeof(sa));
				if (i % 50 == 0 || w > 1) { dns_read_cb(0, 0); sni_read_cb(0, 0); }
			}
			usleep(50000);
			dns_read_cb(0, 0); sni_read_cb(0, 0);
			/* each one is seen twice: veth0 out, veth1 in */
			printf("%-14s %5d %-18s -> DNS socket %llu, TLS socket %llu, TLS names %llu\n", kind[k], many[w], what[w],
				(unsigned long long)dns_packets, (unsigned long long)sni_packets, (unsigned long long)sni_count[SNI_NAME]);
		}
	return 0;
}
