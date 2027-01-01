/*
 * DNS capture test in a network namespace: sends crafted DNS response
 * packets through plain Ethernet, 802.1Q VLAN and PPPoE, verifying
 * cortex-flowd's AF_PACKET sniffer receives and parses each one.
 *
 * Run inside:  unshare -Urn -- sh tests/run_dns_netns.sh
 */

#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <poll.h>
#include <sys/wait.h>
#include <sys/ioctl.h>
#include <net/if.h>
#include <linux/if_tun.h>
#include <fcntl.h>

#define main cortex_flowd_main
#include "../src/cortex-flowd.c"
#undef main
#include "tls_hello.h"

static int passed, failed;

#define CHECK(cond, name) do { \
	if (cond) { passed++; } \
	else { failed++; fprintf(stderr, "FAIL: %s (line %d)\n", name, __LINE__); } \
} while (0)

static void drain_dns(int timeout_ms)
{
	if (dns_sock < 0) return;
	struct pollfd pfd = { .fd = dns_sock, .events = POLLIN };

	while (poll(&pfd, 1, timeout_ms) > 0) {
		uint8_t buf[2048];
		struct sockaddr_ll sll;
		struct iovec iov = { .iov_base = buf, .iov_len = sizeof(buf) };
		struct msghdr msg = {
			.msg_name = &sll,
			.msg_namelen = sizeof(sll),
			.msg_iov = &iov,
			.msg_iovlen = 1,
		};
		ssize_t n = recvmsg(dns_sock, &msg, MSG_DONTWAIT);
		if (n > 0) {
			dns_packets++;
			if (sll.sll_hatype == ARPHRD_ETHER || sll.sll_hatype == 772)
				dns_handle_packet(buf, (size_t)n);
			else
				dns_handle_raw_ip(buf, (size_t)n);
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

int main(void)
{
	setvbuf(stderr, NULL, _IONBF, 0);
	setvbuf(stdout, NULL, _IONBF, 0);

	ring_cap = 4096;
	ring_mask = ring_cap - 1;
	ring = calloc(ring_cap, sizeof(*ring));
	assert(ring);
	ring_start_time = mono_now();
	record_mode = MODE_BLOCKED;
	dns_init(256, 1024);

	int rc = dns_open();
	if (rc < 0) {
		fprintf(stderr, "dns_netns: dns_open failed: %s\n", strerror(errno));
		free(ring);
		return 77;
	}
	CHECK(dns_ok, "dns_netns: AF_PACKET socket opened");

	uint8_t dns_payload[512];
	uint8_t rdata_a[4];
	uint8_t frame[1500];
	uint8_t wrapped[1500];

	/* ---- Test 1: Plain Ethernet DNS response ---- */
	inet_pton(AF_INET, "198.51.100.80", rdata_a);
	size_t dns_len = build_dns_rsp(dns_payload, sizeof(dns_payload),
		"plain.example.net", DNS_TYPE_A, rdata_a, 4);
	CHECK(dns_len > 0, "dns_netns: plain DNS payload built");

	size_t frame_len = wrap_ipv4_udp(frame, sizeof(frame), dns_payload, dns_len);
	CHECK(frame_len > 0, "dns_netns: plain Ethernet frame built");

	rc = send_raw("veth0", frame, frame_len);
	CHECK(rc == 0, "dns_netns: plain frame sent");

	usleep(50000);
	drain_dns(500);

	uint8_t addr[16] = {0};
	inet_pton(AF_INET, "198.51.100.80", addr);
	uint16_t found = dns_cache_get(addr, AF_INET);
	CHECK(found > 0, "dns_netns: plain Ethernet DNS captured");
	if (found)
		CHECK(!strcmp(dns_hosts[found], "plain.example.net"),
			"dns_netns: plain hostname correct");

	/* ---- Test 2: 802.1Q VLAN DNS response ---- */
	memset(dns_cache, 0, dns_cache_cap * sizeof(*dns_cache));
	memset(dns_hosts, 0, dns_host_cap * DNS_HOST_LEN);
	memset(dns_host_gen, 0, dns_host_cap * sizeof(*dns_host_gen));
	memset(dns_host_age, 0, dns_host_cap * sizeof(*dns_host_age));
	dns_host_next = 1;
	dns_host_evict = 1;
	dns_age_counter = 0;

	inet_pton(AF_INET, "198.51.100.81", rdata_a);
	dns_len = build_dns_rsp(dns_payload, sizeof(dns_payload),
		"vlan.example.net", DNS_TYPE_A, rdata_a, 4);

	frame_len = wrap_ipv4_udp(frame, sizeof(frame), dns_payload, dns_len);
	size_t vlan_len = wrap_vlan(wrapped, sizeof(wrapped), frame, frame_len, 100);
	CHECK(vlan_len > 0, "dns_netns: VLAN frame built");

	rc = send_raw("veth0", wrapped, vlan_len);
	CHECK(rc == 0, "dns_netns: VLAN frame sent");

	usleep(50000);
	drain_dns(500);

	inet_pton(AF_INET, "198.51.100.81", addr);
	found = dns_cache_get(addr, AF_INET);
	CHECK(found > 0, "dns_netns: VLAN DNS captured");
	if (found)
		CHECK(!strcmp(dns_hosts[found], "vlan.example.net"),
			"dns_netns: VLAN hostname correct");

	/* ---- Test 3: PPPoE session DNS response ---- */
	memset(dns_cache, 0, dns_cache_cap * sizeof(*dns_cache));
	memset(dns_hosts, 0, dns_host_cap * DNS_HOST_LEN);
	memset(dns_host_gen, 0, dns_host_cap * sizeof(*dns_host_gen));
	memset(dns_host_age, 0, dns_host_cap * sizeof(*dns_host_age));
	dns_host_next = 1;
	dns_host_evict = 1;
	dns_age_counter = 0;

	inet_pton(AF_INET, "198.51.100.82", rdata_a);
	dns_len = build_dns_rsp(dns_payload, sizeof(dns_payload),
		"pppoe.example.net", DNS_TYPE_A, rdata_a, 4);

	frame_len = wrap_ipv4_udp(frame, sizeof(frame), dns_payload, dns_len);
	size_t pppoe_len = wrap_pppoe(wrapped, sizeof(wrapped), frame, frame_len);
	CHECK(pppoe_len > 0, "dns_netns: PPPoE frame built");

	rc = send_raw("veth0", wrapped, pppoe_len);
	CHECK(rc == 0, "dns_netns: PPPoE frame sent");

	usleep(50000);
	drain_dns(500);

	inet_pton(AF_INET, "198.51.100.82", addr);
	found = dns_cache_get(addr, AF_INET);
	CHECK(found > 0, "dns_netns: PPPoE DNS captured");
	if (found)
		CHECK(!strcmp(dns_hosts[found], "pppoe.example.net"),
			"dns_netns: PPPoE hostname correct");

	/* ---- Test 4: BPF filter with counters ---- */
	memset(dns_cache, 0, dns_cache_cap * sizeof(*dns_cache));
	memset(dns_hosts, 0, dns_host_cap * DNS_HOST_LEN);
	memset(dns_host_gen, 0, dns_host_cap * sizeof(*dns_host_gen));
	memset(dns_host_age, 0, dns_host_cap * sizeof(*dns_host_age));
	dns_host_next = 1;
	dns_host_evict = 1;
	dns_age_counter = 0;
	dns_packets = 0;

	{
		uint8_t non_dns[128];
		memset(non_dns, 0xff, 6);
		memset(non_dns + 6, 0, 6);
		non_dns[12] = 0x08; non_dns[13] = 0x00;
		memset(non_dns + 14, 0, 20);
		non_dns[14] = 0x45;
		uint16_t t = 20 + 8 + 4;
		non_dns[16] = (uint8_t)(t >> 8); non_dns[17] = (uint8_t)t;
		non_dns[22] = 64; non_dns[23] = 17;
		non_dns[26] = 192; non_dns[27] = 0; non_dns[28] = 2; non_dns[29] = 99;
		non_dns[30] = 192; non_dns[31] = 0; non_dns[32] = 2; non_dns[33] = 1;
		non_dns[34] = 0x00; non_dns[35] = 80; /* sport=80, not 53 */
		non_dns[36] = 0x10; non_dns[37] = 0x00;
		uint16_t ul = 8 + 4;
		non_dns[38] = (uint8_t)(ul >> 8); non_dns[39] = (uint8_t)ul;
		memset(non_dns + 42, 0xAA, 4);

		int raw_fd = socket(AF_PACKET, SOCK_RAW, 0);
		unsigned int ifidx = if_nametoindex("veth0");
		struct sockaddr_ll sa = {
			.sll_family = AF_PACKET,
			.sll_ifindex = (int)ifidx,
			.sll_halen = 6
		};
		for (int i = 0; i < 10000; i++)
			sendto(raw_fd, non_dns, 46, 0, (struct sockaddr *)&sa, sizeof(sa));

		/* now send 10 DNS of each kind: plain, VLAN, PPPoE */
		for (int i = 0; i < 10; i++) {
			char name[48];
			snprintf(name, sizeof(name), "bpf%d.example.net", i);
			uint8_t rda[4] = { 203, 0, 113, (uint8_t)(i + 1) };
			size_t dl = build_dns_rsp(dns_payload, sizeof(dns_payload),
				name, DNS_TYPE_A, rda, 4);
			frame_len = wrap_ipv4_udp(frame, sizeof(frame), dns_payload, dl);
			sendto(raw_fd, frame, frame_len, 0, (struct sockaddr *)&sa, sizeof(sa));

			size_t vl = wrap_vlan(wrapped, sizeof(wrapped), frame, frame_len, 200);
			sendto(raw_fd, wrapped, vl, 0, (struct sockaddr *)&sa, sizeof(sa));

			size_t pl = wrap_pppoe(wrapped, sizeof(wrapped), frame, frame_len);
			sendto(raw_fd, wrapped, pl, 0, (struct sockaddr *)&sa, sizeof(sa));
		}
		close(raw_fd);
	}

	usleep(100000);
	drain_dns(500);

	printf("bpf_filter: dns_packets=%llu (30 DNS sent, may see x2 on looped veth)\n",
		(unsigned long long)dns_packets);
	CHECK(dns_packets >= 25 && dns_packets <= 65,
		"bpf_filter: only DNS packets pass BPF filter");

	inet_pton(AF_INET, "203.0.113.1", addr);
	found = dns_cache_get(addr, AF_INET);
	CHECK(found > 0, "bpf_filter: DNS answers captured through filter");

	/* ---- Test 5: Hostname table full → LRU eviction ---- */
	memset(dns_cache, 0, dns_cache_cap * sizeof(*dns_cache));
	memset(dns_hosts, 0, dns_host_cap * DNS_HOST_LEN);
	memset(dns_host_gen, 0, dns_host_cap * sizeof(*dns_host_gen));
	memset(dns_host_age, 0, dns_host_cap * sizeof(*dns_host_age));
	dns_host_next = 1;
	dns_host_evict = 1;
	dns_age_counter = 0;

	for (uint16_t i = 1; i < dns_host_cap; i++) {
		char name[64];
		snprintf(name, sizeof(name), "h%d.example.net", i);
		uint16_t idx = dns_host_intern(name, strlen(name));
		CHECK(idx > 0, "dns_netns: intern during fill");
	}
	CHECK(dns_host_next >= dns_host_cap, "dns_netns: hostname table fills up");

	uint16_t evicted = dns_host_intern("overflow.example.net", 20);
	CHECK(evicted > 0, "dns_netns: LRU eviction returns valid idx");
	CHECK(!strcmp(dns_hosts[evicted], "overflow.example.net"),
		"dns_netns: evicted slot has new name");

	/* ---- Test 6: PPP interface (tun with ARPHRD_PPP) ---- */
	memset(dns_cache, 0, dns_cache_cap * sizeof(*dns_cache));
	memset(dns_hosts, 0, dns_host_cap * DNS_HOST_LEN);
	memset(dns_host_gen, 0, dns_host_cap * sizeof(*dns_host_gen));
	memset(dns_host_age, 0, dns_host_cap * sizeof(*dns_host_age));
	dns_host_next = 1;
	dns_host_evict = 1;
	dns_age_counter = 0;
	dns_packets = 0;

	{
		int tun_fd = open("/dev/net/tun", O_RDWR);
		if (tun_fd >= 0) {
			struct ifreq ifr;
			memset(&ifr, 0, sizeof(ifr));
			ifr.ifr_flags = IFF_TUN | IFF_NO_PI;
			strncpy(ifr.ifr_name, "ppp0", IFNAMSIZ);
			if (ioctl(tun_fd, TUNSETIFF, &ifr) == 0) {
				int sk = socket(AF_INET, SOCK_DGRAM, 0);
				struct ifreq hr;

				/* bring it up */
				memset(&hr, 0, sizeof(hr));
				strncpy(hr.ifr_name, "ppp0", IFNAMSIZ);
				ioctl(sk, SIOCGIFFLAGS, &hr);
				hr.ifr_flags |= IFF_UP | IFF_POINTOPOINT;
				ioctl(sk, SIOCSIFFLAGS, &hr);

				/* check actual ARPHRD: TUN gives ARPHRD_NONE, not PPP */
				memset(&hr, 0, sizeof(hr));
				strncpy(hr.ifr_name, "ppp0", IFNAMSIZ);
				ioctl(sk, SIOCGIFHWADDR, &hr);
				close(sk);

				uint16_t hatype = (uint16_t)hr.ifr_hwaddr.sa_family;
				if (hatype == ARPHRD_PPP) {
					dns_close();
					rc = dns_open();
					CHECK(rc == 0, "dns_netns: PPP dns_open ok");
					usleep(50000);

					inet_pton(AF_INET, "198.51.100.90", rdata_a);
					dns_len = build_dns_rsp(dns_payload, sizeof(dns_payload),
						"ppp.example.net", DNS_TYPE_A, rdata_a, 4);
					frame_len = wrap_ipv4_udp(frame, sizeof(frame),
						dns_payload, dns_len);
					ssize_t w = write(tun_fd, frame + 14, frame_len - 14);
					CHECK(w > 0, "dns_netns: PPP tun write");

					usleep(100000);
					drain_dns(500);

					inet_pton(AF_INET, "198.51.100.90", addr);
					found = dns_cache_get(addr, AF_INET);
					if (found > 0) {
						CHECK(!strcmp(dns_hosts[found], "ppp.example.net"),
							"dns_netns: PPP hostname correct");
					}
					CHECK(dns_packets >= 1, "dns_netns: PPP dns_packets counted");
					dns_close();
				} else {
					printf("dns_netns: PPP test skipped (tun hatype=%u, not ARPHRD_PPP)\n", hatype);
				}
			} else {
				printf("dns_netns: PPP test skipped (TUNSETIFF failed)\n");
			}
			close(tun_fd);
		} else {
			printf("dns_netns: PPP test skipped (no /dev/net/tun)\n");
		}
	}

	/* ---- Test 7: TLS ClientHellos, through the kernel's filter ---- */
	sni_init(1024);
	CHECK(sni_open() == 0, "tls: socket opens");
	for (int six = 0; six < 2; six++)
		for (int k = 0; k < 4; k++) {
			const char *src = six ? "2001:db8:1::10" : "192.0.2.1", *dst = six ? "2001:db8:2::1" : "203.0.113.9";
			uint8_t hello[1024], f[1500], w1[1500], w2[1500], *p = f;
			char n[40];

			snprintf(n, sizeof(n), "tls%d-%d.example.net", six, k);
			size_t l = build_hello(hello, n, 33, 400);
			/* others first: none may arrive */
			for (int other = 1; other >= 0; other--)
				for (int o = 0; o < (other ? 6 : 1); o++) {
					uint8_t fam = six ? AF_INET6 : AF_INET, s16[16] = { 0 }, d16[16] = { 0 };
					size_t fl = wrap_tcp(f, src, dst, (uint16_t)(3000 + k), other && o == 0 ? 80 : 443, 12, hello,
						other && o == 1 ? 0 : l), ip = 14, tcp = six ? 54 : 34;

					if (other && o == 2) f[tcp + 32] = 23;		/* application data */
					if (other && o == 3) f[tcp + 32 + 5] = 2;	/* ServerHello */
					if (other && o == 4) f[six ? ip + 6 : ip + 9] = 17;
					if (other && o == 5) { if (six) f[ip + 6] = 44; else f[ip + 7] = 9; }	/* a fragment */
					p = f;
					if (k == 1) { fl = wrap_vlan(w1, sizeof(w1), f, fl, 4051); p = w1; }
					if (k >= 2) { fl = wrap_pppoe(w1, sizeof(w1), f, fl); p = w1; }
					if (k == 3) { fl = wrap_vlan(w2, sizeof(w2), w1, fl, 4051); p = w2; }
					sni_packets = sni_count[SNI_NAME] = 0;
					CHECK(send_raw("veth1", p, fl) == 0, "tls: sent");
					usleep(2000);
					sni_read_cb(NULL, 0);
					if (other) { CHECK(sni_packets == 0, "tls: others stay in the kernel"); continue; }
					CHECK(sni_packets > 0 && sni_count[SNI_NAME] == 1, "tls: a hello arrives and has a name");
					inet_pton(fam, src, s16);
					inet_pton(fam, dst, d16);
					struct sni_entry *e = sni_find(s16, d16, (uint16_t)(3000 + k), fam, false);
					CHECK(e && !strcmp(dns_hosts[e->host_idx], n), "tls: the right name for the right connection");
				}
		}

	free(ring);

	if (failed) {
		fprintf(stderr, "dns_netns: %d FAILED, %d passed\n", failed, passed);
		return 1;
	}

	printf("dns_netns: %d tests passed\n", passed);
	return 0;
}
