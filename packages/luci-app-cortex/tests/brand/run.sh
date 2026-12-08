#!/bin/sh
# Host test for the custom-logo SVG filter (rpcd plugin cortex.brand) and
# for the copies of its limits.
# Uses the OpenWrt host ucode unless UCODE is set.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)

# the copies of the logo rules (brand.js, the theme header) and of the
# login photo's model pattern (sysauth.ut) are checked against the plugin
theme=$top/packages/luci-theme-cortex/ucode/template/themes/cortex
exec "$UCODE" -S "$here/test.uc" "$pkg/root/usr/share/rpcd/ucode/cortex-brand.uc" \
	"$pkg/htdocs/luci-static/resources/cortex/brand.js" "$theme/header.ut" "$theme/sysauth.ut"
