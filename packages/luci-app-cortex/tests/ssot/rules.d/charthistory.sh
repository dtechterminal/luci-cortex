#!/bin/sh
# The router reads collectd's files itself (cortex/flowhistory.uc): at the path
# that the pages use (cortex/data.js rrdPath()). $1: the top of the checkout.
top=${1:?usage: charthistory.sh TOP}
app=$top/packages/luci-app-cortex
dir=$(sed -n "s/^const RRD_DIR = '\(.*\)';/\1/p" "$app/htdocs/luci-static/resources/cortex/data.js")
file=$(sed -n 's/^const rrdPath = .*|| .\(interface\).}-.*|| .\([a-z_]*\).}\.rrd.;/\1 \2/p' "$app/htdocs/luci-static/resources/cortex/data.js")
set -- $file
[ -n "$dir" ] && [ $# = 2 ] && grep -qF "\`$dir/\${host}/$1-\${dev}/$2.rrd\`" "$app/root/usr/share/ucode/cortex/flowhistory.uc" ||
	{ echo "collectd's path in flowhistory.uc is not that of data.js ($dir, $file)"; exit 1; }
