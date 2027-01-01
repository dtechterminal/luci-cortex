#!/bin/sh
# End-to-end test in a network namespace: real conntrack events, real
# TCP/UDP/ICMP over a veth pair.  /dev/kmsg is not available in a user
# namespace, so blocked-packet lines are fed from the test code.
#
# Requires: unshare -Urn, socat, ping, nft, gcc, libmnl-dev.
# Skips cleanly when any dependency is missing.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
CC=${CC:-gcc}
tmp=${TMPDIR:-/tmp}/cortex-flowd-netns.$$
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp"

# Check dependencies
for tool in unshare socat ping nft; do
	command -v "$tool" >/dev/null 2>&1 || { echo "skip netns ($tool not found)"; exit 0; }
done

# Check user namespace support
unshare -Urn -- true 2>/dev/null || { echo "skip netns (unshare -Urn not available)"; exit 0; }

# Build the test binary
$CC -fsanitize=address,undefined -g -Wall -Wextra \
    -Wno-unused-parameter -Wno-unused-function \
    -std=gnu11 \
    -I"$here/stubs" \
    -o "$tmp/test_netns" \
    "$here/test_netns.c" \
    -lmnl 2>&1

# Run inside a network namespace with a veth pair
unshare -Urn -- sh -c '
set -e
ip link add veth0 type veth peer name veth1
ip addr add 192.0.2.1/24 dev veth0
ip addr add 192.0.2.2/24 dev veth1
ip link set veth0 up
ip link set veth1 up
ip link set lo up

# the WAN with its default routes, and what lies behind a passthrough port
ip link add wan0 type dummy
ip link add pass0 type dummy
ip addr add 203.0.113.254/24 dev wan0
ip link set wan0 up
ip link set pass0 up
ip route add default dev wan0
ip route add 198.51.100.77/32 dev pass0
ip -6 route add default dev wan0
ip -6 route add 2001:db8:7b:1e::/64 dev pass0

# Enable conntrack byte/packet accounting
echo 1 > /proc/sys/net/netfilter/nf_conntrack_acct 2>/dev/null || true

# Add nft rules as fw4 writes them: conntrack + zone verdict + rule logging
nft add table inet fw4
nft add chain inet fw4 input "{ type filter hook input priority 0; policy accept; }"
nft add chain inet fw4 forward "{ type filter hook forward priority 0; policy accept; }"
nft add rule inet fw4 input ct state established,related accept
nft add rule inet fw4 input tcp dport 9999 log prefix "\"drop wan in: \"" drop
nft add rule inet fw4 forward ct state established,related accept

exec "$1"
' _ "$tmp/test_netns"

rc=$?
if [ "$rc" = 77 ]; then
	echo "skip netns (conntrack not available in namespace)"
	exit 0
fi
exit $rc
