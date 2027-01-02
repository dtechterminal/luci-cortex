#!/bin/sh
# Host test of the cortex.flows rpcd plugin (proxy to cortex-flowd daemon).
# Needs the OpenWrt host ucode (UCODE or UCODE_HOST).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
if [ -z "$UCODE" ]; then echo "skip cortex.flows (no ucode)"; exit 0; fi
SO=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode
tmp=${TMPDIR:-/tmp}/cortex-flows-test.$$
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/real" "$tmp/root"
ln -s "$SO/fs.so" "$tmp/real/realfs.so"
FLOWS_TEST_ROOT=$tmp/root "$UCODE" \
	-L "$here/stubs/*.uc" \
	-L "$pkg/root/usr/share/ucode/*.uc" \
	-L "$top/packages/cortex-common/files/lib/*.uc" \
	-L "$tmp/real/*.so" \
	-L "$SO/*.so" \
	"$here/test.uc" "$pkg/root/usr/share/rpcd/ucode/cortex-flows.uc"

# the passthrough's files, written by the firmware's own module
fw=${G2425G_FW:-/nonexistent}/packages
if [ -f "$fw/g2425g-passthrough/files/passthrough.uc" ]; then
	mkdir -p "$tmp/fw/g2425g"
	ln -s "$(cd "$fw" && pwd)/g2425g-passthrough/files/passthrough.uc" "$(cd "$fw" && pwd)/g2425g-voice/files/voice.uc" "$tmp/fw/g2425g/"
	FLOWS_TEST_ROOT=$tmp/root "$UCODE" -L "$here/stubs/*.uc" -L "$pkg/root/usr/share/ucode/*.uc" -L "$top/packages/cortex-common/files/lib/*.uc" -L "$tmp/fw/*.uc" -L "$tmp/real/*.so" -L "$SO/*.so" \
		"$here/passthrough.uc" "$pkg/root/usr/share/rpcd/ucode/cortex-flows.uc"
else
	echo "skip cortex.flows: passthrough files cross-check (set G2425G_FW)"
fi

UCODE="$UCODE" UCODE_HOST="${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}" \
	sh "$here/fw4.sh"

UCODE="$UCODE" UCODE_HOST="${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}" \
	sh "$here/browser.sh"
