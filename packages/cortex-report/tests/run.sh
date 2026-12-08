#!/bin/sh
# Host tests for cortex-report (the redaction module and the facts it
# takes from other packages, with and without them installed). Needs the OpenWrt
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
# tests/fw: stand-ins for the firmware's g2425g modules (the report reads
# them when installed); FW_ABSENT=1 runs without them
base="$U/bin/ucode -S -L $U/lib/ucode -L $pkg/files/lib -L $pkg/../cortex-common/files/lib"
export LD_LIBRARY_PATH="$U/lib"
UCODE_CMD="$base -L $pkg/../cortex-update/files/lib -L $here/fw" $base "$here/test.uc"
UCODE_CMD="$base" FW_ABSENT=1 $base "$here/test.uc"
