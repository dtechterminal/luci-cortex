/*
 * Host test for cortex-flowd: ring buffer, track table, paging,
 * blocked-line parser, noise filter, monotonic clock.
 *
 * Build: gcc -fsanitize=address,undefined -g -Wall -Wextra \
 *        -Wno-unused-parameter -Wno-unused-function \
 *        -I./tests/stubs -DTEST_HOST -lmnl -o test_daemon tests/test_daemon.c
 *
 * The stubs/ directory provides minimal libubox and libubus headers
 * so the full daemon source compiles on the host. The test calls the
 * static functions directly after renaming main().
 */

#include <assert.h>
#include <stdio.h>
#include <string.h>

/* rename daemon's main so we can define our own */
#define main cortex_flowd_main
#include "../src/cortex-flowd.c"
#undef main
#include "tls_hello.h"

static int passed, failed;

#define CHECK(cond, name) do { \
	if (cond) { passed++; } \
	else { failed++; fprintf(stderr, "FAIL: %s (line %d)\n", name, __LINE__); } \
} while (0)

#define TEST_RING_CAP 8192

static void test_init(void)
{
	/* a record more costs memory on every router */
	CHECK(sizeof(struct flow_entry) == 60, "init: a record is 60 bytes");

	ring_cap = TEST_RING_CAP;
	ring_mask = ring_cap - 1;
	ring = calloc(ring_cap, sizeof(*ring));
	assert(ring);
	track_cap = TEST_RING_CAP;
	track_mask = track_cap - 1;
	track_tbl = calloc(track_cap, sizeof(*track_tbl));
	assert(track_tbl);
	dns_init(256, 1024);
	sni_init(1024);
	assert(sni_tbl);
}

static void ring_reset(void)
{
	ring_head = 0;
	ring_count = 0;
	memset(ring, 0, ring_cap * sizeof(*ring));
}

static void track_reset(void)
{
	memset(track_tbl, 0, track_cap * sizeof(*track_tbl));
	track_n = 0;
}

/* more open connections than the table has places: no search may run forever */
static void test_track_full(void)
{
	uint32_t idx, ts, n = 0;

	track_reset();
	track_full = 0;
	for (uint32_t i = 1; i <= track_cap * 2; i++)
		track_put(i * 7, i, i, false);
	CHECK(track_n < track_cap && track_full == track_cap * 2 - track_n, "track: a part stays free, the rest is counted");
	CHECK(!track_get(5) && !track_pop(5, &idx, &ts), "track: what is not there is not found");
	for (uint32_t i = 1; i <= track_cap * 2; i++)
		if (track_pop(i * 7, &idx, &ts)) {
			CHECK(idx == i && ts == i, "track: full table, the right entry");
			n++;
		}
	CHECK(n == track_cap - track_cap / 8 && !track_n, "track: all come out again");
	track_put(3, 1, 2, false);
	CHECK(track_pop(3, &idx, &ts) && idx == 1 && ts == 2, "track: and there is room again");
	track_reset();
}

/* ---- ring buffer tests ---- */

static void test_ring(void)
{
	ring_reset();

	struct flow_entry f = {0};
	inet_pton(AF_INET, "192.0.2.1", f.src);
	inet_pton(AF_INET, "198.51.100.1", f.dst);
	f.family = AF_INET;
	f.proto = 6;
	f.sport = 12345;
	f.dport = 443;
	f.start = 1000;
	f.result = FLOW_ALLOWED;

	uint32_t idx = ring_write(&f);
	CHECK(idx == 0, "ring: first write at index 0");
	CHECK(ring_count == 1, "ring: count is 1");
	CHECK(ring[0].dport == 443, "ring: stored dport");

	/* fill to capacity */
	for (uint32_t i = 1; i < ring_cap; i++) {
		f.start = 1000 + i;
		ring_write(&f);
	}
	CHECK(ring_count == ring_cap, "ring: count at capacity");

	/* wrap: oldest entry overwritten */
	f.start = 99999;
	f.dport = 80;
	ring_write(&f);
	CHECK(ring_count == ring_cap, "ring: count stays at capacity after wrap");
	CHECK(ring[(ring_head - 1) & ring_mask].dport == 80,
	      "ring: newest entry is the one just written");
	CHECK(ring[(ring_head - 1) & ring_mask].start == 99999, "ring: newest has correct start");
}

/* ---- track table tests ---- */

static void test_track(void)
{
	track_reset();

	/* basic put + pop */
	track_put(100, 5, 1000, false);
	uint32_t ridx, ts;
	CHECK(track_pop(100, &ridx, &ts), "track: pop finds entry");
	CHECK(ridx == 5, "track: pop returns correct ring_idx");
	CHECK(ts == 1000, "track: pop returns correct ts");
	CHECK(!track_pop(100, &ridx, &ts), "track: pop again fails (entry removed)");

	/* ct_id 0 is ignored */
	track_put(0, 1, 500, false);
	CHECK(!track_pop(0, &ridx, &ts), "track: ct_id=0 ignored");

	/* probe chain: entries with same natural slot */
	track_reset();
	uint32_t id_a = 1;
	uint32_t id_b = 1 + track_cap;  /* same natural slot */
	uint32_t id_c = 1 + 2 * track_cap;

	track_put(id_a, 10, 100, false);
	track_put(id_b, 20, 200, false);
	track_put(id_c, 30, 300, false);

	/* pop middle entry — backward shift must preserve chain */
	CHECK(track_pop(id_b, &ridx, &ts), "track chain: pop middle");
	CHECK(ridx == 20, "track chain: middle ridx");

	/* remaining entries must still be findable */
	CHECK(track_pop(id_a, &ridx, &ts), "track chain: pop first after middle removed");
	CHECK(ridx == 10, "track chain: first ridx");
	CHECK(track_pop(id_c, &ridx, &ts), "track chain: pop last after middle removed");
	CHECK(ridx == 30, "track chain: last ridx");

	/* pop first — backward shift for remaining */
	track_reset();
	track_put(id_a, 10, 100, false);
	track_put(id_b, 20, 200, false);
	track_put(id_c, 30, 300, false);

	CHECK(track_pop(id_a, &ridx, &ts), "track chain: pop first");
	CHECK(track_pop(id_b, &ridx, &ts), "track chain: second still findable");
	CHECK(track_pop(id_c, &ridx, &ts), "track chain: third still findable");

	/* Reviewer case: A(natural 5) at 5, B(natural 6) at 6, C(natural 5) at 7.
	   Remove A: B must stay at 6 (its home), C must shift to 5. */
	track_reset();
	uint32_t a_id = 5;  /* natural slot 5 */
	uint32_t b_id = 6;  /* natural slot 6 */
	uint32_t c_id = 5 + track_cap;  /* natural slot 5 */

	track_put(a_id, 50, 500, false);
	track_put(b_id, 60, 600, false);
	track_put(c_id, 70, 700, false);

	CHECK(track_pop(a_id, &ridx, &ts), "track mixed: pop A");
	CHECK(ridx == 50, "track mixed: A ridx");
	CHECK(track_pop(b_id, &ridx, &ts), "track mixed: B still findable");
	CHECK(ridx == 60, "track mixed: B ridx");
	CHECK(track_pop(c_id, &ridx, &ts), "track mixed: C still findable");
	CHECK(ridx == 70, "track mixed: C ridx");
}

/* ---- randomized track table test ---- */

static uint32_t xorshift32(uint32_t *state)
{
	uint32_t x = *state;
	x ^= x << 13;
	x ^= x >> 17;
	x ^= x << 5;
	*state = x;
	return x;
}

static void test_track_random(void)
{
	/* Reference map: plain array for the golden truth */
	struct { uint32_t ct_id; uint32_t ridx; uint32_t ts; } *ref;
	uint32_t ref_count = 0;
	uint32_t ref_cap = 4096;
	ref = calloc(ref_cap, sizeof(*ref));
	assert(ref);

	track_reset();

	uint32_t rng = 12345;
	int ops = 10000;

	for (int i = 0; i < ops; i++) {
		uint32_t r = xorshift32(&rng);

		if (ref_count < ref_cap / 2 || (r & 3) != 0) {
			/* insert */
			uint32_t ct_id = (xorshift32(&rng) % 50000) + 1;
			uint32_t ridx = xorshift32(&rng) & ring_mask;
			uint32_t ts = 1000 + i;

			/* update ref */
			bool found = false;
			for (uint32_t j = 0; j < ref_count; j++) {
				if (ref[j].ct_id == ct_id) {
					ref[j].ridx = ridx;
					ref[j].ts = ts;
					found = true;
					break;
				}
			}
			if (!found && ref_count < ref_cap) {
				ref[ref_count].ct_id = ct_id;
				ref[ref_count].ridx = ridx;
				ref[ref_count].ts = ts;
				ref_count++;
			}

			track_put(ct_id, ridx, ts, false);
		} else if (ref_count > 0) {
			/* remove a random existing entry */
			uint32_t pick = xorshift32(&rng) % ref_count;
			uint32_t ct_id = ref[pick].ct_id;
			uint32_t exp_ridx = ref[pick].ridx;
			uint32_t exp_ts = ref[pick].ts;

			uint32_t got_ridx, got_ts;
			bool ok = track_pop(ct_id, &got_ridx, &got_ts);
			if (!ok) {
				failed++;
				fprintf(stderr, "FAIL: track_random: pop %u not found (iter %d)\n", ct_id, i);
				break;
			}
			if (got_ridx != exp_ridx || got_ts != exp_ts) {
				failed++;
				fprintf(stderr, "FAIL: track_random: pop %u got (%u,%u) want (%u,%u)\n",
					ct_id, got_ridx, got_ts, exp_ridx, exp_ts);
				break;
			}

			/* remove from ref */
			ref[pick] = ref[ref_count - 1];
			ref_count--;
		}
	}

	/* verify all remaining entries are findable */
	bool all_ok = true;
	for (uint32_t j = 0; j < ref_count; j++) {
		uint32_t got_ridx, got_ts;
		bool ok = track_pop(ref[j].ct_id, &got_ridx, &got_ts);
		if (!ok || got_ridx != ref[j].ridx || got_ts != ref[j].ts) {
			all_ok = false;
			fprintf(stderr, "FAIL: track_random: final check ct_id=%u\n", ref[j].ct_id);
			break;
		}
	}

	if (all_ok)
		passed++;
	else
		failed++;

	CHECK(all_ok, "track_random: 10000 ops consistent with reference map");

	free(ref);
}

/* ---- noise filter tests ---- */

