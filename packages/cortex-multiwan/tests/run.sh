#!/bin/sh
# Host tests: the pure multi-WAN logic (cortex.multiwan).
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
"$UCODE" -S -L "$pkg/files/lib/*.uc" "$here/test.uc"
