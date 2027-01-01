#!/bin/sh
# prepare.sh <work dir>: everything serve.py needs, in a fresh directory.
# CORTEX_ROOT: the unpacked packages, to look at what was built instead of the
# source tree. LUCI_WWW: LuCI's own web files (luci-base's htdocs).
# Exit 77: a tool is missing (said on stdout).
set -e
work=$1
bench=$(cd "$(dirname "$0")" && pwd)
packages=$(cd "$bench/../../../.." && pwd)
luci=${LUCI_WWW:-}
for d in "$packages/../openwrt/feeds/luci/modules/luci-base" "$packages/../../openwrt/feeds/luci/modules/luci-base"; do
	[ -n "$luci" ] || [ ! -f "$d/htdocs/luci-static/resources/luci.js" ] || luci=$d/htdocs
done
[ -n "$luci" ] || { echo "no LuCI (LUCI_WWW)"; exit 77; }
mkdir -p "$work/www" "$work/root" "$work/real"
ln -s "$UCODE_SO/fs.so" "$work/real/realfs.so"
cp -rs "$luci/." "$work/www/"
if [ -n "${CORTEX_ROOT:-}" ]; then
	cp -rsf "$CORTEX_ROOT/www/." "$work/www/"
	cp -rsf "$CORTEX_ROOT/usr" "$work/root/"
else
	for p in luci-theme-cortex luci-app-cortex; do
		cp -rsf "$packages/$p/htdocs/." "$work/www/"
		cp -rsf "$packages/$p/root/." "$work/root/"
	done
	mkdir -p "$work/root/usr/share/ucode/luci"
	cp -rsf "$packages/luci-theme-cortex/ucode/template" "$work/root/usr/share/ucode/luci/"
fi
printf '#include <libmnl/libmnl.h>\n#include <json-c/json.h>\n' | ${CC:-gcc} -fsyntax-only -xc - 2>/dev/null ||
	{ echo "no libmnl or json-c headers"; exit 77; }
python3 "$packages/../tools/geoip-convert.py" "$bench/countries.csv" "$work/geo" >/dev/null
${CC:-gcc} -O1 -w -std=gnu11 -I"$bench/json" -I"$packages/cortex-flowd/tests" -DFLOWD="\"$packages/cortex-flowd/src/cortex-flowd.c\"" \
	-DGEOIP_V4_PATH="\"$work/geo/geoip-v4.bin\"" -DGEOIP_V6_PATH="\"$work/geo/geoip-v6.bin\"" \
	-DAPPS_PATH="\"$work/www/luci-static/resources/cortex/applications.json\"" \
	-o "$work/recorder" "$bench/recorder.c" -lmnl -ljson-c