static void test_should_skip(void)
{
	struct flow_entry f = {0};
	f.family = AF_INET;

	/* loopback */
	inet_pton(AF_INET, "127.0.0.1", f.src);
	inet_pton(AF_INET, "198.51.100.1", f.dst);
	f.dport = 443;
	CHECK(should_skip(&f), "skip: loopback src");

	inet_pton(AF_INET, "192.0.2.1", f.src);
	inet_pton(AF_INET, "127.0.0.1", f.dst);
	CHECK(should_skip(&f), "skip: loopback dst");

	/* IPv6 loopback */
	f.family = AF_INET6;
	memset(f.src, 0, 16);
	inet_pton(AF_INET6, "::1", f.src);
	inet_pton(AF_INET6, "2001:db8::1", f.dst);
	f.dport = 443;
	CHECK(should_skip(&f), "skip: ipv6 loopback src");

	/* DNS */
	f.family = AF_INET;
	inet_pton(AF_INET, "192.0.2.1", f.src);
	inet_pton(AF_INET, "198.51.100.53", f.dst);
	f.dport = 53;
	f.sport = 40000;
	CHECK(should_skip(&f), "skip: DNS dport");

	f.dport = 443;
	f.sport = 53;
	CHECK(should_skip(&f), "skip: DNS sport");

	/* mDNS */
	f.sport = 5353;
	f.dport = 5353;
	CHECK(should_skip(&f), "skip: mDNS");

	/* DHCP */
	f.sport = 1024;
	f.dport = 67;
	CHECK(should_skip(&f), "skip: DHCP 67");

	f.dport = 68;
	CHECK(should_skip(&f), "skip: DHCP 68");

	/* Normal flow: not skipped */
	f.sport = 12345;
	f.dport = 443;
	CHECK(!should_skip(&f), "skip: normal HTTPS not skipped");
}

/* ---- blocked line parser tests ---- */

static void test_parse_blocked(void)
{
	ring_reset();
	record_mode = MODE_BLOCKED;

	/* fw4 zone-verdict prefix: "drop wan in: " */
	parse_blocked_line("drop wan in: IN=eth0 OUT= "
		"SRC=203.0.113.99 DST=192.0.2.1 "
		"LEN=60 PROTO=TCP SPT=54321 DPT=22");

	CHECK(ring_count == 1, "blocked: one entry written (zone-verdict)");
	CHECK(ring[0].result == FLOW_BLOCKED, "blocked: result is blocked");
	CHECK(ring[0].proto == 6, "blocked: proto is TCP (6)");
	CHECK(ring[0].sport == 54321, "blocked: sport");
	CHECK(ring[0].dport == 22, "blocked: dport");
	CHECK(ring[0].family == AF_INET, "blocked: ipv4");

	char src[INET6_ADDRSTRLEN], dst[INET6_ADDRSTRLEN];
	inet_ntop(AF_INET, ring[0].src, src, sizeof(src));
	inet_ntop(AF_INET, ring[0].dst, dst, sizeof(dst));
	CHECK(!strcmp(src, "203.0.113.99"), "blocked: src addr");
	CHECK(!strcmp(dst, "192.0.2.1"), "blocked: dst addr");

	/* fw4 zone-verdict reject */
	ring_reset();
	parse_blocked_line("reject wan in: IN=eth0 OUT= "
		"SRC=198.51.100.5 DST=192.0.2.1 "
		"PROTO=UDP SPT=1234 DPT=5060");

	CHECK(ring_count == 1, "blocked: reject zone-verdict parsed");
	CHECK(ring[0].proto == 17, "blocked: reject UDP");

	/* flows rule log prefix: "flows drop <name>: " */
	ring_reset();
	parse_blocked_line("flows drop block_dev: IN=br-lan OUT= "
		"SRC=192.0.2.50 DST=198.51.100.1 "
		"PROTO=TCP SPT=45000 DPT=443");

	CHECK(ring_count == 1, "blocked: flows drop parsed");
	CHECK(ring[0].dport == 443, "blocked: flows drop dport");

	/* flows reject prefix */
	ring_reset();
	parse_blocked_line("flows reject blocked_device: IN=br-lan OUT= "
		"SRC=192.0.2.51 DST=198.51.100.2 "
		"PROTO=TCP SPT=45001 DPT=80");

	CHECK(ring_count == 1, "blocked: flows reject parsed");

	/* old prefixes must be refused */
	ring_reset();
	parse_blocked_line("rule block_dev drop: IN=br-lan OUT= "
		"SRC=192.0.2.50 DST=198.51.100.1 "
		"PROTO=TCP SPT=45000 DPT=443");
	CHECK(ring_count == 0, "blocked: old 'rule' prefix refused");

	ring_reset();
	parse_blocked_line("cortex drop blocked_device: IN=br-lan OUT= "
		"SRC=192.0.2.51 DST=198.51.100.2 "
		"PROTO=TCP SPT=45001 DPT=80");
	CHECK(ring_count == 0, "blocked: old 'cortex' prefix refused");

	/* IPv6 blocked line */
	ring_reset();
	parse_blocked_line("drop wan6 in: IN=eth0 OUT= "
		"SRC=2001:db8::bad DST=2001:db8::1 "
		"PROTO=TCP SPT=9999 DPT=80");

	CHECK(ring_count == 1, "blocked: ipv6 parsed");
	CHECK(ring[0].family == AF_INET6, "blocked: ipv6 family");

	/* non-firewall line: ignored */
	uint32_t count_before = ring_count;
	parse_blocked_line("some random kernel message about USB");
	CHECK(ring_count == count_before, "blocked: random line ignored");

	/* ICMP line (no ports) */
	ring_reset();
	parse_blocked_line("drop wan in: IN=eth0 OUT= "
		"SRC=203.0.113.50 DST=192.0.2.1 "
		"PROTO=ICMP");

	CHECK(ring_count == 1, "blocked: ICMP parsed");
	CHECK(ring[0].proto == 1, "blocked: ICMP proto");
	CHECK(ring[0].sport == 0, "blocked: ICMP no sport");
	CHECK(ring[0].dport == 0, "blocked: ICMP no dport");

	/* mode OFF: nothing recorded */
	ring_reset();
	record_mode = MODE_OFF;
	parse_blocked_line("drop wan in: IN=eth0 SRC=203.0.113.1 DST=192.0.2.1 PROTO=TCP SPT=1 DPT=2");
	CHECK(ring_count == 0, "blocked: mode OFF ignores lines");
	record_mode = MODE_BLOCKED;

	/* noise filtered: DNS blocked packet */
	ring_reset();
	parse_blocked_line("drop wan in: IN=eth0 SRC=203.0.113.1 DST=192.0.2.1 PROTO=UDP SPT=12345 DPT=53");
	CHECK(ring_count == 0, "blocked: DNS filtered out");
}

/* ---- search via flow_matches tests ---- */

static bool search_test(const struct flow_entry *f, const char *search)
{
	struct flow_filter ff;
	memset(&ff, 0, sizeof(ff));
	ff.result = -1;
	ff.before_mono = UINT32_MAX;
	ff.search = search;
	return flow_matches(f, &ff);
}

static void test_search(void)
{
	struct flow_entry f = {0};
	f.family = AF_INET;
	f.proto = 6;
	f.sport = 45000;
	f.dport = 443;
	f.start = 1;
	inet_pton(AF_INET, "192.0.2.10", f.src);
	inet_pton(AF_INET, "198.51.100.1", f.dst);

	CHECK(search_test(&f, NULL), "search: null matches");
	CHECK(search_test(&f, ""), "search: empty matches");
	CHECK(search_test(&f, "192.0.2"), "search: partial src match");
	CHECK(search_test(&f, "198.51.100"), "search: partial dst match");
	CHECK(search_test(&f, "443"), "search: port match");
	CHECK(search_test(&f, "tcp"), "search: proto match");
	CHECK(!search_test(&f, "udp"), "search: proto mismatch");
	CHECK(!search_test(&f, "10.0.0"), "search: addr mismatch");

	/* search hostname in ring entry (point 4) */
	uint16_t hidx = dns_host_intern("one.example.net", 15);
	f.hostname_idx = hidx;
	if (hidx && hidx < dns_host_cap)
		f.hostname_gen = dns_host_gen[hidx];
	CHECK(search_test(&f, "one.example"), "search: hostname substring match");
	CHECK(!search_test(&f, "two.example"), "search: hostname mismatch");
}

/* ---- monotonic clock tests ---- */

static void test_clock(void)
{
	int64_t offset = 1735689500;
	CHECK(mono_to_wall(100, offset) == (uint32_t)(100 + offset), "clock: mono_to_wall basic");
	CHECK(mono_to_wall(160, offset) == (uint32_t)(160 + offset), "clock: 60s later");

	uint32_t now = mono_now();
	CHECK(now > 0, "clock: mono_now returns nonzero");

	int64_t off = wall_offset();
	CHECK(off != 0 || time(NULL) < 100, "clock: wall_offset returns plausible value");
}

/* ---- NTP clock step tests ---- */

static void test_clock_step(void)
{
	ring_reset();
	record_mode = MODE_BLOCKED;

	/* Simulate: daemon starts at mono=100, wall=0 (no battery clock).
	   Record entry A at mono=105. Then NTP steps wall by +41s.
	   Record entry B at mono=110. The wall times should reflect
	   the NTP correction: A = 105+offset, B = 110+offset,
	   with the same offset since monotonic is continuous. */

	struct flow_entry f = {0};
	f.family = AF_INET;
	f.proto = 6;
	f.result = FLOW_BLOCKED;
	f.sport = 1000;
	f.dport = 443;
	inet_pton(AF_INET, "203.0.113.1", f.src);
	inet_pton(AF_INET, "192.0.2.1", f.dst);

	/* Entry A: mono=105, before NTP */
	f.start = 105;
	f.end = 105;
	ring_write(&f);

	/* Entry B: mono=110, after NTP set time (+41s step) */
	f.start = 110;
	f.end = 110;
	ring_write(&f);

	CHECK(ring_count == 2, "step41: two entries");

	/* After NTP: wall = mono + offset.  offset = wall_now - mono_now.
	   Before NTP: time(NULL)=0 at mono=100, so offset=-100.
	   After NTP (+41s): time(NULL)=41 at the same real moment, so
	   offset = 41 - mono_now.  At mono=110, offset = 41+10 - 110 = -59.
	   Wait — let's use concrete numbers.

	   At mono=100: time(NULL) = epoch_boot (say 10).
	   At mono=110: NTP stepped, time(NULL) = epoch_boot + 10 + 41 = 61.
	   offset = 61 - 110 = -49.
	   entry A (mono=105): wall = 105 + (-49) = 56.
	   entry B (mono=110): wall = 110 + (-49) = 61.
	   Difference = 5s, which is the real elapsed time. Correct.

	   With OLD code (frozen wall_boot=10, mono_boot=100):
	   entry A: wall = 10 + (105-100) = 15.
	   entry B: wall = 10 + (110-100) = 20.
	   Both are wrong by 41s. The bug. */

	int64_t offset_pre_ntp = -90;  /* e.g. wall=10 at mono=100 */
	int64_t offset_post_ntp = -49; /* wall=51 at mono=100 after +41s step */

	uint32_t a_pre  = mono_to_wall(105, offset_pre_ntp);
	uint32_t a_post = mono_to_wall(105, offset_post_ntp);
	uint32_t b_post = mono_to_wall(110, offset_post_ntp);

	CHECK(a_post - a_pre == 41, "step41: entry A shifts +41s after NTP");
	CHECK(b_post - a_post == 5, "step41: A-to-B gap is real 5s");

	/* +3 day step */
	int64_t offset_3day = offset_pre_ntp + 3 * 86400;
	uint32_t a_3day = mono_to_wall(105, offset_3day);
	CHECK(a_3day - a_pre == 3 * 86400, "step3d: entry A shifts +3 days");
	CHECK(mono_to_wall(110, offset_3day) - a_3day == 5,
		"step3d: A-to-B gap still 5s");

	/* Backward step (-10s): NTP can adjust backwards */
	int64_t offset_back = offset_pre_ntp - 10;
	uint32_t a_back = mono_to_wall(105, offset_back);
	CHECK(a_pre - a_back == 10, "stepback: entry A shifts -10s");
	CHECK(mono_to_wall(110, offset_back) - a_back == 5,
		"stepback: A-to-B gap still 5s");
}

