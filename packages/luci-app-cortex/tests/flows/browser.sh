#!/bin/sh
# The recorder's filters against its counts (filters.py), its news against its
# answers (news.py), what it knows of a start (starts.py), then the Flows page in
# a real browser (browser.mjs), with its own servers on free ports of 127.0.0.1.
# About half a minute. CORTEX_ROOT: the unpacked packages (the theme's
# too), to test what was built instead of the source tree; then a file the
# packages lack fails it.
#
# Needs: node 22 or newer (NODE, PATH, or ~/.local/lib/nodejs), Chromium or
# Chrome (CHROMIUM), python3, a C compiler with the libmnl and json-c headers,
# the host ucode, LuCI's web files (LUCI_WWW, or the openwrt checkout).
# Without them it says so and is skipped; with FLOWS_BROWSER=1 that is a failure.
set -e
here=$(cd "$(dirname "$0")" && pwd)
skip() { echo "skip Flows page in the browser ($1)"; [ "${FLOWS_BROWSER:-}" != 1 ] || exit 1; exit 0; }

top=$(cd "$here/../../../.." && pwd)
H=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}
UCODE=${UCODE:-$H/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
[ -n "$UCODE" ] || skip "no ucode"
export UCODE UCODE_SO="$H/lib/ucode"

work=$(mktemp -d "${TMPDIR:-/tmp}/flows-browser.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' INT TERM
why=$(sh "$here/bench/prepare.sh" "$work/w") || { [ $? = 77 ] && skip "$why"; echo "$why"; exit 1; }
# what the page does not load itself: the licences, the recorder's countries
for f in www/luci-static/resources/cortex/flags-licence.txt root/usr/share/cortex/geoip-licence.txt \
	root/usr/share/cortex/geoip-v4.bin root/usr/share/cortex/geoip-v6.bin; do
	[ -s "$work/w/$f" ] || { echo "FAILED the packages lack ${f#*/}"; exit 1; }
done
python3 "$here/filters.py" "$work/w"
# what the recorder tells the open pages, against its own answers
python3 "$here/news.py" "$work/w"
# when each connection began, or before when
python3 "$here/starts.py" "$work/w"
# the history on a drive, against the recorder's own answers
mkdir -p "$work/drive"
BENCH=$here/bench BENCH_STATE=$work/w BENCH_DRIVE=$work/drive RECORDER=$work/w/recorder FLOWS_MODE=all FLOWS_FOUND=1 FLOWS_EPOCH=$(date +%s) \
	"$UCODE" -L "$here/bench/drive/*.uc" -L "$here/bench/rpcd/*.uc" -L "$top/packages/luci-app-cortex/root/usr/share/ucode/*.uc" \
	-L "$top/packages/cortex-nas/files/lib/*.uc" -L "$top/packages/cortex-common/files/lib/*.uc" -L "$top/packages/cortex-latency/files/lib/*.uc" -L "$work/w/real/*.so" -L "$here/bench/mods/*.uc" -L "$UCODE_SO/*.so" "$here/history.uc" 120

node=${NODE:-}
for n in "$(command -v node || true)" "$HOME"/.local/lib/nodejs/*/bin/node "$HOME"/.nvm/versions/node/*/bin/node; do
	[ -z "$node" ] && [ -x "$n" ] && "$n" -e 'process.exit(typeof WebSocket == "function" ? 0 : 1)' && node=$n
done
[ -n "$node" ] || skip "no node 22"
chromium=${CHROMIUM:-}
for c in chromium chromium-browser google-chrome google-chrome-stable; do
	[ -n "$chromium" ] || chromium=$(command -v "$c" || true)
done
[ -n "$chromium" ] || skip "no Chromium"
"$node" "$here/browser.mjs" "$work/w" "$chromium"
