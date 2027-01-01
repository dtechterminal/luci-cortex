/*
 * Fuzz harness for cortex-flowd DNS parser.
 * Build: gcc -fsanitize=address,undefined -g -Wall -Wextra \
 *        -Wno-unused-parameter -Wno-unused-function \
 *        -I./tests/stubs -DTEST_HOST -o fuzz_dns tests/fuzz_dns.c -lmnl
 * Run:   timeout 60 ./fuzz_dns
 */

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define main cortex_flowd_main
#include "../src/cortex-flowd.c"
#undef main

static uint64_t xorshift_state;

static uint64_t xorshift64(void)
{
	uint64_t x = xorshift_state;
	x ^= x << 13;
	x ^= x >> 7;
	x ^= x << 17;
	xorshift_state = x;
	return x;
}

static void fill_random(uint8_t *buf, size_t len)
{
	for (size_t i = 0; i < len; i++)
		buf[i] = (uint8_t)(xorshift64() & 0xFF);
}

int main(void)
{
	ring_cap = 4096;
	ring_mask = ring_cap - 1;
	ring = calloc(ring_cap, sizeof(*ring));
	dns_init(256, 1024);

	xorshift_state = (uint64_t)time(NULL) ^ 0xdeadbeef;

	uint8_t buf[2048];
	char name[256];
	unsigned long iters = 0;
	time_t start = time(NULL);

	while (time(NULL) - start < 60) {
		size_t len = xorshift64() % sizeof(buf);
		fill_random(buf, len);

		/* fuzz dns_parse_response directly */
		dns_parse_response(buf, len);

		/* fuzz dns_handle_packet (Ethernet frame) */
		dns_handle_packet(buf, len);

		/* fuzz dns_read_name at random offsets */
		size_t off = xorshift64() % (len + 1);
		dns_read_name(buf, len, off, name, sizeof(name));

		/* structured: valid DNS header + random body */
		if (len >= 12) {
			buf[2] = 0x81; buf[3] = 0x80; /* QR=1, RD=1, RA=1 */
			buf[4] = 0; buf[5] = 1; /* QDCOUNT=1 */
			buf[6] = 0; buf[7] = (uint8_t)(xorshift64() % 16);
			dns_parse_response(buf, len);
		}

		/* structured: valid Ethernet+IPv4+UDP header + random DNS */
		if (len >= 60) {
			memset(buf, 0, 42);
			buf[12] = 0x08; buf[13] = 0x00; /* IPv4 */
			buf[14] = 0x45; /* IHL=5 */
			buf[23] = 17; /* UDP */
			buf[34] = 0x00; buf[35] = 53; /* sport=53 */
			dns_handle_packet(buf, len);
		}

		/* structured: VLAN + IPv4 */
		if (len >= 64) {
			memset(buf, 0, 46);
			buf[12] = 0x81; buf[13] = 0x00; /* VLAN */
			buf[16] = 0x08; buf[17] = 0x00; /* IPv4 */
			buf[18] = 0x45;
			buf[27] = 17;
			buf[38] = 0x00; buf[39] = 53;
			dns_handle_packet(buf, len);
		}

		/* structured: PPPoE + IPv4 */
		if (len >= 68) {
			memset(buf, 0, 50);
			buf[12] = 0x88; buf[13] = 0x64; /* PPPoE */
			buf[14] = 0x11; /* ver=1,type=1 */
			buf[20] = 0x00; buf[21] = 0x21; /* PPP IPv4 */
			buf[22] = 0x45;
			buf[31] = 17;
			buf[42] = 0x00; buf[43] = 53;
			dns_handle_packet(buf, len);
		}

		iters++;

		/* reset caches periodically to avoid filling up */
		if ((iters & 0xFFF) == 0) {
			memset(dns_cache, 0, dns_cache_cap * sizeof(*dns_cache));
			memset(dns_hosts, 0, dns_host_cap * DNS_HOST_LEN);
			memset(dns_host_gen, 0, dns_host_cap * sizeof(*dns_host_gen));
			memset(dns_host_age, 0, dns_host_cap * sizeof(*dns_host_age));
			dns_host_next = 1;
			dns_host_evict = 1;
			dns_age_counter = 0;
			ring_count = 0;
			ring_head = 0;
		}
	}

	printf("fuzz_dns: %lu iterations in 60 seconds, no crashes\n", iters);
	free(ring);
	return 0;
}