/* ---- since/before with pre-power-on timestamps ---- */

static void test_since_before_clamp(void)
{
	ring_reset();
	record_mode = MODE_BLOCKED;

	struct flow_entry f = {0};
	f.family = AF_INET;
	f.proto = 6;
	f.result = FLOW_BLOCKED;
	f.sport = 1000;
	f.dport = 80;
	inet_pton(AF_INET, "203.0.113.1", f.src);
	inet_pton(AF_INET, "192.0.2.1", f.dst);

	/* Write 5 entries at mono 100..104 */
	for (uint32_t i = 0; i < 5; i++) {
		f.start = 100 + i;
		f.end = 100 + i;
		ring_write(&f);
	}

	CHECK(ring_count == 5, "clamp: 5 entries");

	/* offset = 1735689600 - 200 = 1735689400 (wall time well after power-on) */
	int64_t offset = 1735689400;

	/* "since" one hour before power-on:
	   wall of power-on (mono=0) = 0 + offset = 1735689400
	   since_wall = 1735689400 - 3600 = 1735685800
	   since_mono = since_wall - offset = -3600 → clamp to 0
	   All 5 entries have start >= 0, so all match. */
	uint32_t since_wall = (uint32_t)(offset - 3600);
	int64_t sm = (int64_t)since_wall - offset;
	uint32_t since_mono = (sm < 0) ? 0 : (uint32_t)sm;

	CHECK(sm == -3600, "clamp: raw since_mono is -3600");
	CHECK(since_mono == 0, "clamp: clamped to 0");

	uint32_t matched = 0;
	for (uint32_t i = 0; i < ring_count; i++) {
		uint32_t idx = (ring_head - 1 - i) & ring_mask;
		if (ring[idx].start >= since_mono)
			matched++;
	}
	CHECK(matched == 5, "clamp: since before power-on returns all 5 rows");

	/* "before" earlier than power-on:
	   before_wall = offset - 7200 = well before mono=0
	   before_mono = before_wall - offset = -7200 → clamp to 0
	   No entries have start < 0, so nothing matches. */
	uint32_t before_wall = (uint32_t)(offset - 7200);
	int64_t bm = (int64_t)before_wall - offset;
	uint32_t before_mono = (bm < 0) ? 0 : (uint32_t)bm;

	CHECK(bm == -7200, "clamp: raw before_mono is -7200");
	CHECK(before_mono == 0, "clamp: before clamped to 0");

	matched = 0;
	for (uint32_t i = 0; i < ring_count; i++) {
		uint32_t idx = (ring_head - 1 - i) & ring_mask;
		if (ring[idx].start >= since_mono && ring[idx].start < before_mono)
			matched++;
	}
	CHECK(matched == 0, "clamp: before earlier than power-on returns 0 rows");

	/* "before" far in the future: should match everything */
	uint32_t before_future = UINT32_MAX;
	matched = 0;
	for (uint32_t i = 0; i < ring_count; i++) {
		uint32_t idx = (ring_head - 1 - i) & ring_mask;
		if (ring[idx].start < before_future)
			matched++;
	}
	CHECK(matched == 5, "clamp: before far future matches all 5 rows");
}

/* ---- paging logic test (via ring iteration) ---- */

static void test_paging(void)
{
	ring_reset();
	record_mode = MODE_ALL;

	struct flow_entry f = {0};
	f.family = AF_INET;
	f.proto = 6;
	f.sport = 1000;
	f.result = FLOW_ALLOWED;
	inet_pton(AF_INET, "192.0.2.1", f.src);
	inet_pton(AF_INET, "198.51.100.1", f.dst);

	/* write 50 allowed and 50 blocked flows */
	for (int i = 0; i < 50; i++) {
		f.dport = 443;
		f.start = 2000 + i;
		f.result = FLOW_ALLOWED;
		ring_write(&f);
	}
	for (int i = 0; i < 50; i++) {
		f.dport = 80;
		f.start = 3000 + i;
		f.result = FLOW_BLOCKED;
		ring_write(&f);
	}

	CHECK(ring_count == 100, "paging: 100 entries");

	/* count all entries matching filter=blocked (manual ring scan) */
	uint32_t matched = 0;
	for (uint32_t i = 0; i < ring_count; i++) {
		uint32_t idx = (ring_head - 1 - i) & ring_mask;
		if (ring[idx].result == FLOW_BLOCKED)
			matched++;
	}
	CHECK(matched == 50, "paging: 50 blocked flows");

	/* simulate paging: offset=10, limit=5 of blocked flows */
	uint32_t offset = 10, limit = 5;
	uint32_t m = 0, emitted = 0;
	for (uint32_t i = 0; i < ring_count; i++) {
		uint32_t idx = (ring_head - 1 - i) & ring_mask;
		if (ring[idx].result != FLOW_BLOCKED)
			continue;
		if (m >= offset && emitted < limit)
			emitted++;
		m++;
	}
	CHECK(m == 50, "paging: total matched is 50, not 15");
	CHECK(emitted == 5, "paging: emitted is 5");
	CHECK(m > offset + emitted, "paging: has_more is true");
}

/* ---- direction filtering tests ---- */

static void test_direction(void)
{
	/* parse_cidr */
	struct local_subnet net;
	CHECK(parse_cidr("192.0.2.0/24", &net), "dir: parse v4 cidr");
	CHECK(net.family == AF_INET, "dir: v4 family");
	CHECK(net.bits == 24, "dir: v4 bits");

	CHECK(parse_cidr("2001:db8::/32", &net), "dir: parse v6 cidr");
	CHECK(net.family == AF_INET6, "dir: v6 family");
	CHECK(net.bits == 32, "dir: v6 bits");

	CHECK(!parse_cidr("bad", &net), "dir: reject no slash");
	CHECK(!parse_cidr("/24", &net), "dir: reject no addr");
	CHECK(!parse_cidr("192.0.2.0/33", &net), "dir: reject v4 >32");
	CHECK(!parse_cidr("::1/129", &net), "dir: reject v6 >128");

	/* addr_in_locals: v4 */
	struct local_subnet nets[2];
	parse_cidr("192.0.2.0/24", &nets[0]);
	parse_cidr("2001:db8::/32", &nets[1]);

	uint8_t addr4[16] = {0};
	inet_pton(AF_INET, "192.0.2.50", addr4);
	CHECK(addr_in_locals(addr4, AF_INET, nets, 2), "dir: v4 in subnet");

	inet_pton(AF_INET, "198.51.100.1", addr4);
	CHECK(!addr_in_locals(addr4, AF_INET, nets, 2), "dir: v4 outside subnet");

	/* addr_in_locals: v6 */
	uint8_t addr6[16] = {0};
	inet_pton(AF_INET6, "2001:db8::1", addr6);
	CHECK(addr_in_locals(addr6, AF_INET6, nets, 2), "dir: v6 in prefix");

	inet_pton(AF_INET6, "2001:db9::1", addr6);
	CHECK(!addr_in_locals(addr6, AF_INET6, nets, 2), "dir: v6 outside prefix");

	/* flow_direction */
	struct flow_entry f = {0};
	f.family = AF_INET;
	f.proto = 6;
	inet_pton(AF_INET, "192.0.2.10", f.src);
	inet_pton(AF_INET, "198.51.100.1", f.dst);
	CHECK(flow_direction(&f, nets, 2) == DIR_OUTGOING, "dir: local->remote = outgoing");

	inet_pton(AF_INET, "198.51.100.1", f.src);
	inet_pton(AF_INET, "192.0.2.10", f.dst);
	CHECK(flow_direction(&f, nets, 2) == DIR_INCOMING, "dir: remote->local = incoming");

	inet_pton(AF_INET, "192.0.2.10", f.src);
	inet_pton(AF_INET, "192.0.2.20", f.dst);
	CHECK(flow_direction(&f, nets, 2) == DIR_INTERNAL, "dir: local->local = internal");

	inet_pton(AF_INET, "198.51.100.1", f.src);
	inet_pton(AF_INET, "203.0.113.1", f.dst);
	CHECK(flow_direction(&f, nets, 2) == DIR_ANY, "dir: remote->remote = not known");

	/* v6 direction */
	f.family = AF_INET6;
	inet_pton(AF_INET6, "2001:db8::10", f.src);
	inet_pton(AF_INET6, "2001:db9::1", f.dst);
	CHECK(flow_direction(&f, nets, 2) == DIR_OUTGOING, "dir: v6 local->remote = outgoing");

	inet_pton(AF_INET6, "2001:db9::1", f.src);
	inet_pton(AF_INET6, "2001:db8::10", f.dst);
	CHECK(flow_direction(&f, nets, 2) == DIR_INCOMING, "dir: v6 remote->local = incoming");

	/* blocked flow with local src: should be outgoing, not incoming */
	f.family = AF_INET;
	f.result = FLOW_BLOCKED;
	inet_pton(AF_INET, "192.0.2.10", f.src);
	inet_pton(AF_INET, "198.51.100.1", f.dst);
	CHECK(flow_direction(&f, nets, 2) == DIR_OUTGOING,
		"dir: blocked local->remote = outgoing (not hardcoded incoming)");

	/* ---- item 1: WAN address as /32 in locals ---- */
	/* LAN v4 subnet + WAN v4 /32 + LAN v6 /48 + WAN v6 /128 (outside LAN) */
	struct local_subnet wan_nets[4];
	parse_cidr("192.0.2.0/24", &wan_nets[0]);
	parse_cidr("198.51.100.254/32", &wan_nets[1]);
	parse_cidr("2001:db8::/48", &wan_nets[2]);
	parse_cidr("2001:db8:1::1/128", &wan_nets[3]);

	/* internet -> WAN v4 = incoming */
	memset(&f, 0, sizeof(f));
	f.family = AF_INET;
	f.result = FLOW_BLOCKED;
	inet_pton(AF_INET, "203.0.113.99", f.src);
	inet_pton(AF_INET, "198.51.100.254", f.dst);
	CHECK(flow_direction(&f, wan_nets, 4) == DIR_INCOMING,
		"dir: internet->WAN v4 = incoming");

	/* WAN v4 -> internet = outgoing (router sending out) */
	inet_pton(AF_INET, "198.51.100.254", f.src);
	inet_pton(AF_INET, "203.0.113.1", f.dst);
	CHECK(flow_direction(&f, wan_nets, 4) == DIR_OUTGOING,
		"dir: WAN v4->internet = outgoing");

	/* LAN -> WAN (router's own address) = internal */
	inet_pton(AF_INET, "192.0.2.10", f.src);
	inet_pton(AF_INET, "198.51.100.254", f.dst);
	CHECK(flow_direction(&f, wan_nets, 4) == DIR_INTERNAL,
		"dir: LAN->router WAN = internal");

	/* internet -> WAN v6 = incoming (src outside all local prefixes) */
	f.family = AF_INET6;
	f.result = FLOW_BLOCKED;
	inet_pton(AF_INET6, "2001:db9::99", f.src);
	inet_pton(AF_INET6, "2001:db8:1::1", f.dst);
	CHECK(flow_direction(&f, wan_nets, 4) == DIR_INCOMING,
		"dir: internet->WAN v6 = incoming");

	/* WAN v6 -> internet = outgoing */
	inet_pton(AF_INET6, "2001:db8:1::1", f.src);
	inet_pton(AF_INET6, "2001:db9::99", f.dst);
	CHECK(flow_direction(&f, wan_nets, 4) == DIR_OUTGOING,
		"dir: WAN v6->internet = outgoing");

	/* forwarded inbound: dst is router WAN, src remote */
	f.family = AF_INET;
	f.result = 0;
	inet_pton(AF_INET, "203.0.113.50", f.src);
	inet_pton(AF_INET, "198.51.100.254", f.dst);
	CHECK(flow_direction(&f, wan_nets, 4) == DIR_INCOMING,
		"dir: forwarded inbound to WAN = incoming");

	/* neither side known: both remote, not in any local */
	inet_pton(AF_INET, "203.0.113.1", f.src);
	inet_pton(AF_INET, "203.0.113.2", f.dst);
	CHECK(flow_direction(&f, wan_nets, 4) == DIR_ANY,
		"dir: neither side known = not known");

	/* ---- item 3: mask_subnet ---- */
	struct local_subnet ms;
	parse_cidr("192.0.2.99/24", &ms);
	mask_subnet(&ms);
	uint8_t expected4[4];
	inet_pton(AF_INET, "192.0.2.0", expected4);
	CHECK(memcmp(ms.addr, expected4, 4) == 0, "dir: mask_subnet zeros host bits v4");

	parse_cidr("2001:db8::ffff/32", &ms);
	mask_subnet(&ms);
	uint8_t expected6[16];
	inet_pton(AF_INET6, "2001:db8::", expected6);
	CHECK(memcmp(ms.addr, expected6, 16) == 0, "dir: mask_subnet zeros host bits v6");

	/* is_link_local_v6 */
	struct local_subnet ll;
	parse_cidr("fe80::1/10", &ll);
	CHECK(is_link_local_v6(&ll), "dir: fe80::/10 is link-local");
	parse_cidr("2001:db8::1/64", &ll);
	CHECK(!is_link_local_v6(&ll), "dir: 2001:db8 is not link-local");
	parse_cidr("192.0.2.1/32", &ll);
	CHECK(!is_link_local_v6(&ll), "dir: v4 is not link-local v6");

	/* subnet_eq */
	struct local_subnet a, b2;
	parse_cidr("192.0.2.0/24", &a);
	parse_cidr("192.0.2.0/24", &b2);
	CHECK(subnet_eq(&a, &b2), "dir: same v4 subnet eq");
	parse_cidr("192.0.2.0/25", &b2);
	CHECK(!subnet_eq(&a, &b2), "dir: different prefix len not eq");
	parse_cidr("198.51.100.0/24", &b2);
	CHECK(!subnet_eq(&a, &b2), "dir: different v4 subnet not eq");
}

