#!/bin/sh
# Host test of cortex-flowd: builds natively with ASan+UBSan and runs.
# Also runs the network namespace end-to-end test when possible.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
CC=${CC:-gcc}
tmp=${TMPDIR:-/tmp}/cortex-flowd-test.$$
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp"

$CC -fsanitize=address,undefined -g -Wall -Wextra \
    -Wno-unused-parameter -Wno-unused-function \
    -std=gnu11 \
    -I"$here/stubs" \
    -o "$tmp/test_daemon" \
    "$here/test_daemon.c" \
    -lmnl 2>&1

"$tmp/test_daemon"

# acceptance test (acc.c)
cortex_pkg=$(dirname "$pkg")/luci-app-cortex
gv4="$cortex_pkg/root/usr/share/cortex/geoip-v4.bin"
gv6="$cortex_pkg/root/usr/share/cortex/geoip-v6.bin"
if [ -f "$gv4" ] && [ -f "$gv6" ]; then
	$CC -O1 -g -fsanitize=address,undefined -w -std=gnu11 \
	    -I"$here/stubs" \
	    -DFLOWD="\"$pkg/src/cortex-flowd.c\"" \
	    -o "$tmp/acc" "$here/acc.c" -lmnl 2>&1
	ASAN_OPTIONS=detect_leaks=0 "$tmp/acc" "$gv4" "$gv6"

	# acc2: live and counts in a network namespace
	$CC -O1 -g -fsanitize=address,undefined -w -std=gnu11 \
	    -I"$here/stubs" \
	    -DFLOWD="\"$pkg/src/cortex-flowd.c\"" \
	    -o "$tmp/acc2" "$here/acc2.c" -lmnl 2>&1
	ASAN_OPTIONS=detect_leaks=0 unshare -Urn sh -c \
	    'ip link add veth0 type veth peer name veth1
	     ip addr add 192.0.2.1/24 dev veth0
	     ip link set veth0 up; ip link set veth1 up
	     ip neigh add 192.0.2.9 lladdr 02:00:00:00:00:09 dev veth0
	     nft add table ip t; nft add chain ip t o "{ type filter hook output priority 0; }"
	     nft add rule ip t o ct state new accept
	     sleep 1; exec "$0" "$1" "$2"' \
	    "$tmp/acc2" "$gv4" "$gv6"
fi

sh "$here/run_netns.sh"
sh "$here/run_dns_netns.sh"
