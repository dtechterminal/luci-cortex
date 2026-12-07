#!/bin/sh
# Host tests for cortex-report (the redaction module). Needs the OpenWrt
# tree's host ucode (openwrt/staging_dir/hostpkg).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
U=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}
if grep -nE '\[[^]]*\\[sdwSDW]' "$pkg"/files/lib/cortex/*.uc "$pkg"/files/*.uc; then
	echo "ucode regex: use explicit classes inside [...]" >&2
	exit 1
fi
LD_LIBRARY_PATH="$U/lib" "$U/bin/ucode" -S -L "$U/lib/ucode" -L "$pkg/files/lib" "$here/test.uc"