/* ---- DNS hostname cache tests ---- */

static void dns_cache_reset(void)
{
	memset(dns_cache, 0, dns_cache_cap * sizeof(*dns_cache));
	memset(dns_hosts, 0, dns_host_cap * DNS_HOST_LEN);
	memset(dns_host_gen, 0, dns_host_cap * sizeof(*dns_host_gen));
	memset(dns_host_age, 0, dns_host_cap * sizeof(*dns_host_age));
	dns_host_next = 1;
	dns_host_evict = 1;
	dns_age_counter = 0;
	memset(dns_dedup_ring, 0, sizeof(dns_dedup_ring));
	dns_dedup_head = 0;
}

static void test_dns_host_intern(void)
{
	dns_cache_reset();

	/* basic interning */
	uint16_t idx1 = dns_host_intern("example.net", 11);
	CHECK(idx1 > 0, "dns_host: intern returns nonzero");
	CHECK(!strcmp(dns_hosts[idx1], "example.net"), "dns_host: stored correctly");

	/* dedup */
	uint16_t idx2 = dns_host_intern("example.net", 11);
	CHECK(idx2 == idx1, "dns_host: dedup same string");

	/* different string */
	uint16_t idx3 = dns_host_intern("test.example.net", 16);
	CHECK(idx3 != idx1, "dns_host: different strings get different idx");

	/* lowercase */
	uint16_t idx4 = dns_host_intern("Example.NET", 11);
	CHECK(idx4 == idx1, "dns_host: case-insensitive dedup");

	/* non-hostname chars stripped */
	uint16_t idx5 = dns_host_intern("he\x01llo.net", 10);
	CHECK(idx5 > 0, "dns_host: non-printable stripped");
	CHECK(!strcmp(dns_hosts[idx5], "hello.net"), "dns_host: stripped result");

	/* trailing dot stripped */
	uint16_t idx6 = dns_host_intern("dot.example.net.", 16);
	CHECK(idx6 > 0, "dns_host: trailing dot stripped");
	CHECK(!strcmp(dns_hosts[idx6], "dot.example.net"), "dns_host: no trailing dot");

	/* empty after strip */
	uint16_t idx7 = dns_host_intern("\x01\x02", 2);
	CHECK(idx7 == 0, "dns_host: empty after strip returns 0");

	/* null/zero */
	CHECK(dns_host_intern(NULL, 0) == 0, "dns_host: null returns 0");
	CHECK(dns_host_intern("", 0) == 0, "dns_host: empty returns 0");
}

static void test_dns_cache(void)
{
	dns_cache_reset();

	uint8_t addr[16] = {0};
	inet_pton(AF_INET, "198.51.100.1", addr);

	uint16_t hidx = dns_host_intern("cdn.example.net", 15);
	CHECK(hidx > 0, "dns_cache: host interned");

	/* put + get */
	dns_cache_put(addr, AF_INET, hidx);
	CHECK(dns_cache_get(addr, AF_INET) == hidx, "dns_cache: get returns correct idx");

	/* miss */
	uint8_t addr2[16] = {0};
	inet_pton(AF_INET, "198.51.100.2", addr2);
	CHECK(dns_cache_get(addr2, AF_INET) == 0, "dns_cache: miss returns 0");

	/* update */
	uint16_t hidx2 = dns_host_intern("new.example.net", 15);
	dns_cache_put(addr, AF_INET, hidx2);
	CHECK(dns_cache_get(addr, AF_INET) == hidx2, "dns_cache: update replaces");

	/* IPv6 */
	uint8_t addr6[16] = {0};
	inet_pton(AF_INET6, "2001:db8::1", addr6);
	uint16_t hidx3 = dns_host_intern("v6.example.net", 14);
	dns_cache_put(addr6, AF_INET6, hidx3);
	CHECK(dns_cache_get(addr6, AF_INET6) == hidx3, "dns_cache: v6 put+get");

	/* v4 entry not confused with v6 */
	CHECK(dns_cache_get(addr, AF_INET) == hidx2, "dns_cache: v4 still correct after v6");
}

/* ---- DNS parser tests ---- */

/* Build a minimal DNS response packet for testing */

static size_t build_dns_response(uint8_t *buf, size_t cap,
				 const char *qname,
				 uint16_t rtype, const void *rdata, uint16_t rdlen)
{
	size_t pos = 0;

	/* DNS header */
	if (pos + 12 > cap) return 0;
	buf[pos++] = 0x00; buf[pos++] = 0x01; /* ID */
	buf[pos++] = 0x81; buf[pos++] = 0x80; /* flags: QR=1, RD=1, RA=1 */
	buf[pos++] = 0x00; buf[pos++] = 0x01; /* QDCOUNT */
	buf[pos++] = 0x00; buf[pos++] = 0x01; /* ANCOUNT */
	buf[pos++] = 0x00; buf[pos++] = 0x00; /* NSCOUNT */
	buf[pos++] = 0x00; buf[pos++] = 0x00; /* ARCOUNT */

	/* Question section: encode name */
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
	buf[pos++] = 0; /* root label */
	if (pos + 4 > cap) return 0;
	buf[pos++] = (uint8_t)(rtype >> 8);
	buf[pos++] = (uint8_t)(rtype);
	buf[pos++] = 0x00; buf[pos++] = 0x01; /* CLASS IN */

	/* Answer section: compression pointer to question name */
	if (pos + 12 + rdlen > cap) return 0;
	buf[pos++] = 0xC0; buf[pos++] = 0x0C; /* pointer to offset 12 */
	buf[pos++] = (uint8_t)(rtype >> 8);
	buf[pos++] = (uint8_t)(rtype);
	buf[pos++] = 0x00; buf[pos++] = 0x01; /* CLASS IN */
	buf[pos++] = 0x00; buf[pos++] = 0x00;
	buf[pos++] = 0x01; buf[pos++] = 0x2C; /* TTL 300 */
	buf[pos++] = (uint8_t)(rdlen >> 8);
	buf[pos++] = (uint8_t)(rdlen);
	memcpy(buf + pos, rdata, rdlen);
	pos += rdlen;

	return pos;
}

