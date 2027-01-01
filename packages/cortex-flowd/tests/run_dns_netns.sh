#!/bin/sh
# DNS capture test in a network namespace: sends DNS response packets
# as plain Ethernet, 802.1Q VLAN and PPPoE frames, verifying the
# AF_PACKET sniffer receives and parses each one.
#
# Requires: unshare -Urn, gcc, libmnl-dev.
# Skips cleanly when any dependency is missing.
set -e
here=$(cd "$(dirname "$0")" && pwd)
CC=${CC:-gcc}
tmp=${TMPDIR:-/tmp}/cortex-flowd-dns-netns.$$
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp"

command -v unshare >/dev/null 2>&1 || { echo "skip dns_netns (unshare not found)"; exit 0; }
unshare -Urn -- true 2>/dev/null || { echo "skip dns_netns (unshare -Urn not available)"; exit 0; }

$CC -fsanitize=address,undefined -g -Wall -Wextra \
    -Wno-unused-parameter -Wno-unused-function \
    -std=gnu11 \
    -I"$here/stubs" \
    -o "$tmp/test_dns_netns" \
    "$here/test_dns_netns.c" \
    -lmnl 2>&1

unshare -Urn -- sh -c '
set -e
ip link add veth0 type veth peer name veth1
ip addr add 192.0.2.1/24 dev veth0
ip addr add 192.0.2.2/24 dev veth1
ip link set veth0 up
ip link set veth1 up
ip link set lo up
exec "$1"
' _ "$tmp/test_dns_netns"

rc=$?
if [ "$rc" = 77 ]; then
	echo "skip dns_netns (AF_PACKET not available in namespace)"
	exit 0
fi
exit $rc
