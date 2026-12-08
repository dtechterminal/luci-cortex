#!/bin/sh
# Equality checks for copies that stay because two runtimes cannot share
# a file. $1: the top of the luci-cortex checkout.
top=${1:?usage: leftovers.sh TOP}
fail=0

# the DoH listener port range: the CyberSecure page hands ports out of it
# and /etc/init.d/cortex-doh prunes listeners in it
js=$top/packages/luci-app-cortex/htdocs/luci-static/resources/view/cortex/set/cybersecure.js
init=$top/packages/luci-app-cortex/root/etc/init.d/cortex-doh
a=$(sed -n 's/^const DOH_PORT_FIRST = \([0-9]*\), DOH_PORT_LAST = \([0-9]*\);.*/\1 \2/p' "$js")
b=$(printf '%s %s' "$(sed -n 's/^DOH_PORT_FIRST=\([0-9]*\)$/\1/p' "$init")" "$(sed -n 's/^DOH_PORT_LAST=\([0-9]*\)$/\1/p' "$init")")
if [ -z "$a" ] || [ "$a" != "$b" ]; then
	echo "DoH ports differ: cybersecure.js '$a', cortex-doh '$b'"
	fail=1
fi

exit $fail