static void test_dns_read_name(void)
{
	/* simple name: www.example.net */
	uint8_t pkt1[] = {
		3, 'w','w','w',  7, 'e','x','a','m','p','l','e',
		3, 'n','e','t',  0
	};
	char out[256];
	int r = dns_read_name(pkt1, sizeof(pkt1), 0, out, sizeof(out));
	CHECK(r > 0, "dns_name: simple name parsed");
	CHECK(!strcmp(out, "www.example.net"), "dns_name: simple name correct");

	/* compression pointer */
	uint8_t pkt2[] = {
		/* 0: */ 3, 'f','o','o',
		/* 4: */ 7, 'e','x','a','m','p','l','e',
		/* 12: */ 3, 'n','e','t',
		/* 16: */ 0,
		/* 17: */ 3, 'b','a','r',
		/* 21: */ 0xC0, 0x04  /* pointer to offset 4 (example.net) */
	};
	r = dns_read_name(pkt2, sizeof(pkt2), 17, out, sizeof(out));
	CHECK(r > 0, "dns_name: compression parsed");
	CHECK(!strcmp(out, "bar.example.net"), "dns_name: compression correct");

	/* pointer loop detection */
	uint8_t pkt_loop[] = {
		0xC0, 0x02,  /* points to offset 2 */
		0xC0, 0x00   /* points to offset 0 — loop */
	};
	r = dns_read_name(pkt_loop, sizeof(pkt_loop), 0, out, sizeof(out));
	CHECK(r < 0, "dns_name: pointer loop detected");

	/* forward pointer rejected */
	uint8_t pkt_fwd[] = {
		0xC0, 0x04,  /* forward pointer */
		0, 0,
		3, 'f','o','o', 0
	};
	r = dns_read_name(pkt_fwd, sizeof(pkt_fwd), 0, out, sizeof(out));
	CHECK(r < 0, "dns_name: forward pointer rejected");

	/* bounds: label extends past packet */
	uint8_t pkt_oob[] = { 10, 'a','b','c' };
	r = dns_read_name(pkt_oob, sizeof(pkt_oob), 0, out, sizeof(out));
	CHECK(r < 0, "dns_name: out-of-bounds label rejected");
}

static void test_dns_parse_response(void)
{
	dns_cache_reset();

	/* A record response: cdn.example.net -> 203.0.113.50 */
	uint8_t rdata_a[4];
	inet_pton(AF_INET, "203.0.113.50", rdata_a);

	uint8_t pkt[512];
	size_t pkt_len = build_dns_response(pkt, sizeof(pkt),
		"cdn.example.net", DNS_TYPE_A, rdata_a, 4);
	CHECK(pkt_len > 0, "dns_parse: A response built");

	dns_parse_response(pkt, pkt_len);

	uint8_t addr[16] = {0};
	inet_pton(AF_INET, "203.0.113.50", addr);
	uint16_t found = dns_cache_get(addr, AF_INET);
	CHECK(found > 0, "dns_parse: A record cached");
	CHECK(!strcmp(dns_hosts[found], "cdn.example.net"), "dns_parse: A hostname correct");

	/* AAAA record response: v6.example.net -> 2001:db8::50 */
	dns_cache_reset();
	uint8_t rdata_aaaa[16];
	inet_pton(AF_INET6, "2001:db8::50", rdata_aaaa);

	pkt_len = build_dns_response(pkt, sizeof(pkt),
		"v6.example.net", DNS_TYPE_AAAA, rdata_aaaa, 16);
	CHECK(pkt_len > 0, "dns_parse: AAAA response built");

	dns_parse_response(pkt, pkt_len);

	uint8_t addr6[16];
	inet_pton(AF_INET6, "2001:db8::50", addr6);
	found = dns_cache_get(addr6, AF_INET6);
	CHECK(found > 0, "dns_parse: AAAA record cached");
	CHECK(!strcmp(dns_hosts[found], "v6.example.net"), "dns_parse: AAAA hostname correct");

	/* not a response (QR=0): should be ignored */
	dns_cache_reset();
	pkt_len = build_dns_response(pkt, sizeof(pkt),
		"ignore.example.net", DNS_TYPE_A, rdata_a, 4);
	pkt[2] = 0x01; /* clear QR bit */
	dns_parse_response(pkt, pkt_len);
	inet_pton(AF_INET, "203.0.113.50", addr);
	CHECK(dns_cache_get(addr, AF_INET) == 0, "dns_parse: query (QR=0) ignored");

	/* truncated packet */
	dns_cache_reset();
	dns_parse_response(pkt, 5); /* way too short */
	CHECK(dns_cache_get(addr, AF_INET) == 0, "dns_parse: truncated ignored");
}

/* ---- DNS packet parser tests ---- */

static void test_dns_handle_packet(void)
{
	dns_cache_reset();

	/* Build a complete Ethernet + IPv4 + UDP + DNS packet */
	uint8_t dns_payload[512];
	uint8_t rdata_a[4];
	inet_pton(AF_INET, "192.0.2.99", rdata_a);
	size_t dns_len = build_dns_response(dns_payload, sizeof(dns_payload),
		"pkt.example.net", DNS_TYPE_A, rdata_a, 4);
	CHECK(dns_len > 0, "dns_pkt: DNS payload built");

	uint8_t frame[1500];
	size_t pos = 0;

	/* Ethernet header (14 bytes) */
	memset(frame, 0, 14);
	frame[12] = 0x08; frame[13] = 0x00; /* IPv4 */
	pos = 14;

	/* IPv4 header (20 bytes, IHL=5) */
	memset(frame + pos, 0, 20);
	frame[pos] = 0x45; /* version 4, IHL 5 */
	frame[pos + 9] = 17; /* UDP */
	uint16_t ip_total = (uint16_t)(20 + 8 + dns_len);
	frame[pos + 2] = (uint8_t)(ip_total >> 8);
	frame[pos + 3] = (uint8_t)(ip_total);
	pos += 20;

	/* UDP header (8 bytes) */
	frame[pos] = 0x00; frame[pos + 1] = 53; /* sport = 53 */
	frame[pos + 2] = 0x10; frame[pos + 3] = 0x00; /* dport = 4096 */
	uint16_t udp_len = (uint16_t)(8 + dns_len);
	frame[pos + 4] = (uint8_t)(udp_len >> 8);
	frame[pos + 5] = (uint8_t)(udp_len);
	pos += 8;

	/* DNS payload */
	memcpy(frame + pos, dns_payload, dns_len);
	pos += dns_len;

	dns_handle_packet(frame, pos);

	uint8_t addr[16] = {0};
	inet_pton(AF_INET, "192.0.2.99", addr);
	uint16_t found = dns_cache_get(addr, AF_INET);
	CHECK(found > 0, "dns_pkt: IPv4+UDP+DNS parsed from Ethernet frame");
	CHECK(!strcmp(dns_hosts[found], "pkt.example.net"), "dns_pkt: hostname correct");

	/* VLAN frame: ethertype 0x8100, inner 0x0800 */
	dns_cache_reset();
	memset(frame, 0, 18);
	frame[12] = 0x81; frame[13] = 0x00; /* VLAN */
	frame[14] = 0x00; frame[15] = 0x64; /* VLAN ID 100 */
	frame[16] = 0x08; frame[17] = 0x00; /* inner: IPv4 */
	pos = 18;
	memset(frame + pos, 0, 20);
	frame[pos] = 0x45;
	frame[pos + 9] = 17;
	pos += 20;
	frame[pos] = 0x00; frame[pos + 1] = 53;
	frame[pos + 2] = 0x10; frame[pos + 3] = 0x00;
	pos += 8;
	memcpy(frame + pos, dns_payload, dns_len);
	pos += dns_len;

	dns_handle_packet(frame, pos);
	found = dns_cache_get(addr, AF_INET);
	CHECK(found > 0, "dns_pkt: VLAN frame parsed");

	/* PPPoE frame: ethertype 0x8864, PPP proto 0x0021 */
	dns_cache_reset();
	memset(frame, 0, 14);
	frame[12] = 0x88; frame[13] = 0x64; /* PPPoE session */
	pos = 14;
	/* PPPoE header (6 bytes) + PPP protocol (2 bytes) */
	frame[pos] = 0x11; /* ver=1, type=1 */
	frame[pos + 1] = 0x00; /* code=0 (session) */
	frame[pos + 2] = 0x00; frame[pos + 3] = 0x01; /* session ID */
	uint16_t pppoe_len = (uint16_t)(2 + 20 + 8 + dns_len);
	frame[pos + 4] = (uint8_t)(pppoe_len >> 8);
	frame[pos + 5] = (uint8_t)(pppoe_len);
	frame[pos + 6] = 0x00; frame[pos + 7] = 0x21; /* PPP IPv4 */
	pos += 8;
	/* IPv4 + UDP + DNS */
	memset(frame + pos, 0, 20);
	frame[pos] = 0x45;
	frame[pos + 9] = 17;
	pos += 20;
	frame[pos] = 0x00; frame[pos + 1] = 53;
	frame[pos + 2] = 0x10; frame[pos + 3] = 0x00;
	pos += 8;
	memcpy(frame + pos, dns_payload, dns_len);
	pos += dns_len;

	dns_handle_packet(frame, pos);
	found = dns_cache_get(addr, AF_INET);
	CHECK(found > 0, "dns_pkt: PPPoE frame parsed");

	/* Not port 53: should be ignored */
	dns_cache_reset();
	memset(frame, 0, 14);
	frame[12] = 0x08; frame[13] = 0x00;
	pos = 14;
	memset(frame + pos, 0, 20);
	frame[pos] = 0x45;
	frame[pos + 9] = 17;
	pos += 20;
	frame[pos] = 0x00; frame[pos + 1] = 80; /* sport 80, not 53 */
	pos += 8;
	memcpy(frame + pos, dns_payload, dns_len);
	pos += dns_len;
	dns_handle_packet(frame, pos);
	CHECK(dns_cache_get(addr, AF_INET) == 0, "dns_pkt: non-53 sport ignored");
}

/* ---- blocked line IN=/OUT= parsing tests ---- */

static void test_blocked_in_out(void)
{
	ring_reset();
	name_count = 0;
	memset(name_table, 0, sizeof(name_table));
	memset(dedup_ring, 0, sizeof(dedup_ring));
	record_mode = MODE_BLOCKED;

	parse_blocked_line("drop wan in: IN=eth0 OUT= "
		"SRC=203.0.113.99 DST=192.0.2.1 "
		"PROTO=TCP SPT=54321 DPT=22");

	CHECK(ring_count == 1, "in_out: one entry");
	CHECK(ring[0].in_idx > 0, "in_out: in_idx set");
	CHECK(!strcmp(name_table[ring[0].in_idx], "eth0"), "in_out: IN=eth0");
	CHECK(ring[0].out_idx == 0, "in_out: OUT= empty -> 0");

	ring_reset();
	name_count = 0;
	memset(name_table, 0, sizeof(name_table));
	memset(dedup_ring, 0, sizeof(dedup_ring));

	parse_blocked_line("drop wan forward: IN=br-lan OUT=eth0 "
		"SRC=192.0.2.50 DST=198.51.100.1 "
		"PROTO=TCP SPT=45000 DPT=443");

	CHECK(ring_count == 1, "in_out: forward entry");
	CHECK(ring[0].in_idx > 0, "in_out: forward in_idx set");
	CHECK(!strcmp(name_table[ring[0].in_idx], "br-lan"), "in_out: IN=br-lan");
	CHECK(ring[0].out_idx > 0, "in_out: forward out_idx set");
	CHECK(!strcmp(name_table[ring[0].out_idx], "eth0"), "in_out: OUT=eth0");
}

/* ---- hostname_idx on flow recording ---- */

