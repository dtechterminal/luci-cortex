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

exec "$UCODE" -S -L "$here/stubs/*.uc" -L "$top/packages/cortex-clientid/files/lib/*.uc" \
	-D PKG="$pkg" -D PKGS="$top/packages" "$here/test.uc"
