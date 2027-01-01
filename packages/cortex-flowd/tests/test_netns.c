/*
 * End-to-end test in a network namespace: real conntrack events over
 * netlink, real TCP/UDP/ICMP flows over a veth pair, and blocked-packet
 * log lines fed from a file (the kernel's nf_log is not available in a
 * user namespace).
 *
 * Run inside:  unshare -Urn -- sh tests/run_netns.sh
 */

#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <poll.h>
#include <sys/wait.h>

#define main cortex_flowd_main
#include "../src/cortex-flowd.c"
#undef main

static int passed, failed;

#define CHECK(cond, name) do { \
	if (cond) { passed++; } \
	else { failed++; fprintf(stderr, "FAIL: %s (line %d)\n", name, __LINE__); } \
} while (0)

static void drain_ct_events(int timeout_ms)
{
	if (!ct_nl) return;
	int fd = mnl_socket_get_fd(ct_nl);
	struct pollfd pfd = { .fd = fd, .events = POLLIN };

	while (poll(&pfd, 1, timeout_ms) > 0) {
		char buf[MNL_SOCKET_BUFFER_SIZE];
		ssize_t ret = mnl_socket_recvfrom(ct_nl, buf, sizeof(buf));
		if (ret > 0)
			mnl_cb_run(buf, ret, 0, 0, ct_data_cb, NULL);
		else
			break;
		timeout_ms = 100;
	}
}

static const struct flow_entry *find_flow(uint16_t dport, uint8_t proto)
{
	for (uint32_t i = 0; i < ring_count; i++) {
		uint32_t idx = (ring_head - 1 - i) & ring_mask;
		if (ring[idx].dport == dport && ring[idx].proto == proto)
			return &ring[idx];
	}
	return NULL;
}