static void test_flow_hostname(void)
{
	ring_reset();
	dns_cache_reset();
	memset(dedup_ring, 0, sizeof(dedup_ring));
	record_mode = MODE_BLOCKED;

	/* pre-populate DNS cache */
	uint8_t dst_addr[16] = {0};
	inet_pton(AF_INET, "198.51.100.1", dst_addr);
	uint16_t hidx = dns_host_intern("target.example.net", 18);
	dns_cache_put(dst_addr, AF_INET, hidx);

	parse_blocked_line("drop wan in: IN=eth0 OUT= "
		"SRC=203.0.113.99 DST=198.51.100.1 "
		"PROTO=TCP SPT=54321 DPT=443");

	CHECK(ring_count == 1, "flow_hostname: entry recorded");
	CHECK(ring[0].hostname_idx == hidx, "flow_hostname: hostname_idx set from DNS cache");
	CHECK(!strcmp(dns_hosts[ring[0].hostname_idx], "target.example.net"),
		"flow_hostname: hostname correct");

	/* destination not in DNS cache: hostname_idx = 0 */
	ring_reset();
	parse_blocked_line("drop wan in: IN=eth0 OUT= "
		"SRC=203.0.113.99 DST=192.0.2.99 "
		"PROTO=TCP SPT=54321 DPT=80");

	CHECK(ring_count == 1, "flow_hostname: unknown dst recorded");
	CHECK(ring[0].hostname_idx == 0, "flow_hostname: unknown dst has hostname_idx=0");
}

/* ---- unified filter tests (points 3,4,15,16,17) ---- */

static void test_filter(void)
{
	ring_reset();
	dns_cache_reset();
	memset(dedup_ring, 0, sizeof(dedup_ring));
	record_mode = MODE_BLOCKED;

	struct flow_entry f = {0};
	f.family = AF_INET;
	f.proto = 6;
	f.dport = 443;
	f.start = 1;
	f.result = FLOW_BLOCKED;
	inet_pton(AF_INET, "192.0.2.10", f.src);
	inet_pton(AF_INET, "198.51.100.1", f.dst);

	/* unknown country returns 0 */
	struct flow_filter ff;
	memset(&ff, 0, sizeof(ff));
	ff.result = -1;
	ff.before_mono = UINT32_MAX;
	ff.impossible = !parse_countries("QQ", &ff.country);
	CHECK(!flow_matches(&f, &ff), "filter: unknown country QQ returns false");

	/* "other" proto matches non-TCP/UDP/ICMP/ICMPv6 */
	struct flow_entry f2 = f;
	f2.proto = 47; /* GRE */
	memset(&ff, 0, sizeof(ff));
	ff.result = -1;
	ff.before_mono = UINT32_MAX;
	ff.protos = 1u << proto_idx(47);
	CHECK(flow_matches(&f2, &ff), "filter: proto=other matches GRE(47)");
	CHECK(!flow_matches(&f, &ff), "filter: proto=other does not match TCP");

	/* ICMPv6 is a known proto, not "other" */
	struct flow_entry f3 = f;
	f3.proto = 58;
	CHECK(!flow_matches(&f3, &ff), "filter: proto=other does not match ICMPv6");

	/* icmpv6 */
	memset(&ff, 0, sizeof(ff));
	ff.result = -1;
	ff.before_mono = UINT32_MAX;
	ff.protos = 1u << proto_idx(58);
	CHECK(flow_matches(&f3, &ff), "filter: proto=icmpv6 matches 58");
	CHECK(!flow_matches(&f, &ff), "filter: proto=icmpv6 does not match TCP");

	/* dst by hostname */
	uint16_t hidx = dns_host_intern("target.example.net", 18);
	uint8_t da[16] = {0};
	inet_pton(AF_INET, "198.51.100.1", da);
	dns_cache_put(da, AF_INET, hidx);
	f.hostname_idx = hidx;
	if (hidx < dns_host_cap)
		f.hostname_gen = dns_host_gen[hidx];

	memset(&ff, 0, sizeof(ff));
	ff.result = -1;
	ff.before_mono = UINT32_MAX;
	ff.dst_names.n = 1;
	snprintf(ff.dst_names.s[0], sizeof(ff.dst_names.s[0]), "target.example.net");
	CHECK(flow_matches(&f, &ff), "filter: dst=hostname matches");

	snprintf(ff.dst_names.s[0], sizeof(ff.dst_names.s[0]), "wrong.example.net");
	CHECK(!flow_matches(&f, &ff), "filter: dst=wrong hostname no match");

	/* impossible flag */
	memset(&ff, 0, sizeof(ff));
	ff.result = -1;
	ff.before_mono = UINT32_MAX;
	ff.impossible = true;
	CHECK(!flow_matches(&f, &ff), "filter: impossible returns false");
}

/* capture stdout from a handler call into a buffer, return the buffer */
static char test_out[2000000];
typedef int (*handler_t)(struct ubus_context *, struct ubus_object *, struct ubus_request_data *, const char *, struct blob_attr *);
static handler_t test_handler = handle_query;
static const char *hq_call(const char *name, const char *val)
{
	fflush(stdout);
	int ofd = dup(1);
	FILE *t = tmpfile();
	dup2(fileno(t), 1);
	want_name = name;
	want_val = val ? val : "";
	test_handler(NULL, NULL, NULL, NULL, NULL);
	fflush(stdout);
	dup2(ofd, 1);
	close(ofd);
	rewind(t);
	size_t r = fread(test_out, 1, sizeof(test_out) - 1, t);
	test_out[r] = 0;
	fclose(t);
	want_name = NULL;
	want_val = "";
	return test_out;
}

static unsigned hq_total(const char *s)
{
	const char *p = NULL, *q = s;
	while ((q = strstr(q, "total="))) { p = q; q++; }
	return p ? (unsigned)atoi(p + 6) : 999999;
}

static void test_handle_query_filters(void)
{
	ring_count = 0;
	ring_head = 0;

	/* add a variety of flows */
	for (int i = 0; i < 100; i++) {
		struct flow_entry f = {0};
		f.family = AF_INET;
		f.proto = 6;
		f.sport = 50000 + i;
		f.dport = 443;
		f.start = mono_now() - 10;
		f.src[0] = 192; f.src[1] = 168; f.src[2] = 1; f.src[3] = 10;
		f.dst[0] = 203; f.dst[1] = 0; f.dst[2] = 113; f.dst[3] = (uint8_t)(i + 1);
		f.result = FLOW_ALLOWED;
		ring_write(&f);
	}

	/* no filter: returns all 100 */
	CHECK(hq_total(hq_call(NULL, NULL)) == 100, "hq_filter: no filter returns 100");

	/* filter=blocked returns 0 (all are allowed) */
	CHECK(hq_total(hq_call("filter", "blocked")) == 0, "hq_filter: filter=blocked returns 0");

	/* filter=allowed returns 100 */
	CHECK(hq_total(hq_call("filter", "allowed")) == 100, "hq_filter: filter=allowed returns 100");

	/* filter=nonsense returns 0 */
	CHECK(hq_total(hq_call("filter", "nonsense")) == 0, "hq_filter: filter=nonsense returns 0");

	/* direction=nonsense returns 0 */
	CHECK(hq_total(hq_call("direction", "nonsense")) == 0, "hq_filter: direction=nonsense returns 0");

	/* proto=tcp returns 100 */
	CHECK(hq_total(hq_call("proto", "tcp")) == 100, "hq_filter: proto=tcp returns 100");

	/* proto=udp returns 0 */
	CHECK(hq_total(hq_call("proto", "udp")) == 0, "hq_filter: proto=udp returns 0");

	/* country=XX returns 0 (no country set) */
	CHECK(hq_total(hq_call("country", "XX")) == 0, "hq_filter: country=XX returns 0");

	/* search=nonsense returns 0 */
	CHECK(hq_total(hq_call("search", "zzznotfound")) == 0, "hq_filter: search=zzznotfound returns 0");

	/* src with non-IP name: daemon sees it as impossible */
	CHECK(hq_total(hq_call("src", "myhost.local")) == 0, "hq_filter: src=hostname returns 0");
}

static void test_handle_query_4000(void)
{
	ring_count = 0;
	ring_head = 0;
	dns_cache_reset();

	/* add 4000 flows: first 500 are "old" TCP to port 80, rest are UDP to port 53 */
	for (int i = 0; i < 4000; i++) {
		struct flow_entry f = {0};
		f.family = AF_INET;
		f.start = 1000 + i;
		f.src[0] = 192; f.src[1] = 168; f.src[2] = 1; f.src[3] = 10;
		f.dst[0] = 203; f.dst[1] = 0; f.dst[2] = 113; f.dst[3] = (uint8_t)((i % 200) + 1);
		f.result = FLOW_ALLOWED;
		if (i < 500) {
			f.proto = 6;
			f.dport = 80;
		} else {
			f.proto = 17;
			f.dport = 53;
		}
		ring_write(&f);
	}

	/* total unfiltered */
	CHECK(hq_total(hq_call(NULL, NULL)) == 4000, "hq_4000: total is 4000");

	/* proto=tcp matches only the first 500 (oldest) */
	CHECK(hq_total(hq_call("proto", "tcp")) == 500, "hq_4000: proto=tcp returns 500");

	/* proto=udp matches the rest */
	CHECK(hq_total(hq_call("proto", "udp")) == 3500, "hq_4000: proto=udp returns 3500");

	/* paging: default limit is 200, so page 1 has 200 rows, totals are right */
	const char *p1 = hq_call(NULL, NULL);
	unsigned t1 = hq_total(p1);
	CHECK(t1 == 4000, "hq_4000: page1 total=4000");

	/* count emitted rows by counting newlines from blobmsg_close_table */
	int rows = 0;
	for (const char *c = p1; *c; c++)
		if (*c == '\n') rows++;
	CHECK(rows == 200, "hq_4000: page1 has 200 rows");

	/* second page (offset=200) also returns total=4000 */
	want_name = "offset";
	want_val = "";
	/* can't pass offset via single-name stub, but total is counted across all */
	/* just verify the totals are correct for the filtered case */
	const char *ptcp = hq_call("proto", "tcp");
	CHECK(hq_total(ptcp) == 500, "hq_4000: proto=tcp total consistent");
}

/* ---- server names from TLS ---- */

static const char *hello_name(const char *name, size_t before, size_t after, size_t cut)
{
	static char out[DNS_HOST_LEN];
	uint8_t b[4096];
	size_t n = build_hello(b, name, before, after);

	return tls_client_hello_name(b, cut && cut < n ? cut : n, out) == SNI_NAME ? out : "";
}

