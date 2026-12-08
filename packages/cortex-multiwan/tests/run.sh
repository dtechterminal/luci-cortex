#!/bin/sh
# Host tests: the pure multi-WAN logic (cortex.multiwan), with the
# cortex.common module it takes its probe targets from.
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
LIBS="-L $pkg/files/lib/*.uc -L $top/packages/cortex-common/files/lib/*.uc -L ${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode/*.so"
"$UCODE" -S $LIBS "$here/test.uc"
# the rpcd plugin on stub uci and fs modules (tests/stubs before the real ones)
"$UCODE" -S -L "$here/stubs/*.uc" $LIBS "$here/rpcd.uc" "$pkg/files/rpcd-cortex-multiwan.uc"
