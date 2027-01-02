/* SPDX-License-Identifier: Apache-2.0
 *
 * forged DEVICE tag|data|iv|number: somebody on the way, for forged.sh. Takes each ESP
 * packet (also one in UDP to port 4500) that comes in at DEVICE, changes one bit and
 * sends it on. The packet itself is dropped by nftables. */
#include <arpa/inet.h>
#include <net/ethernet.h>
#include <net/if.h>
#include <netinet/in.h>
#include <netinet/ip.h>
#include <netpacket/packet.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>

int main(int n, char **v)
{
	static unsigned char b[4096];
	struct sockaddr_ll l = { .sll_family = AF_PACKET, .sll_protocol = htons(ETH_P_IP) };
	int in = socket(AF_PACKET, SOCK_DGRAM, htons(ETH_P_IP)), out = socket(AF_INET, SOCK_RAW, IPPROTO_RAW), r;

	if (n < 3)
		return 2;
	l.sll_ifindex = if_nametoindex(v[1]);
	if (in < 0 || out < 0 || !l.sll_ifindex || bind(in, (void *)&l, sizeof(l))) {
		perror("forged");
		return 1;
	}
	puts("ready");
	fflush(stdout);
	while ((r = recv(in, b, sizeof(b), 0)) > 0) {
		struct iphdr *h = (void *)b;
		unsigned char *p = b + h->ihl * 4;
		struct sockaddr_in to = { .sin_family = AF_INET, .sin_addr.s_addr = h->daddr };
		int len = ntohs(h->tot_len) - h->ihl * 4;

		if (h->protocol == IPPROTO_UDP && p[2] == 4500 >> 8 && p[3] == (4500 & 255))
			p += 8, len -= 8;
		else if (h->protocol != IPPROTO_ESP)
			continue;
		/* IKE has four zeros here, and a keepalive is one byte */
		if (len > 40 && (p[0] | p[1] | p[2] | p[3]))
			switch (v[2][0]) {
			case 't': p[len - 1] ^= 1; break;
			case 'd': p[40] ^= 1; break;
			case 'i': p[8] ^= 1; break;
			case 'n': p[6]++; break;	/* 256 on: not behind the window */
			}
		sendto(out, b, ntohs(h->tot_len), 0, (void *)&to, sizeof(to));
	}
	return 1;
}