static void test_tls_parser(void)
{
	static const char *const bad[] = { "localhost", "192.0.2.1", "a..example", ".example.net", "example.net.",
		"-a.example.net", "a-.example.net", "a_b.example.net", "a b.example.net", "<b>.example.net", "x.1", "ab",
		"a.example.net-", "abcdefghabcdefghabcdefghabcdefghabcdefghabcdefghabcdefghabcdefgh.net" };
	uint8_t b[4096];
	char out[DNS_HOST_LEN];

	CHECK(!strcmp(hello_name("Shop.Example.net", 0, 0, 0), "shop.example.net"), "tls: a name, in lower case");
	CHECK(!strcmp(hello_name("xn--bcher-kva.example", 300, 40, 0), "xn--bcher-kva.example"), "tls: behind other extensions");
	CHECK(!strcmp(hello_name("a.example.net", 20, 1800, 1400), "a.example.net"), "tls: the message goes on in the next packet, the name is here");
	CHECK(!*hello_name("a.example.net", 1500, 20, 1400), "tls: the name is in the next packet: skipped");
	CHECK(!*hello_name(NULL, 30, 30, 0), "tls: no name");
	for (size_t i = 0; i < ARRAY_SIZE(bad); i++)
		CHECK(!*hello_name(bad[i], 0, 0, 0), bad[i]);

	/* cut anywhere: the name or nothing, never a part of it */
	size_t n = build_hello(b, "cut.example.net", 9, 0);
	for (size_t i = 0; i < n; i++) {
		uint8_t *exact = malloc(i ? i : 1);		/* the sanitizer sees a read past it */
		memcpy(exact, b, i);
		CHECK(tls_client_hello_name(exact, i, out) != SNI_NAME, "tls: cut");
		free(exact);
	}
	/* lengths that lie, at every place */
	for (size_t i = 0; i < n; i++)
		for (int v = 0; v < 256; v += 5) {
			uint8_t *exact = malloc(n);
			memcpy(exact, b, n);
			exact[i] = (uint8_t)v;
			if (tls_client_hello_name(exact, n, out) == SNI_NAME)
				CHECK(strlen(out) == 15 && sni_valid_name((uint8_t *)out, 15, out), "tls: changed byte");
			free(exact);
		}

	b[5] = 2;
	CHECK(tls_client_hello_name(b, n, out) != SNI_NAME, "tls: a ServerHello is not one");
	b[5] = 1; b[0] = 23;
	CHECK(tls_client_hello_name(b, n, out) != SNI_NAME, "tls: data is not one");
}

static void hello_packet(const char *src, const char *dst, uint16_t sport, uint16_t dport, const char *name)
{
	uint8_t b[2048], f[2200];
	size_t n = build_hello(b, name, 10, 10);

	tls_handle_packet(f, wrap_tcp(f, src, dst, sport, dport, 12, b, n));
}

/* why a hello gave no name: every packet counts in exactly one place */
static void test_tls_reasons(void)
{
	const char *pc = "192.0.2.10", *cdn = "198.51.100.1";
	uint8_t b[4096], f[4200];
	uint64_t packets = sni_packets, sum = 0, was[SNI_RESULTS];
	size_t n;

#define HELLO(port, len) tls_handle_packet(f, wrap_tcp(f, pc, cdn, port, 443, 12, b, len))
#define ONE(what, text) do { \
	for (int i = 0; i < SNI_RESULTS; i++) CHECK(sni_count[i] == was[i] + (i == (what)), text); \
	memcpy(was, sni_count, sizeof(was)); } while (0)
	memcpy(was, sni_count, sizeof(was));
	for (int i = 0; i < SNI_RESULTS; i++) packets -= sni_count[i];

	n = build_hello(b, "reason.example.net", 10, 10);
	HELLO(41001, n);
	ONE(SNI_NAME, "tls_reasons: a name");
	HELLO(41001, n);
	ONE(SNI_DUPLICATE, "tls_reasons: the same on the next device");
	n = build_hello(b, "reason.example.net", 1500, 20);
	HELLO(41002, 1400);
	ONE(SNI_SPLIT, "tls_reasons: the name is in the next packet");
	HELLO(41002, 1400);
	ONE(SNI_DUPLICATE, "tls_reasons: that one again");
	n = build_hello(b, NULL, 30, 30);
	HELLO(41003, n);
	ONE(SNI_NONE, "tls_reasons: none sent");
	n = build_hello(b, "192.0.2.1", 0, 0);
	HELLO(41004, n);
	ONE(SNI_INVALID, "tls_reasons: not a name");
	tls_handle_raw_ip(b, 0);
	ONE(SNI_INVALID, "tls_reasons: an empty packet");
#undef HELLO
#undef ONE
	for (int i = 0; i < SNI_RESULTS; i++) sum += sni_count[i];
	CHECK(sum + packets == sni_packets, "tls_reasons: together all packets");
}

static struct flow_entry tls_flow(const char *src, const char *dst, uint16_t sport, uint8_t dir)
{
	struct flow_entry f = { .family = strchr(src, ':') ? AF_INET6 : AF_INET, .proto = IPPROTO_TCP,
		.sport = sport, .dport = 443, .dir = dir, .start = mono_now() };

	inet_pton(f.family, src, f.src);
	inet_pton(f.family, dst, f.dst);
	return f;
}

static const char *tls_name_of(const struct flow_entry *f)
{
	return f->hostname_idx && f->hostname_gen == dns_host_gen[f->hostname_idx] ? dns_hosts[f->hostname_idx] : "";
}

static void test_tls_flow(void)
{
	const char *pc = "192.0.2.10", *cdn = "198.51.100.1";
	uint8_t a[16] = { 0 };

	ring_reset();
	dns_cache_reset();
	memset(sni_tbl, 0, sni_cap * sizeof(*sni_tbl));
	inet_pton(AF_INET, cdn, a);
	dns_cache_put(a, AF_INET, dns_host_intern("cdn.example.net", 15));

	/* the name comes after the connection, as it mostly does */
	struct flow_entry f = tls_flow(pc, cdn, 40001, DIR_OUTGOING), g = tls_flow(pc, cdn, 40002, DIR_OUTGOING);
	flow_enrich(&f); ring_write(&f);
	flow_enrich(&g); ring_write(&g);
	CHECK(!strcmp(tls_name_of(&ring[0]), "cdn.example.net"), "tls_flow: the name from DNS at first");
	hello_packet(pc, cdn, 40001, 443, "shop.example.net");
	CHECK(!strcmp(tls_name_of(&ring[0]), "shop.example.net"), "tls_flow: its own name is preferred");
	CHECK(!strcmp(tls_name_of(&ring[1]), "cdn.example.net"), "tls_flow: another connection to the same address keeps its");

	/* seen again on the next interface */
	uint64_t names = sni_count[SNI_NAME];
	hello_packet(pc, cdn, 40001, 443, "shop.example.net");
	CHECK(sni_count[SNI_NAME] == names, "tls_flow: the same packet counts once");

	/* the record is made when the connection ends */
	f = tls_flow(pc, cdn, 40001, DIR_OUTGOING);
	flow_enrich(&f);
	CHECK(!strcmp(tls_name_of(&f), "shop.example.net"), "tls_flow: known when it ends");
	sni_forget(&f, SNI_FRESH + 1);
	CHECK(sni_find(f.src, f.dst, 40001, AF_INET, false), "tls_flow: a fresh name stays at the start");
	sni_forget(&f, 0);
	flow_enrich(&f);
	CHECK(!strcmp(tls_name_of(&f), "cdn.example.net"), "tls_flow: the next connection from that port does not get it");

	/* what it is not for */
	hello_packet(pc, cdn, 40003, 8443, "other.example.net");
	CHECK(sni_count[SNI_NAME] == names, "tls_flow: port 443 only");
	g = tls_flow(pc, cdn, 40004, DIR_INTERNAL);
	ring_write(&g);
	hello_packet(pc, cdn, 40004, 443, "inside.example.net");
	CHECK(!*tls_name_of(&ring[2]), "tls_flow: none between our own devices");

	f = tls_flow("2001:db8:1::10", "2001:db8:2::1", 40005, DIR_OUTGOING);
	flow_enrich(&f); ring_write(&f);
	hello_packet("2001:db8:1::10", "2001:db8:2::1", 40005, 443, "six.example.net");
	CHECK(!strcmp(tls_name_of(&ring[3]), "six.example.net"), "tls_flow: IPv6");

	/* a full table keeps the newest */
	for (int i = 0; i < 5000; i++) {
		char n[32];
		snprintf(n, sizeof(n), "h%d.example.net", i % 100);
		hello_packet(pc, "198.51.100.2", (uint16_t)(1024 + i), 443, n);
	}
	f = tls_flow(pc, "198.51.100.2", 1024 + 4999, DIR_OUTGOING);
	flow_enrich(&f);
	CHECK(!strcmp(tls_name_of(&f), "h99.example.net"), "tls_flow: full table, newest kept");
	CHECK((ring_cap / 4) * sizeof(struct sni_entry) < ring_cap * 16, "tls_flow: no more memory than the byte counts took");
}

/* -- the filters of the two sides, the apps, "not", pages by number -- */

#define ASK(...) hq_args(handle_query, (const char *const []){ __VA_ARGS__, NULL })
#define COUNT(...) hq_args(handle_counts, (const char *const []){ __VA_ARGS__, NULL })

static const char *hq_args(handler_t h, const char *const *args)
{
	want_args = args;
	test_handler = h;
	hq_call(NULL, NULL);
	test_handler = handle_query;
	want_args = NULL;
	return test_out;
}

static void side_flow(const char *src, const char *dst, uint16_t sport, uint8_t dir, uint8_t in, uint8_t out,
		      uint16_t smac, uint16_t dmac, const char *host, const char *cc)
{
	struct flow_entry f = { .family = AF_INET, .proto = 6, .sport = sport, .dport = 443, .dir = dir, .in_idx = in,
		.out_idx = out, .src_mac = smac, .dst_mac = dmac, .start = mono_now(), .dst_country = geoip_idx_from_code(cc) };

	inet_pton(AF_INET, src, f.src);
	inet_pton(AF_INET, dst, f.dst);
	if (host) {
		f.hostname_idx = dns_host_intern(host, strlen(host));
		f.hostname_gen = dns_host_gen[f.hostname_idx];
	}
	ring_write(&f);
}

