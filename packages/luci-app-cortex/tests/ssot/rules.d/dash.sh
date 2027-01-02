#!/bin/sh
# Copies of the dashboard that must stay. $1: the top of the checkout.
top=${1:?usage: dash.sh TOP}
app=$top/packages/luci-app-cortex res=$app/htdocs/luci-static/resources bad=0
theme=$top/packages/luci-theme-cortex/htdocs/luci-static/cortex/cascade.css
no() { echo "$*"; bad=1; }

# the box with the values is dark in both themes: its colours are the theme's dark ones
dark() { printf '#%02x%02x%02x' $(sed -n "/data-darkmode=\"true\"\] {/,/^}/s/^.*--u-$1-rgb: \([0-9]*\), \([0-9]*\), \([0-9]*\);.*/\1 \2 \3/p" "$theme" | head -n 1); }
for c in loss:red blocked:red allowed:blue; do
	grep -qF ".u-dash-tip .u-cx-sw.${c%:*} { background: $(dark "${c#*:}"); }" "$res/cortex/dash.css" || no "dash.css: ${c%:*} in the box is not the theme's dark ${c#*:}, $(dark "${c#*:}")"
done

# the key of the line that is passed on, in the answer of cortex.isp wans
key=$(sed -n "s/^export const PASSED = '\(.*\)';/\1/p" "$app/root/usr/share/ucode/cortex/isp.uc")
[ -n "$key" ] && grep -rqF "isps?.['$key']" "$res" || no "no page reads the provider under isp.uc PASSED ($key)"

# how much of its prefix is sent: the help text says what isp.uc does
bits=$(sed -n "s/^export const PART_BITS = \[ \([0-9]*\), \([0-9]*\) \];/first \1 bits .* first \2 /p" "$app/root/usr/share/ucode/cortex/isp.uc")
[ -n "$bits" ] && grep -q "Team Cymru.*$bits" "$res/view/cortex/set/management.js" || no "management.js: the help of ISP lookup does not say how many bits are sent (isp.uc PART_BITS: $bits)"

# what is kept over a restart lies where the pages and the probes have it
keep=$app/root/usr/libexec/cortex-keep/charts
rrd=$(sed -n "s/^const RRD_DIR = '\(.*\)';/\1/p" "$res/cortex/data.js")
lat=$(sed -n "s/^export const RUN_DIR = '\/tmp\/\(.*\)';/\1/p" "$top/packages/cortex-latency/files/lib/cortex/latency.uc")
[ -n "$rrd" ] && [ -n "$lat" ] && grep -qxF "RRD=\$ROOT$rrd LAT=$lat" "$keep" || no "cortex-keep/charts: not the folders of data.js ($rrd) and latency.uc ($lat)"
grep -qxF "$(sed -n 's/^TAR=\$ROOT//p' "$keep")" "$app/root/lib/upgrade/keep.d/luci-app-cortex" || no "keep.d does not keep the file of cortex-keep/charts"

# the recorder leaves the columns of Flows out when they are more than it can count
max=$(sed -n 's/^#define BARS_MAX \([0-9]*\)$/\1/p' "$top/packages/cortex-flowd/src/cortex-flowd.c")
span=$(sed -n "s/^const SPAN = {\(.*\)};/\1/p" "$res/cortex/data.js") step=$(sed -n "s/^const FLOW_STEP = {\(.*\)};/\1/p" "$res/cortex/dashchart.js")
value() { echo $(($(echo "$1" | tr ',' '\n' | sed -n "s/^ *'$2': *\([0-9* ]*\)$/\1/p"))); }
for r in 1h 1d 1w 1m; do
	s=$(value "$step" $r) n=$(value "$span" $r)
	[ "${max:-0}" -gt 0 ] && [ "$s" -gt 0 ] && [ "$n" -gt 0 ] && [ $((n / s)) -le "$max" ] || no "dashchart.js: FLOW_STEP of $r gives more columns than cortex-flowd.c counts (${max:-?}), or is missing"
done
exit $bad
