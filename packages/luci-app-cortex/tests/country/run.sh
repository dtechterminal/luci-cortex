#!/bin/sh
# Host test of the router's country: cortex/country.js and tones.js, and the
# pages that offer it (Settings > System, the radio editor, the phone line;
# setup: tests/setup/smoke.js). After each page's save the firmware's own start
# script (94-g2425g-country in DTTOS-wrt-main) runs as after an update.
#   DTTOS_MAIN   a checkout of DTTOS-wrt-main. Without one that part is skipped
# Needs node (NODE=/path/to/node).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
if ! command -v "${NODE:-node}" >/dev/null 2>&1; then echo "skip: no node"; exit 0; fi
exec "${NODE:-node}" "$here/test.js" "$pkg/htdocs/luci-static/resources" "${DTTOS_MAIN:-$pkg/../../../DTTOS-wrt-main}/configs/files/etc/uci-defaults/94-g2425g-country"
