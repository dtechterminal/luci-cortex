#!/bin/sh
# Host tests for the health check module (root/usr/share/ucode/cortex/health.uc):
# the log line format and the sysupgrade keep list. Uses the OpenWrt host
# ucode unless UCODE is set.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)

exec "$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" -D PKG="$pkg" "$here/test.uc"