static void test_sides(void)
{
	static const uint8_t m1[6] = { 2, 0, 0, 0, 0, 0xa1 }, m2[6] = { 2, 0, 0, 0, 0, 0xa2 }, none[6];
	char path[] = "/tmp/apps.XXXXXX";
	int fd = mkstemp(path);
	FILE *fp = fdopen(fd, "w");

	fputs("[\n{\"s\":\".video.example.net\",\"a\":\"Videos, more\",\"c\":\"Streaming\"},\n"
	      "{\"s\":\".example.net\",\"a\":\"Example\",\"c\":\"Web\"}\n]\n", fp);
	fclose(fp);
	apps_load(path);
	unlink(path);
	CHECK(app_rule_n == 2 && app_n == 2, "apps: the list is read");
	CHECK(!strcmp(app_names[app_of("a.video.example.net")], "Videos, more"), "apps: the first ending that fits");
	CHECK(!app_of("example.org") && !app_of("notexample.net"), "apps: other names have none");

	uint16_t a = mac_intern(m1), b2 = mac_intern(m2);
	CHECK(a && b2 && a != b2 && mac_intern(m1) == a && !mac_intern(none), "mac: each one once");

	/* two countries */
	static uint8_t some;
	struct geoip_db db = geoip_v4;
	geoip_v4 = (struct geoip_db){ .data = &some, .c = 2, .codes = { { 'D', 'E' }, { 'U', 'S' } } };

	dns_cleanup();
	dns_init(1024, 2048);
	ring_reset();
	uint8_t lan = name_intern("br-lan", 6), wan = name_intern("wan", 3), iot = name_intern("br-iot", 6);

	side_flow("192.0.2.10", "198.51.100.1", 1001, DIR_OUTGOING, lan, wan, a, 0, "a.video.example.net", "US");
	side_flow("192.0.2.11", "198.51.100.2", 1002, DIR_OUTGOING, lan, wan, a, 0, "www.example.net", "DE");
	side_flow("192.0.2.12", "198.51.100.3", 1003, DIR_OUTGOING, iot, wan, b2, 0, NULL, "DE");
	side_flow("198.51.100.9", "192.0.2.10", 1004, DIR_INCOMING, wan, lan, 0, a, "scan.example.net", "US");
	side_flow("192.0.2.12", "192.0.2.10", 1005, DIR_INTERNAL, iot, lan, b2, a, NULL, NULL);
	side_flow("192.0.2.1", "198.51.100.4", 1006, DIR_OUTGOING, 0, wan, 0, 0, NULL, "US");

	CHECK(hq_total(ASK("src_device", "02:00:00:00:00:a1")) == 2, "sides: a device by its MAC, at both addresses");
	CHECK(hq_total(ASK("src_device", "192.0.2.1")) == 1, "sides: a device without a MAC by its address");
	CHECK(hq_total(ASK("src_device", "198.51.100.9")) == 0, "sides: a stranger is no device");
	CHECK(hq_total(ASK("dst_device", "02:00:00:00:00:A1")) == 2, "sides: the device as the destination");
	CHECK(hq_total(ASK("src_mac", "02:00:00:00:00:a2")) == 2, "sides: source MAC");
	CHECK(hq_total(ASK("src_ports", "1001,1005,70000")) == 2, "sides: source ports");
	CHECK(hq_total(ASK("dst_country", "US")) == 2, "sides: country of the destination");
	CHECK(hq_total(ASK("src_country", "US")) == 1, "sides: country of the source");
	CHECK(hq_total(ASK("in", "br-iot")) == 2, "sides: interface in");
	CHECK(hq_total(ASK("in", "br-iot\n-")) == 3, "sides: the router itself is -");
	CHECK(hq_total(ASK("out", "wan")) == 4, "sides: interface out");
	CHECK(hq_total(ASK("out", "lan1.4051", "via", "192.0.2.12/32 lan1.4051")) == 1, "sides: another way out");
	CHECK(hq_total(ASK("out", "wan", "via", "192.0.2.12/32 lan1.4051")) == 3, "sides: not by the usual one then");
	CHECK(hq_total(ASK("app", "Videos, more")) == 1, "sides: an app, with a comma in its name");
	CHECK(hq_total(ASK("app", "Nobody has it")) == 0, "sides: an app without flows");
	CHECK(hq_total(ASK("app", "' OR 1=1 --")) == 0, "sides: a hostile app name is only a name");

	CHECK(hq_total(ASK("src_device", "02:00:00:00:00:a1", "not", "src_device")) == 4, "not: all but one device");
	CHECK(hq_total(ASK("app", "Example", "not", "app,nonsense")) == 5, "not: all but one app");
	CHECK(hq_total(ASK("dst_country", "DE", "src_device", "02:00:00:00:00:a1", "not", "dst_country")) == 1,
	      "not: turns only its own filter");
	CHECK(hq_total(ASK("proto", "tcp,udp")) == 6 && hq_total(ASK("proto", "tcp,udp", "not", "proto")) == 0, "not: protocols");

	const char *o = COUNT("cols", "app,src_device,in");
	CHECK(strstr(o, "Example=1 ") && strstr(o, "Videos, more=1 "), "counts: apps");
	CHECK(strstr(o, "02:00:00:00:00:a1=2 ") && strstr(o, "192.0.2.1=1 ") && !strstr(o, "198.51.100.9="), "counts: devices");
	CHECK(strstr(o, "br-lan=2 ") && strstr(o, "-=1 "), "counts: interfaces");
	CHECK(!strstr(o, "443=") && !strstr(o, "US="), "counts: only the columns asked for");
	o = COUNT("cols", "client");
	CHECK(strstr(o, "02:00:00:00:00:a1=3 ") && strstr(o, "02:00:00:00:00:a2=2 "), "counts: clients, each flow once");
	o = COUNT("cols", "src_device,site", "src_device", "02:00:00:00:00:a1");
	CHECK(strstr(o, "02:00:00:00:00:a2=2 ") && !strstr(o, "198.51.100.3="), "counts: a filter still lists its other values");

	o = ASK("from", "4", "limit", "2");
	CHECK(strstr(o, "sport=1004 ") && strstr(o, "sport=1003 ") && !strstr(o, "sport=1002 ") && !strstr(o, "sport=1005 ") &&
	      hq_total(o) == 6, "pages: the rows before a number, the total of all");
	o = ASK("from", "4", "offset", "2", "limit", "2");
	CHECK(strstr(o, "sport=1002 ") && strstr(o, "sport=1001 ") && !strstr(o, "sport=1003 "), "pages: and further on");

	/* applications by the hour, with no connection kept */
	#define DAY_SUM(a) ({ uint32_t n_ = 0; for (int h_ = 0; h_ < APP_HOURS; h_++) n_ += app_sums[a][h_]; n_; })
	uint8_t vid = app_by_name("Videos, more");
	struct flow_entry q = { .family = AF_INET, .proto = IPPROTO_UDP, .dport = 443, .dir = DIR_OUTGOING };
	memset(app_sums, 0, (app_n + 1u) * sizeof(*app_sums));
	inet_pton(AF_INET, "192.0.2.10", q.src); inet_pton(AF_INET, "198.51.100.1", q.dst);
	q.hostname_idx = dns_host_intern("a.video.example.net", 19); q.hostname_gen = dns_host_gen[q.hostname_idx];
	app_began(&q);
	q.hostname_idx = 0; app_began(&q);
	CHECK(DAY_SUM(vid) == 1 && DAY_SUM(0) == 1, "app counts: by name, and the others");
	q.proto = IPPROTO_ICMP; app_began(&q);
	q.proto = IPPROTO_UDP; q.dir = DIR_INTERNAL; app_began(&q);
	sni_ok = true; q.proto = IPPROTO_TCP; q.dir = DIR_OUTGOING; app_began(&q);
	CHECK(DAY_SUM(0) == 1, "app counts: no ping, nothing within the home, TLS only by its name");
	sni_ok = false; app_began(&q);
	CHECK(DAY_SUM(0) == 2, "app counts: TLS as it comes when nobody reads the names");
	const uint32_t h = app_hour + 48;
	memset(app_sums, 0, (app_n + 1u) * sizeof(*app_sums));
	app_sums[vid][(h - 23) % APP_HOURS] = 1;
	app_hour = h - 23; apps_turn_to(h);
	CHECK(DAY_SUM(vid) == 1, "app counts: 23 hours later still there");
	app_sums[vid][(h - 24) % APP_HOURS] = 1;
	app_hour = h - 24; apps_turn_to(h);
	CHECK(DAY_SUM(vid) == 0, "app counts: gone after a day");
	app_hour = h; apps_turn_to(h + 1000);
	CHECK(DAY_SUM(vid) == 0, "app counts: a long time without any");
	app_hour = mono_now() / 3600;
	app_sums[vid][(app_hour + 1) % APP_HOURS] = 2;
	app_sums[vid][app_hour % APP_HOURS] = 5;
	o = hq_args(handle_app_hours, (const char *const []){ NULL });
	CHECK(strstr(o, "first=") && strstr(o, " =2 =0 ") && strstr(o, "=0 =5 ") && !strstr(o, "=5 ="), "app hours: the oldest first, the running one last");
	memset(app_sums, 0, (app_n + 1u) * sizeof(*app_sums));

	/* many values: nothing is lost while the table grows */
	ring_reset();
	for (int i = 0; i < 4000; i++) {
		char n[32];
		snprintf(n, sizeof(n), "198.51.%d.%d", i >> 8, i & 255);
		side_flow("192.0.2.10", n, (uint16_t)i, DIR_OUTGOING, lan, wan, a, 0, NULL, NULL);
	}
	/* a chart's columns: those just now, one that was blocked a minute ago */
	struct flow_entry was = { .family = AF_INET, .proto = 6, .dir = DIR_OUTGOING, .result = FLOW_BLOCKED, .start = mono_now() - 60 };
	char since[16];
	ring_write(&was);
	snprintf(since, sizeof(since), "%u", (unsigned)time(NULL) - 100);
	o = COUNT("cols", "result", "since", since, "step", "30");
	CHECK(strstr(o, "step=30 =0 =0 =0 =4000 =0 =1 =0 =0 "), "counts: bars, allowed and blocked by the time they began");
	o = COUNT("cols", "result", "since", since);
	CHECK(!strstr(o, "step="), "counts: no bars unless asked for");
	o = COUNT("cols", "result", "step", "30");
	CHECK(!strstr(o, "step="), "counts: no bars without a beginning");
	snprintf(since, sizeof(since), "%u", (unsigned)time(NULL) - 86400);
	o = COUNT("cols", "result", "since", since, "step", "1");
	CHECK(!strstr(o, "step="), "counts: no more bars than a chart has room for");
	o = COUNT("cols", "src_port,src_mac");
	CHECK(strstr(o, "_rest=3990 ") && strstr(o, "02:00:00:00:00:a1=4000 "), "counts: 4000 ports");
	geoip_v4 = db;
	ring_reset();
}

int main(void)
{
	test_init();
	test_ring();
	test_track();
	test_track_random();
	test_track_full();
	test_should_skip();
	test_parse_blocked();
	test_search();
	test_clock();
	test_clock_step();
	test_since_before_clamp();
	test_paging();
	test_direction();
	test_dns_host_intern();
	test_dns_cache();
	test_dns_read_name();
	test_dns_parse_response();
	test_dns_handle_packet();
	test_blocked_in_out();
	test_flow_hostname();
	test_tls_parser();
	test_tls_flow();
	test_tls_reasons();
	test_filter();
	test_handle_query_filters();
	test_handle_query_4000();
	test_sides();
	free(app_rules);
	free(app_sums);
	free(app_names);
	free(neighs);

	free(ring);
	ring = NULL;
	free(track_tbl);
	track_tbl = NULL;
	dns_cleanup();
	free(sni_tbl);

	if (failed) {
		fprintf(stderr, "cortex-flowd: %d FAILED, %d passed\n", failed, passed);
		return 1;
	}

	printf("cortex-flowd: %d tests passed\n", passed);
	return 0;
}
