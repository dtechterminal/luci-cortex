#!/bin/sh
# Host tests for the news of the open pages: cortex-live (root/usr/sbin) and
# what cortex-clientid tells it, both run against stubs of the bus, the clock,
# the files and the sockets. Uses the OpenWrt host ucode unless UCODE is set.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sh "$top/packages/cortex-conntrack/tests/build.sh" "$tmp"
mv "$tmp/cortex/conntrack.so" "$tmp/real_conntrack.so"
cp "${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode/fs.so" "$tmp/real_fs.so"

fail=0
for t in test activity services; do
	"$UCODE" -S -L "$here/stubs/*.uc" -L "$tmp/*.so" -L "$top/packages/cortex-clientid/files/lib/*.uc" -L "$top/packages/cortex-common/files/lib/*.uc" \
		-L "$pkg/root/usr/share/ucode/*.uc" -D PKG="$pkg" -D PKGS="$top/packages" -D TMP="$tmp" "$here/$t.uc" || fail=1
done
exit $fail
