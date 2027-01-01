/*
 * Fuzz harness for cortex-flowd TLS parser.
 * Build: gcc -fsanitize=address,undefined -g -Wall -Wextra \
 *        -Wno-unused-parameter -Wno-unused-function \
 *        -I./tests/stubs -DTEST_HOST -o fuzz_tls tests/fuzz_tls.c -lmnl
 * Run:   timeout 60 ./fuzz_tls
 */

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define main cortex_flowd_main
#include "../src/cortex-flowd.c"
#undef main
#include "tls_hello.h"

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

int main(int argc, char **argv)
{
	int seconds = argc > 1 ? atoi(argv[1]) : 60;
	unsigned long iters = 0, names = 0;
	uint8_t b[4096], f[4200];
	char out[DNS_HOST_LEN];

	ring_cap = 4096;
	ring_mask = ring_cap - 1;
	ring = calloc(ring_cap, sizeof(*ring));
	dns_init(256, 1024);
	sni_init(1024);
	xorshift_state = (uint64_t)time(NULL) ^ 0xdeadbeef;

	for (time_t start = time(NULL); time(NULL) - start < seconds; )
		for (int round = 0; round < 1000; round++, iters++) {
			uint64_t r = xorshift64();
			char name[80];
			size_t n = r % 80, len;

			/* a good hello, or noise behind a good start */
			fill_random((uint8_t *)name, sizeof(name));
			for (size_t i = 0; i < sizeof(name); i++)
				if (r & 1 << 20) name[i] = "abcz019-."[(uint8_t)name[i] % 9];
				else if (!name[i]) name[i] = 1;
			name[n < 79 ? n : 79] = 0;
			len = build_hello(b, name, (r >> 8) % 1500, (r >> 24) % 1500);
			if (r & 1 << 21) fill_random(b + 9, len - 9);
			for (int k = (r >> 40) % 6; k > 0; k--)
				b[xorshift64() % (k & 1 ? len : 120 < len ? 120 : len)] = (uint8_t)xorshift64();
			if (r & 1 << 22) len = xorshift64() % (len + 1);

			/* an exact piece of memory, so that a byte too far is seen */
			uint8_t *p = malloc(len ? len : 1);
			memcpy(p, b, len);
			if (tls_client_hello_name(p, len, out) == SNI_NAME) {
				char again[DNS_HOST_LEN];
				if (!sni_valid_name((uint8_t *)out, strlen(out), again) || strcmp(out, again)) abort();
				names++;
			}
			free(p);

			size_t fl = wrap_tcp(f, r & 1 ? "2001:db8::1" : "192.0.2.1", r & 1 ? "2001:db8::2" : "192.0.2.2",
				(uint16_t)(r >> 32), 443, (r >> 50) % 11 * 4, b, len);
			for (int k = (r >> 44) % 4; k > 0; k--)
				f[12 + xorshift64() % 62] = (uint8_t)xorshift64();
			if (r & 1 << 23) fl = xorshift64() % (fl + 1);
			p = malloc(fl ? fl : 1);
			memcpy(p, f, fl);
			tls_handle_packet(p, fl);
			tls_handle_raw_ip(p, fl);
			if (fl > 14) tls_handle_raw_ip(p + 14, fl - 14);
			free(p);
		}

	printf("fuzz_tls: %lu rounds, %lu valid names, no fault\n", iters, names);
	return names == 0;
}
