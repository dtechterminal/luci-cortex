#!/bin/sh
# Host test of cortex.charthistory on a real cortex.store in a scratch folder.
# Needs what packages/cortex-store/tests/build.sh needs; skipped without it.
set -e
here=$(cd "$(dirname "$0")" && pwd)
app=$(cd "$here/../.." && pwd)
STORE_TOP=$(cd "$app/../.." && pwd)
. "$app/../cortex-store/tests/build.sh"
UCODE=${UCODE:-$H/bin/ucode}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
store_build "$tmp/so" || { [ -z "$CI" ] || exit 1; echo "skip charthistory: $STORE_WHY"; exit 0; }
mkdir -p "$tmp/root/drive"
CORTEX_STORE_ROOT=$tmp/root "$UCODE" -S -L "$tmp/so/*.so" -L "$H/lib/ucode/*.so" -L "$app/root/usr/share/ucode/*.uc" -L "$app/../cortex-common/files/lib/*.uc" "$here/test.uc"
"$UCODE" -S -L "$here/stubs/*.uc" -L "$app/root/usr/share/ucode/*.uc" -L "$app/../cortex-common/files/lib/*.uc" -L "$app/../cortex-latency/files/lib/*.uc" -L "$app/../cortex-clientid/files/lib/*.uc" -L "$H/lib/ucode/*.so" \
	"$here/calls.uc" "$app/../cortex-latency/files/rpcd-cortex-latency.uc" "$app/../cortex-clientid/files/rpcd-cortex-clientid.uc" "$app/root/usr/share/rpcd/ucode/cortex-flows.uc"
