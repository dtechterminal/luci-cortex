#!/bin/sh
# Host tests: the pure USB sharing logic (cortex.nas).
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
"$UCODE" -S -L "$pkg/files/lib/*.uc" "$here/test.uc"
