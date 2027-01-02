#!/bin/sh
# netns.sh DIR: a home, a second network and an "Internet" in network
# namespaces, with a firewall like fw4's in between, its flow table included.
# Connections stand open; a rule begins; /usr/libexec/cortex-block runs.
set -e
w=$1
if [ -z "$INSIDE" ]; then
	for t in unshare nft ip python3; do
		command -v "$t" > /dev/null || { echo "skip netns ($t not found)"; exit 0; }
	done
	unshare -Urnm true 2> /dev/null || { echo 'skip netns (no user namespaces)'; exit 0; }
	here=$(cd "$(dirname "$0")" && pwd)
	pkg=$(dirname "$(dirname "$here")")
	top=$(cd "$pkg/../.." && pwd)
	sh "$top/packages/cortex-conntrack/tests/build.sh" "$w"
	sed "s#'/etc/config/firewall'#'$w/rules'#; s#'/var/run/fw4#'$w/fw4#g; s#'/proc/net/nf_conntrack'#(system('python3 \"$here/peer.py\" table > $w/table'), '$w/table')#" "$pkg/root/usr/libexec/cortex-block" > "$w/end"
	INSIDE=1 RULES=$w/rules HERE=$here PKG=$pkg exec unshare -Urnm --fork --pid --mount-proc --kill-child sh "$0" "$w"
fi

ns() { n=$1; shift; nsenter --net="$w/ns.$n" "$@"; }
for n in kid pc iot net; do
	: > "$w/ns.$n"
	unshare -n sh -c "mount --bind /proc/self/ns/net '$w/ns.$n'"
done
ip link add lan0 type bridge
ip link set lan0 up
ip link set lo up
link() { # NAMESPACE DEVICE MAC ADDRESS6 ADDRESS GATEWAY6 GATEWAY
	ip link add "$2" type veth peer name "p$2" address "$3"
	ns "$1" sleep 9 & sleep 0.2
	ip link set "p$2" netns $!
	ns "$1" ip link set "p$2" name eth0
	ip link set "$2" up
	ns "$1" ip link set lo up
	ns "$1" ip link set eth0 up
	ns "$1" ip addr add "$4/64" dev eth0 nodad
	ns "$1" ip addr add "$5/24" dev eth0
	ns "$1" ip route add default via "$7"
	ns "$1" ip -6 route add default via "$6"
}
echo 1 > /proc/sys/net/ipv4/ip_forward
echo 1 > /proc/sys/net/ipv6/conf/all/forwarding
ip addr add 192.0.2.1/24 dev lan0
ip addr add 2001:db8:1::1/64 dev lan0 nodad
link kid k0 02:00:00:00:00:b1 2001:db8:1::20 192.0.2.20 2001:db8:1::1 192.0.2.1
link pc p0 02:00:00:00:00:d1 2001:db8:1::10 192.0.2.10 2001:db8:1::1 192.0.2.1
ip link set k0 master lan0
ip link set p0 master lan0
link iot iot0 02:00:00:00:00:e1 2001:db8:2::9 203.0.113.9 2001:db8:2::1 203.0.113.1
ip addr add 203.0.113.1/24 dev iot0
ip addr add 2001:db8:2::1/64 dev iot0 nodad
link net wan0 02:00:00:00:00:f1 2001:db8:3::9 198.51.100.9 2001:db8:3::1 198.51.100.1
ip addr add 198.51.100.1/24 dev wan0
ip addr add 2001:db8:3::1/64 dev wan0 nodad
ip route add default via 198.51.100.9
ip -6 route add default via 2001:db8:3::9

firewall() { # RULE: as fw4 writes them
	nft -f - <<N
table inet fw4
flush table inet fw4
table inet fw4 {
	flowtable ft { hook ingress priority filter; devices = { k0, p0, wan0 }; counter; }
	chain forward {
		type filter hook forward priority filter; policy accept;
		meta l4proto { tcp, udp } flow offload @ft
		ct state vmap { established : accept, related : accept }
		$1
		iifname wan0 oifname lan0 reject
	}
	chain srcnat { type nat hook postrouting priority srcnat; oifname wan0 meta nfproto ipv4 masquerade; }
}
N
	touch "$w/fw4.state"
}
firewall ''

ns net python3 "$HERE/peer.py" serve &
ns iot python3 "$HERE/peer.py" serve &
sleep 0.5
ns kid python3 "$HERE/peer.py" talk "$w/kid" 198.51.100.9 2001:db8:3::9 203.0.113.9 &
ns pc python3 "$HERE/peer.py" talk "$w/pc" 198.51.100.9 2001:db8:3::9 203.0.113.9 &
sleep 2
fails=0
is() { # WHAT WANT GOT
	if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: $3, not $2"; fails=$((fails + 1)); fi
}
runs() { # DEVICE: which of its connections still get answers
	sleep 1.5
	tr '\n' ' ' < "$w/$1"
}
# /proc/net/nf_conntrack is only for the PC's own root
table() { python3 "$HERE/peer.py" table > "$w/table"; }
end() { LC_ALL=C "$UCODE" -S -L "$w/*.so" -L "$HERE/stubs/*.uc" -L "$PKG/root/usr/share/ucode/*.uc" -L "$PKG/../cortex-common/files/lib/*.uc" -L "$UCODE_HOST/lib/ucode/*.so" "$w/end" 2>> "$w/said" || { cat "$w/said"; exit 1; }; }
all='198.51.100.9/tcp 198.51.100.9/udp 2001:db8:3::9/tcp 203.0.113.9/tcp '
is 'everything runs' "$all" "$(runs kid)"
table
offloaded=$(grep -c OFFLOAD "$w/table" || true)
[ "$offloaded" -gt 0 ] && echo "ok   $offloaded connections are in the flow table" || echo 'note the flow table took no connection here'

echo '{ "ipset": [ { "name": "Kids", "match": [ "src_mac" ], "entry": [ "02:00:00:00:00:B1" ] } ], "zone": [ { "name": "lan", "network": "lan" }, { "name": "iot", "network": "iot" }, { "name": "wan", "network": "wan" } ],
	"rule": [ { "src": "*", "dest": "wan", "proto": "all", "target": "REJECT", "ipset": "Kids src" } ] }' > "$w/rules"
firewall 'ether saddr 02:00:00:00:00:b1 oifname wan0 reject'
is 'the rule alone ends nothing' "$all" "$(runs kid)"
end
is 'the Internet of the device has ended, its connection at home goes on' '203.0.113.9/tcp ' "$(runs kid)"
is 'the other device goes on' "$all" "$(runs pc)"
grep -Eq '^[3-9] open connections ended: the firewall refuses them$' "$w/said" && echo 'ok   the log says it' || { cat "$w/said"; exit 1; }
[ "$fails" = 0 ] || exit 1
