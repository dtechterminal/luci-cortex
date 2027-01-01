#!/bin/sh
# rpcd answers one call at a time. A plugin of it that calls an object which
# rpcd itself serves waits for its own answer until the call times out (30 s),
# and every page with it. Plugins may wait only for the objects below, which
# other processes serve; for all others: ubus.defer(), which does not wait, or
# the file or uci behind it. An unknown object fails too: add it here once it
# is sure that rpcd does not serve it. What a plugin runs and waits for is not
# looked into, only "ubus call" written in the plugin.
# $1: the top of the luci-cortex checkout; the firmware's ci/ssot.d/rpcd.sh
# does the same for its plugins.
top=${1:?usage: rpcd.sh TOP}
OTHERS='network\.[a-zA-Z0-9_.]+|network|service|system|hostapd(\.[a-zA-Z0-9_.-]+)?|dhcp|cortex-flowd|cortex-flow-history|cortex-clientid'

# waits FILE...: the calls that are not to one of them
waits() {
	# shellcheck disable=SC2016
	grep -HnoE "\.call\([^,)]*|ubus +(-[a-zA-Z]+ +([0-9]+ +)?)*call +[^ ]+" "$@" |
		grep -vE "\.call\((['\"])($OTHERS)\1$|call +['\"]?($OTHERS)['\"]?$"
}

t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
cat >"$t/bad" <<'X'
	const r = c.call('cortex.passthrough', 'status', {});
	u?.call("uci", "get", { config: 'network' });
	popen('ubus -S -t 5 call luci-rpc getHostHints');
	conn.call(obj, method);
	system(`ubus call rc list`);
X
cat >"$t/good" <<'X'
	const r = c.call('cortex-flowd', method, args ?? {});
	u?.call('network.interface', 'dump');
	ubus.defer('uci', 'commit', {}, (rc) => 0);
	popen('ubus call service list');
X
[ "$(waits "$t/bad" | wc -l)" = 5 ] || { echo "rpcd.sh: does not see every planted call"; waits "$t/bad"; exit 1; }
waits "$t/good" && { echo "rpcd.sh: refuses a good call"; exit 1; }

# the modules a file imports, where this tree has them
imports() {
	grep -ohE "(from|import\() *['\"][a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+['\"]" "$@" | grep -oE "[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+" | sort -u | while read -r m; do
		find "$top"/packages -path '*/tests' -prune -o -path "*/$(echo "$m" | tr . /).uc" -print
	done
}

# the plugins, and what they import
set -- "$top"/packages/*/root/usr/share/rpcd/ucode/*.uc
for p in "$top"/packages/*; do
	for f in $(sed -n 's#.*\./\(files/[^ ]*\) $(1)/usr/share/rpcd/ucode/.*#\1#p' "$p/Makefile" 2>/dev/null); do set -- "$@" "$p/$f"; done
done
[ $# -ge 15 ] || { echo "rpcd.sh: plugins not found"; exit 1; }
# shellcheck disable=SC2046
for depth in 1 2 3; do set -- "$@" $(imports "$@"); done
if waits "$@" | sort -u | grep .; then
	echo "rpcd.sh: these wait for rpcd itself, or for an object not known here"
	exit 1
fi
