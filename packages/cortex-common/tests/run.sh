#!/bin/sh
# Host-side tests for cortex.common (test.uc).
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
LIBS="-L $here/stubs/*.uc -L $pkg/files/lib/*.uc -L ${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode/*.so"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
T=$tmp "$UCODE" -S $LIBS "$here/test.uc"
