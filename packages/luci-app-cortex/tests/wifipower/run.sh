#!/bin/sh
# Host test of cortex.wifipower and of the start of cortex-txpower (needs the
# OpenWrt host ucode, or UCODE/UCODE_HOST).
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
if [ -z "$UCODE" ]; then echo "skip cortex.wifipower (no ucode)"; exit 0; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/phys/phy0" "$tmp/phys/phy1"
LIBS="-L $here/stubs/*.uc -L $pkg/root/usr/share/ucode/*.uc -L $top/packages/cortex-common/files/lib/*.uc -L ${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode/*.so"
T=$tmp "$UCODE" -S $LIBS "$here/test.uc"
# the plugin and the service are valid ucode
for f in usr/share/rpcd/ucode/cortex-wifi.uc; do "$UCODE" -S $LIBS -D DEV='[]' -D NL='{}' "$pkg/root/$f" >/dev/null; done
printf 'export const x = 1; export function init() {}; export function signal() {}; export function interval() {}; export function run() {}; export function end() {};\n' >"$tmp/uloop.uc"
needed() { "$UCODE" -S -L "$tmp/*.uc" $LIBS -D DEV="$1" "$pkg/root/usr/sbin/cortex-txpower" needed; }
needed '[{"txpower_choice":"medium"}]' || { echo "FAIL cortex-txpower: needed for Medium"; exit 1; }
! needed '[{"txpower_choice":"high"},{"txpower":"20"}]' || { echo "FAIL cortex-txpower: nothing to do"; exit 1; }
echo "ok   cortex-txpower starts only for Medium and Low"
