#!/bin/sh
# Host test of the module cortex.conntrack, built for this PC's ucode
# (UCODE_HOST). SANITIZE=1: with the address and undefined behaviour checks.
set -e
here=$(cd "$(dirname "$0")" && pwd)
top=$(cd "$here/../../.." && pwd)
host=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}
UCODE=${UCODE:-$host/bin/ucode}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if [ -n "$SANITIZE" ]; then
	SANITIZE='-fsanitize=address,undefined -fno-sanitize-recover=all' sh "$here/build.sh" "$tmp"
	export LD_PRELOAD="$(${CC:-cc} -print-file-name=libasan.so) $(${CC:-cc} -print-file-name=libubsan.so)" ASAN_OPTIONS=detect_leaks=0
else
	sh "$here/build.sh" "$tmp"
fi
"$UCODE" -S -L "$tmp/*.so" -L "$host/lib/ucode/*.so" -D TMP="$tmp" "$here/test.uc"
