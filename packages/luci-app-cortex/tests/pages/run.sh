#!/bin/sh
# The pages in a real browser, with the packages' own files and made-up
# routers (routers.mjs), on free ports of 127.0.0.1; every other host is blocked.
#   live.mjs   what changes on a page by itself
#   renew.mjs  what the router tells is on every page at once, and no page asks by the clock
#   names.mjs  every page of every router model: nobody reads pon0 or phy1-ap0
#   dash.mjs   the dashboard: its chart, tabs, widgets, and a phone moved with a finger
#   lists.mjs  the lists (Clients): what they open with, filters, panel, a phone
#   text.mjs   every page: what a router answers is shown as it is written, never as HTML
#   crypt.mjs  encrypted USB drives: what is asked before one is erased, and where a password goes
#   usb.mjs    the USB port: one use for each device, and the settings of that use only
# PAGES="live ..." runs some of them. About four minutes.
#
# Needs node 22 or newer (NODE, PATH), Chromium or Chrome (CHROMIUM), the host
# ucode and LuCI's web files (LUCI_WWW, or the openwrt checkout). Without them
# it says so and is skipped; with PAGES_BROWSER=1 that is a failure.
set -e
here=$(cd "$(dirname "$0")" && pwd)
skip() { echo "skip the pages in the browser ($1)"; [ "${PAGES_BROWSER:-}" != 1 ] || exit 1; exit 0; }

top=$(cd "$here/../../../.." && pwd)
H=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}
UCODE=${UCODE:-$H/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
[ -n "$UCODE" ] || skip "no ucode"
export UCODE UCODE_SO="$H/lib/ucode" CORTEX_PACKAGES="$top/packages"
for d in "$top/openwrt/feeds/luci/modules/luci-base/htdocs" "$top/../openwrt/feeds/luci/modules/luci-base/htdocs"; do
	[ -n "${LUCI_WWW:-}" ] || [ ! -f "$d/luci-static/resources/luci.js" ] || LUCI_WWW=$d
done
[ -n "${LUCI_WWW:-}" ] || skip "no LuCI (LUCI_WWW)"
export LUCI_WWW
node=${NODE:-}
for n in "$(command -v node || true)" "$HOME"/.local/lib/nodejs/*/bin/node; do
	[ -z "$node" ] && [ -x "$n" ] && "$n" -e 'process.exit(typeof WebSocket == "function" ? 0 : 1)' && node=$n
done
[ -n "$node" ] || skip "no node 22"
chromium=${CHROMIUM:-}
for c in chromium chromium-browser google-chrome google-chrome-stable; do
	[ -n "$chromium" ] || chromium=$(command -v "$c" || true)
done
[ -n "$chromium" ] || skip "no Chromium"
fail=0
for t in ${PAGES:-live dash lists renew names text crypt usb}; do "$node" "$here/$t.mjs" "$chromium" || fail=1; done
exit $fail
