#!/bin/sh
# Host tests for the traffic of the Internet lines (cortex.lineusage): the
# counters of several kinds of router, restarts, wrap, the clock before NTP,
# what goes to the flash and when; and that the router counts the same device
# as the dashboard shows (wanDev(), uplinkDev(), connections()).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
STORE_TOP=$top
. "$top/packages/cortex-store/tests/build.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
store_build "$tmp/so" || { [ -z "$CI" ] || exit 1; echo "skip the lines: $STORE_WHY"; exit 0; }
mkdir -p "$tmp/lib/cortex" "$tmp/root" "$tmp/var"
# everything it reads and writes is below $tmp
sed "s#'/var/run/#'$tmp/var/#; s#'/sys/class/net'#'$tmp/net'#; s#'/etc/board.json'#'$tmp/board.json'#" "$pkg/root/usr/share/ucode/cortex/lineusage.uc" > "$tmp/lib/cortex/lineusage.uc"
sed "s#/sys/module/#$tmp/module/#" "$top/packages/cortex-common/files/lib/cortex/hwnat.uc" > "$tmp/lib/cortex/hwnat.uc"
cp "$pkg/root/usr/share/ucode/cortex/health.uc" "$tmp/lib/cortex/"
export CORTEX_STORE_ROOT="$tmp/root" TZ=UTC
"$UCODE" -S -L "$tmp/lib/*.uc" -L "$tmp/so/*.so" -L "$H/lib/ucode/*.so" -D T="$tmp" -D OUT="$tmp/lines.json" "$here/test.uc"
if command -v node >/dev/null 2>&1; then
	node "$here/same.js" "$pkg/htdocs/luci-static/resources" "$tmp/lines.json"
else
	echo "skip the comparison with the dashboard (no node)"
fi
