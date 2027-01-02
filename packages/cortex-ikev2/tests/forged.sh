# shellcheck shell=sh
# Sourced by tunnel.sh and sites.sh: packets that somebody on the way has changed.
# forged NET DEVICE TO WHAT PING...: NET is on the way, the packets come in at its DEVICE;
# PING sends 5 pings through TO. Needs ok, bad and $here.
${CC:-cc} -O1 -w -o /run/forged "$here/forged.c" || exit 1

# the packets that TO did not take for being changed
refused() { ip -s -n "$1" xfrm state | awk '{ for (i = 1; i < NF; i++) if ($i == "failed") f += $(i + 1) } END { print f + 0 }'; }
answered() { "$@" 2>/dev/null | sed -n 's/.* \([0-9]*\) received.*/\1/p'; }

forged() {
	local net=$1 dev=$2 to=$3 what=$4 k got a b p n=0; shift 4
	for k in tag data iv number; do
		ip netns exec "$net" nft -f - <<N
table inet forged {
	chain f {
		type filter hook prerouting priority -200
		iifname "$dev" meta l4proto esp drop
		iifname "$dev" udp dport 4500 drop
	}
}
N
		rm -f /run/forged.out
		ip netns exec "$net" /run/forged "$dev" $k > /run/forged.out 2>&1 & p=$!
		until [ -s /run/forged.out ]; do sleep 0.05; done
		b=$(refused "$to"); got=$(answered "$@"); a=$(refused "$to")
		kill $p; ip netns exec "$net" nft delete table inet forged
		[ "$got" = 0 ] && [ $((a - b)) = 5 ] || { bad "$what: a changed $k" "$got of 5 answered, the kernel refused $b before and $a after; $(cat /run/forged.out)"; n=1; }
	done
	[ $n = 1 ] || ok "$what: packets with a changed tag, data, IV or number are refused, and counted"
	got=$(answered "$@"); [ "$got" = 5 ] && ok "$what: the unchanged ones still pass" || bad "$what: the unchanged ones" "$got of 5"
}
