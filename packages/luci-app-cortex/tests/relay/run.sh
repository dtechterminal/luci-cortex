#!/bin/sh
# Host test for root/etc/hotplug.d/iface/45-cortex-relay: a repeater's
# relay keeps relayd's local address (ipaddr) equal to the DHCP lease of
# its uplink. uci, ubus and jsonfilter are stubs over a flat file; nothing
# here touches a router.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
hp=$pkg/root/etc/hotplug.d/iface/45-cortex-relay
w=$(mktemp -d "${TMPDIR:-/tmp}/relay.XXXXXX")
trap 'rm -rf "$w"' EXIT
mkdir "$w/bin"
# uci stub: "-q get|show|set|commit" over $w/uci (lines key='value')
cat > "$w/bin/uci" <<'S'
#!/bin/sh
[ "$1" = -q ] && shift
f=$STUB/uci
case "$1" in
get) v=$(sed -n "s/^$(printf %s "$2" | sed 's/\./\\./g')='\(.*\)'$/\1/p" "$f"); [ -n "$v" ] && echo "$v" ;;
show) grep "^$2\." "$f" || true ;;
set) k=${2%%=*}; grep -v "^$(printf %s "$k" | sed 's/\./\\./g')=" "$f" > "$f.n" || true; echo "$k='${2#*=}'" >> "$f.n"; mv "$f.n" "$f"; echo set >> "$STUB/log" ;;
commit) echo "commit $2" >> "$STUB/log" ;;
esac
S
cat > "$w/bin/ubus" <<'S'
#!/bin/sh
cat "$STUB/status.${2#network.interface.}" 2>/dev/null
S
# jsonfilter stub: the first IPv4 address of a status file
cat > "$w/bin/jsonfilter" <<'S'
#!/bin/sh
sed -n 's/.*"address": *"\([0-9.]*\)".*/\1/p' | head -n 1
S
printf '#!/bin/sh\necho "relayd $1" >> "$STUB/log"\n' > "$w/relayd"
chmod +x "$w/bin/"* "$w/relayd"
export STUB=$w PATH="$w/bin:$PATH" CORTEX_RELAYD_INIT=$w/relayd
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fails=$((fails + 1)); fi; }
reset() {
	cat > "$w/uci" <<'S'
network.lan.proto='static'
network.wwan.proto='dhcp'
network.repeater.proto='relay'
network.repeater.network='lan wwan'
S
	echo '{ "up": true, "ipv4-address": [ { "address": "192.0.2.20", "mask": 24 } ] }' > "$w/status.wwan"
	: > "$w/log"
}
run() { ACTION=$1 INTERFACE=$2 sh "$hp"; }

reset; run ifup wwan
check 'lease sets ipaddr' "$(uci get network.repeater.ipaddr)" 192.0.2.20
check 'commit and reload' "$(tr '\n' ' ' < "$w/log")" 'set commit network relayd reload '

: > "$w/log"; run ifupdate wwan
check 'same lease: nothing written' "$(cat "$w/log")" ''

echo '{ "ipv4-address": [ { "address": "192.0.2.21", "mask": 24 } ] }' > "$w/status.wwan"
run ifupdate wwan
check 'new lease follows' "$(uci get network.repeater.ipaddr)" 192.0.2.21

reset; run ifup lan
check 'static member: untouched' "$(uci get network.repeater.ipaddr || echo none)" none
reset; run ifdown wwan
check 'ifdown: untouched' "$(uci get network.repeater.ipaddr || echo none)" none
reset; rm "$w/status.wwan"; run ifup wwan
check 'no address: untouched' "$(uci get network.repeater.ipaddr || echo none)" none
reset; echo "network.wan.proto='dhcp'" >> "$w/uci"; echo '{ "ipv4-address": [ { "address": "198.51.100.7" } ] }' > "$w/status.wan"; run ifup wan
check 'not a relay member: untouched' "$(uci get network.repeater.ipaddr || echo none)$(cat "$w/log")" none
reset; CORTEX_RELAYD_INIT=$w/none run ifup wwan
check 'no relayd: untouched' "$(uci get network.repeater.ipaddr || echo none)" none

[ "$fails" = 0 ] || { echo "$fails failed"; exit 1; }
echo 'relay: all passed'
