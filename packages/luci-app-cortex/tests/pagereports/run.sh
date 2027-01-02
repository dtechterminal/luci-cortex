#!/bin/sh
# Host test of cortex.pagereports: what the browser would have blocked, kept as
# a short list in memory. Uses the OpenWrt host ucode unless UCODE is set.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
H=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}
UCODE=${UCODE:-$H/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

"$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" -L "$H/lib/ucode/*.so" -D DIR="$tmp" -D PKG="$pkg" "$here/test.uc"

# the reader on the router, on a list with a hostile report in it
out=$(PAGE_REPORTS_DIR="$tmp" "$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" -L "$H/lib/ucode/*.so" "$pkg/root/usr/sbin/cortex-page-reports")
if printf '%s' "$out" | LC_ALL=C tr -d '\n -~' | grep -q .; then echo "FAIL the reader prints something else than plain text"; exit 1; fi
printf '%s\n' "$out" | grep -q 'script-src-elem: inline' || { echo "FAIL the reader: $out"; exit 1; }
PAGE_REPORTS_DIR="$tmp" "$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" -L "$H/lib/ucode/*.so" "$pkg/root/usr/sbin/cortex-page-reports" clear
[ ! -e "$tmp/cortex-page-reports.json" ] || { echo "FAIL clear leaves the list"; exit 1; }
echo "ok   the reader"
