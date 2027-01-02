#!/bin/sh
# Host test of the shared helpers of cortex/data.js, set.js, radio.js and chanai.js, and of
# chart.js's drawing rules (needs node; skipped without it).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
res=$pkg/htdocs/luci-static/resources/cortex
if ! command -v node >/dev/null 2>&1; then echo "skip cortex/data.js helpers (no node)"; exit 0; fi
node "$here/test.js" "$res/data.js" "$res/set.js" "$res/radio.js" "$res/chanai.js"
# the theme colours' literal copies (app.css body.u-fallback, var() fallbacks) equal cascade.css :root
node "$here/tokens.js" "$pkg/../luci-theme-cortex/htdocs/luci-static/cortex/cascade.css" "$res/app.css" "$res/update.css"
# the chart's drawing rules: round ticks, gaps, straight lines, no overshoot
node "$here/chart.js" "$res/chart.js"
node "$here/dashboard.js" "$res/../view/cortex/dashboard.js"
# the dashboard's chart: several connections as one, columns, the live point
node "$here/plot.js" "$res/plot.js" "$res/dashchart.js"
# one call per range for the latency histories, the old one for older firmware
node "$here/latency.js" "$res/latency.js"
# the Logs page: the log kept on the flash and logread's as one, without a line twice or lost
node "$here/logs.js" "$res/ui.js" "$res/../view/cortex/logs.js"
# names of ports and devices, for every router's kernel names
node "$here/names.js" "$res/data.js"
# applications: each has its icon or a tile; which traffic is one
node "$here/apps.js" "$res"
