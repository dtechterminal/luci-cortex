#!/bin/sh
# The sign-in page (theme, which ships separately) removes what cortex/net.js
# keeps in the browser. $1: the top of the luci-cortex checkout.
top=${1:?usage: navigation.sh TOP}
net=$top/packages/luci-app-cortex/htdocs/luci-static/resources/cortex/net.js
hdr=$top/packages/luci-theme-cortex/ucode/template/themes/cortex/header.ut
keys=$(sed -n "s/^const STORE = '\([^']*\)', SEEN = '\([^']*\)';\$/\1 \2/p" "$net")
fail=0

[ -n "$keys" ] || { echo "cortex/net.js: STORE and SEEN not found"; exit 1; }
for k in $keys; do
	grep -qF "sessionStorage.removeItem('$k')" "$hdr" || { echo "header.ut: the sign-in page does not remove $k"; fail=1; }
done

exit $fail
