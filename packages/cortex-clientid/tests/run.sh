#!/bin/sh
# Host-side unit tests: parsers (DHCP, DNS/mDNS, NetBIOS), OUI table and
# classifier. Uses the OpenWrt host ucode unless UCODE is set.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# split the vendored table the way the package build does
mkdir "$tmp/oui"
python3 "$pkg/tools/update-oui.py" --tables "$pkg/data/oui.tsv" -o "$tmp/oui"

OUI_TABLES="$tmp/oui" "$UCODE" -S -L "$pkg/files/lib/*.uc" -L "$top/packages/cortex-common/files/lib/*.uc" "$here/test.uc"