int main(void)
{
	ring_cap = 4096;
	ring_mask = ring_cap - 1;
	ring = calloc(ring_cap, sizeof(*ring));
	assert(ring);
	track_cap = ring_cap;
	track_mask = track_cap - 1;
	track_tbl = calloc(track_cap, sizeof(*track_tbl));
	assert(track_tbl);

	ring_start_time = mono_now();
	record_mode = MODE_ALL;

	/* Open real conntrack netlink */
	if (ct_open() < 0) {
		fprintf(stderr, "netns: conntrack open failed: %s\n", strerror(errno));
		fprintf(stderr, "netns: skip (no conntrack in this namespace)\n");
		free(ring);
		free(track_tbl);
		return 77;
	}

	CHECK(ct_ok, "netns: conntrack opened");

	/* ---- Test 1: TCP flow via socat ---- */
	pid_t srv = fork();
	if (srv == 0) {
		execlp("socat", "socat", "TCP-LISTEN:7777,bind=192.0.2.2,reuseaddr",
		       "SYSTEM:'echo ok'", NULL);
		_exit(1);
	}
	usleep(200000);

	pid_t cli = fork();
	if (cli == 0) {
		execlp("socat", "socat", "-",
		       "TCP:192.0.2.2:7777,connect-timeout=2", NULL);
		_exit(1);
	}

	int status;
	waitpid(cli, &status, 0);
	waitpid(srv, &status, 0);
	usleep(200000);

	drain_ct_events(500);

	const struct flow_entry *tcp = find_flow(7777, 6);
	CHECK(tcp != NULL, "netns: TCP flow to port 7777 recorded");
	if (tcp) {
		CHECK(tcp->family == AF_INET, "netns: TCP flow is IPv4");
		CHECK(tcp->result == FLOW_ALLOWED, "netns: TCP flow is allowed");
	}

	/* ---- Test 2: UDP flow via socat ---- */
	srv = fork();
	if (srv == 0) {
		execlp("socat", "socat", "UDP-LISTEN:8888,bind=192.0.2.2",
		       "SYSTEM:'cat'", NULL);
		_exit(1);
	}
	usleep(200000);

	cli = fork();
	if (cli == 0) {
		/* sends by itself: stdin may be /dev/null */
		execlp("socat", "socat", "SYSTEM:echo hello; sleep 1",
		       "UDP:192.0.2.2:8888", NULL);
		_exit(1);
	}
	usleep(500000);
	kill(cli, SIGTERM);
	kill(srv, SIGTERM);
	waitpid(cli, &status, 0);
	waitpid(srv, &status, 0);
	usleep(200000);

	drain_ct_events(500);

	const struct flow_entry *udp = find_flow(8888, 17);
	CHECK(udp != NULL, "netns: UDP flow to port 8888 recorded");
	if (udp) {
		CHECK(udp->family == AF_INET, "netns: UDP flow is IPv4");
	}

	/* ---- Test 3: ICMP via ping ---- */
	pid_t pinger = fork();
	if (pinger == 0) {
		execlp("ping", "ping", "-c", "1", "-W", "1", "192.0.2.2", NULL);
		_exit(1);
	}
	waitpid(pinger, &status, 0);
	usleep(200000);

	drain_ct_events(500);

	const struct flow_entry *icmp = find_flow(0, 1);
	CHECK(icmp != NULL, "netns: ICMP flow recorded");
	if (icmp) {
		CHECK(icmp->family == AF_INET, "netns: ICMP is IPv4");
	}

	/* ---- Test 4: Blocked flow from fake kmsg ---- */
	parse_blocked_line("drop wan in: IN=veth0 OUT= "
		"SRC=203.0.113.99 DST=192.0.2.1 "
		"LEN=60 PROTO=TCP SPT=54321 DPT=9999");

	const struct flow_entry *blk = find_flow(9999, 6);
	CHECK(blk != NULL, "netns: blocked flow parsed from kmsg line");
	if (blk) {
		CHECK(blk->result == FLOW_BLOCKED, "netns: blocked flow is blocked");
	}

	/* ---- Test 5: Noise filter (DNS not recorded) ---- */
	uint32_t count_before = ring_count;
	parse_blocked_line("drop wan in: IN=veth0 OUT= "
		"SRC=203.0.113.1 DST=192.0.2.1 "
		"PROTO=UDP SPT=12345 DPT=53");
	CHECK(ring_count == count_before, "netns: DNS blocked not recorded");

	/* ---- Test 6: conntrack dump ---- */
	uint32_t count_pre_dump = ring_count;
	ct_dump();
	CHECK(ring_count >= count_pre_dump, "netns: dump does not lose entries");

	/* ---- Test 7: our own networks, from the kernel's routes ---- */
	static const struct { const char *src, *dst; enum flow_dir dir; const char *what; } D[] = {
		{ "192.0.2.50", "198.51.100.10", DIR_OUTGOING, "LAN to the internet" },
		{ "198.51.100.10", "192.0.2.50", DIR_INCOMING, "internet to the LAN" },
		{ "192.0.2.50", "192.0.2.60", DIR_INTERNAL, "LAN to LAN" },
		{ "198.51.100.10", "203.0.113.254", DIR_INCOMING, "internet to the router's WAN address" },
		{ "192.0.2.50", "203.0.113.5", DIR_OUTGOING, "a neighbour on the WAN's network is not ours" },
		{ "198.51.100.77", "198.51.100.10", DIR_OUTGOING, "the passthrough's IPv4 address, out" },
		{ "198.51.100.10", "198.51.100.77", DIR_INCOMING, "the passthrough's IPv4 address, in" },
		{ "198.51.100.10", "198.51.100.78", DIR_ANY, "the address beside it is not ours" },
		{ "2001:db8:7b:1e::99", "2001:db8:f00::11", DIR_OUTGOING, "the passthrough's IPv6 prefix, out" },
		{ "2001:db8:f00::11", "2001:db8:7b:1e::99", DIR_INCOMING, "the passthrough's IPv6 prefix, in" },
		{ "2001:db8:f00::11", "2001:db8:7b:1f::99", DIR_ANY, "the prefix beside it is not ours" },
	};
	own_read = false;
	for (size_t i = 0; i < ARRAY_SIZE(D); i++) {
		struct flow_entry f = { .family = strchr(D[i].src, ':') ? AF_INET6 : AF_INET, .proto = 6 };
		inet_pton(f.family, D[i].src, f.src);
		inet_pton(f.family, D[i].dst, f.dst);
		flow_enrich(&f);
		CHECK(f.dir == D[i].dir, D[i].what);
		CHECK(remote_is_src(&f) == (D[i].dir == DIR_INCOMING), D[i].what);
	}

	ct_close();
	free(ring);
	free(track_tbl);

	if (failed) {
		fprintf(stderr, "netns: %d FAILED, %d passed\n", failed, passed);
		return 1;
	}

	printf("netns: %d tests passed\n", passed);
	return 0;
}
