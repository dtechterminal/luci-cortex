#!/bin/sh
# Host test of the cortex.hw rpcd plugin (needs the OpenWrt host ucode, or
# UCODE/UCODE_HOST): the FXS and GPON facts come from the firmware's files,
# with one fallback for firmware from before them.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
# the fibre error counters as the web UI shows them (needs node)
res=$pkg/htdocs/luci-static/resources/cortex
if command -v node >/dev/null 2>&1; then node "$here/gpontext.js" "$res/data.js" "$res/hw.js"; fi
if [ -z "$UCODE" ]; then echo "skip cortex.hw (no ucode)"; exit 0; fi
SO=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/real" "$tmp/root"
ln -s "$SO/fs.so" "$tmp/real/realfs.so"
HW_TEST_ROOT=$tmp/root "$UCODE" -L "$here/stubs/*.uc" -L "$tmp/real/*.so" -L "$SO/*.so" \
	"$here/test.uc" "$pkg/root/usr/share/rpcd/ucode/cortex-hw.uc"
