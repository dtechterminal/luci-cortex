#!/bin/sh
# The site-to-site tunnels, strongSwan to strongSwan, on this computer: two
# whole routers with the package's own module and program, the Internet between
# them, a host in each LAN. Everything is in namespaces of its own; nothing
# here needs root. Needs what tunnel.sh needs, and is skipped without it.
here=$(cd "$(dirname "$0")" && pwd); pkg=$(dirname "$here")
H=${UCODE_HOST:-$pkg/../../openwrt/staging_dir/hostpkg}; UCODE=${UCODE:-$H/bin/ucode}; L=$H/lib
S=${STRONGSWAN:-}
CHARON=$(find "$S" -name charon -type f -perm -u+x 2>/dev/null | head -n1); CTL=$(find "$S" -name swanctl -type f -perm -u+x 2>/dev/null | head -n1)
[ -n "$S" ] && [ -x "$CHARON" ] && [ -x "$CTL" ] || { echo "skip the site-to-site tunnels (no STRONGSWAN)"; exit 0; }
[ -x "$UCODE" ] && command -v nft >/dev/null || { echo "skip the site-to-site tunnels (no ucode or nft)"; exit 0; }
# each part has an Internet and two routers of its own, and all run side by side
if [ "${IKEV2_APART:-}" != 1 ]; then
	unshare -Urn ip link add x type xfrm if_id 1 2>/dev/null || { echo "skip the site-to-site tunnels (this kernel has no xfrm interface)"; exit 0; }
	mkdir -p "$S/run"; O=$(mktemp -d); trap 'rm -rf "$O"' EXIT; bad=0
	for p in ${*:-connect restart ciphers wrong networks names nat devices changes forged}; do
		( IKEV2_APART=1 unshare -Urnmpf --kill-child=KILL --mount-proc sh "$0" $p > "$O/$p" 2>&1 || echo "FAIL in part $p" >> "$O/$p" ) &
	done
	wait
	for p in ${*:-connect restart ciphers wrong networks names nat devices changes forged}; do cat "$O/$p"; ! grep -q '^FAIL' "$O/$p" || bad=1; done
	exit $bad
fi
PART=$1; case $PART in connect|restart|ciphers|wrong|networks|names|nat|devices|changes|forged) ;; *) echo "FAIL no part $PART"; exit 1 ;; esac
mount -t tmpfs none /run; mkdir -p /run/netns /run/lib/cortex
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=$((fail + 1)); [ -z "${2:-}" ] || echo "$2" | sed 's/^/     /' | tail -n "${3:-12}"; }
t() { local what=$1; shift; if out=$("$@" 2>&1); then ok "$what"; else bad "$what" "$out"; fi; }
not() { ! "$@"; }
until_ok() { local n=$1; shift; while ! "$@" >/dev/null 2>&1; do n=$((n - 1)); [ $n -gt 0 ] || { "$@"; return 1; }; sleep 0.5; done; }

# lan A (192.168.10.2) - A (198.51.100.1) - net - B (203.0.113.1) - lan B (192.168.20.2)
for n in lanA A net B lanB; do ip netns add $n; ip -n $n link set lo up; done
link() { ip link add $2 netns $1 type veth peer name $4 netns $3; ip -n $1 link set $2 up; ip -n $3 link set $4 up; }
link lanA e0 A lan; link A wan net isp1; link net isp2 B wan; link B lan lanB e0
site() {	# site NAME LAN-NUMBER WAN GATEWAY NET-SIDE
	ip -n lan$1 addr add 192.168.$2.2/24 dev e0; ip -n lan$1 route add default via 192.168.$2.1
	ip -n $1 addr add 192.168.$2.1/24 dev lan; ip -n $1 addr add $3/24 dev wan; ip -n $1 route add default via $4; ip -n net addr add $4/24 dev $5
	ip -n lan$1 addr add 2001:db8:$2::2/64 dev e0 nodad; ip -n lan$1 route add default via 2001:db8:$2::1; ip -n $1 addr add 2001:db8:$2::1/64 dev lan nodad
	ip -n $1 addr add 2001:db8:ff$2::1/64 dev wan nodad; ip -n $1 route add default via 2001:db8:ff$2::ff; ip -n net addr add 2001:db8:ff$2::ff/64 dev $5 nodad
	# the router's own firewall: masquerade to the Internet, hardware NAT's table as fw4 sets it
	ip netns exec $1 nft -f - <<N
table ip n {
	chain p {
		type nat hook postrouting priority 100
		oifname "wan" masquerade
	}
}
N
}
site A 10 198.51.100.1 198.51.100.254 isp1; site B 20 203.0.113.1 203.0.113.254 isp2
for n in A B net; do ip netns exec $n sh -c 'echo 1 > /proc/sys/net/ipv4/ip_forward; echo 1 > /proc/sys/net/ipv6/conf/all/forwarding'; done
# nothing of the two LANs may ever be seen on the Internet
ip netns exec net nft -f - <<N
table inet w {
	counter plain {
	}
	chain f {
		type filter hook prerouting priority -300
		ip saddr { 192.168.10.0/24, 192.168.20.0/24 } counter name plain
		ip daddr { 192.168.10.0/24, 192.168.20.0/24 } counter name plain
		ip6 saddr { 2001:db8:10::/64, 2001:db8:20::/64 } counter name plain
	}
}
N
plain() { ip netns exec net nft list counter inet w plain | sed -n 's/.*packets \([0-9]*\).*/\1/p'; }

for m in ikev2 ipsec vici; do ln -s "$pkg/files/lib/cortex/$m.uc" /run/lib/cortex/$m.uc; done
# the real one, but the crontab and the router's own number
sed 's/^export function \(crontab_update\|router_seed\|spread\)(/function real_\1(/' "$pkg/../cortex-common/files/lib/cortex/common.uc" > /run/lib/cortex/common.uc
cat >> /run/lib/cortex/common.uc <<C
export function crontab_update() { return { ok: true }; };
export function router_seed() { return 'x'; };
export function spread() { return 0; };
C
${CC:-cc} -O1 -w -o /run/keys "$pkg/src/ikev2-keys.c" -lcrypto || exit 1
export LD_LIBRARY_PATH=$L${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH} IKEV2_KEYS=/run/keys IKEV2_CHARON=$CHARON IKEV2_SWANCTL=$CTL IKEV2_AGAIN=4
# the names of the Internet, for both
echo "files" > /run/hosts; echo "hosts: files" > /run/nss
name() { echo "$1 b.example.net" > /run/hosts; }
name 203.0.113.1
in_() { local n=$1; shift; IKEV2_ROOT=/run/$n IKEV2_UCI=/run/$n/uci.json IKEV2_NET=/run/$n/net.json IKEV2_PROGRAM=/run/$n/prog ip netns exec $n sh -c 'mount --bind /run/hosts /etc/hosts; mount --bind /run/nss /etc/nsswitch.conf; mount -t tmpfs none "$0"; exec "$@"' "$S/run" "$@"; }
prog() { local n=$1; shift; in_ $n "$UCODE" -L "$here/stubs/*.uc" -L "/run/lib/*.uc" -L "$L/ucode/*.so" "$pkg/files/cortex-ikev2" "$@"; }
code() { local n=$1; in_ $n "$UCODE" -L "$here/stubs/*.uc" -L "/run/lib/*.uc" -L "$L/ucode/*.so" -e "import * as k from 'cortex.ikev2'; $2"; }
ctl() { local n=$1; shift; STRONGSWAN_CONF=/run/$n/var/run/ikev2/strongswan.conf SWANCTL_DIR=/run/$n/var/run/ikev2 in_ $n "$CTL" "$@"; }
TAG=00112233445566aa
key() { code $1 "print(k.keep_key('$TAG', '$(printf %s "$2" | sed 's/\\/&&/g')') === null ? 'kept' : 'no')" | grep -q kept; }
# uci NAME REMOTE LOCAL-NETS REMOTE-NETS [more options]; "," between networks
uci() {
	cat > /run/$1/uci.json <<U
{ "network": { ${SERVER:+$SERVER,} "ipsec1": { ".type": "interface", "proto": "ipsec", "cortex_name": "x", "cortex_remote": "$2", "cortex_key": "$TAG",
  "local_nets": [ "$(echo $3 | sed 's/,/", "/g')" ], "remote_nets": [ "$(echo $4 | sed 's/,/", "/g')" ]${5:+, $5} } } }
U
}
netd() {	# netd NAME WAN LAN-NUMBER
	cat > /run/$1/net.json <<N
{ "interface": [ ${NETS:+$NETS,} { "interface": "wan", "proto": "static", "up": true, "ipv4-address": [ { "address": "$2", "mask": 24 } ], "ipv6-address": [] },
  { "interface": "lan", "proto": "static", "up": true, "ipv4-address": [ { "address": "192.168.$3.1", "mask": 24 } ], "ipv6-prefix-assignment": [ { "local-address": { "address": "2001:db8:$3::1", "mask": 64 } } ] } ] }
N
}
# what netifd does with the protocol's answer (files/ikev2.proto)
iface() {
	local r net src; eval "$(prog $1 site ipsec1)"; ip -n $1 link del ipsec1 2>/dev/null
	ip -n $1 link add ipsec1 mtu "$SITE_MTU" type xfrm if_id "$SITE_IFID" && ip -n $1 link set ipsec1 up
	for r in $SITE_ROUTES; do net=${r%%,*}; src=; case "$net$r" in *:*) ;; *,*) src="src ${r#*,}" ;; esac; case "$net" in *:*) ;; *) ip -n $1 route replace $net dev ipsec1 metric "$SITE_METRIC" ;; esac; case "$net$src" in *:*|*src*) ip -n $1 route replace $net dev ipsec1 $src ;; esac; done
}
start() { in_ $1 env STRONGSWAN_CONF=/run/$1/var/run/ikev2/strongswan.conf "$CHARON" >/dev/null 2>&1 & }
service() { rm -f /run/$1/var/run/ikev2/charon.vici /run/$1/var/run/ikev2/loaded; prog $1 prepare && { start $1; prog $1 load; prog $1 watch > /run/$1/watch.log 2>&1 & }; }
# the state of a tunnel on the page: up, or the reason
state() { code $1 'const s = k.status().sites.ipsec1; print(s.since != null ? "up" : s.problem || s.why || "-", "\n")'; }
is() { [ "$(state $1)" = "$2" ] || { state $1; return 1; }; }
both() { until_ok ${1:-30} is A up && until_ok 10 is B up; }
across() { ip netns exec lanA ping -c1 -W2 192.168.20.2 && ip netns exec lanB ping -c1 -W2 192.168.10.2; }
across6() { ip netns exec lanA ping -6 -c1 -W3 2001:db8:20::2 && ip netns exec lanB ping -6 -c1 -W3 2001:db8:10::2; }
reload() { prog A reload; prog B reload; }

for n in A B; do
	mkdir -p /run/$n/etc /run/$n/var/run /run/$n/var/lock
	printf '#!/bin/sh\nexec "%s" -L "%s/stubs/*.uc" -L "/run/lib/*.uc" -L "%s/ucode/*.so" "%s/files/cortex-ikev2" "$@"\n' "$UCODE" "$here" "$L" "$pkg" > /run/$n/prog; chmod +x /run/$n/prog
done
netd A 198.51.100.1 10; netd B 203.0.113.1 20
A4=192.168.10.0/24 B4=192.168.20.0/24 A6=2001:db8:10::/64 B6=2001:db8:20::/64
good() { uci A 203.0.113.1 "$A4,$A6" "$B4,$B6" "${1:-}"; uci B 198.51.100.1 "$B4,$B6" "$A4,$A6" "${2:-}"; }
KEY='a "key" {#} = $x; \ with everything in it'
good
key A "$KEY" && key B "$KEY" && ok "the keys are kept" || bad "the keys"
iface A; iface B
t "A starts" service A
t "B starts" service B
t "$PART: connected, with what is there without a choice" both

case $PART in
connect)
t "the LANs reach each other" across
t "over IPv6, too" across6
t "the router itself reaches the other LAN" ip netns exec A ping -c1 -W2 192.168.20.2
o=$(code A 'const s = k.status().sites.ipsec1; print(s.cipher, "|", s.from, "|", s.rx > 0 && s.tx > 0)')
[ "$o" = "AES_CBC 128 HMAC_SHA2_256_128|203.0.113.1|true" ] && ok "the page shows $o" || bad "the page shows" "$o"
ctl A --rekey --ike ipsec1 >/dev/null 2>&1; ctl B --rekey --child ipsec1 >/dev/null 2>&1; sleep 2
t "new keys: still there" both
t "new keys: the LANs reach each other" across

# hardware NAT's flow table, as fw4 makes it: a connection that is in it goes into the tunnel all the same
if ip netns exec A nft -f - 2>/dev/null <<N
table inet fw {
	flowtable ft {
		hook ingress priority 0
		devices = { lan, wan, ipsec1 }
	}
	chain f {
		type filter hook forward priority 0
		meta l4proto { tcp, udp } flow add @ft
	}
}
N
then
	ip netns exec lanB sh -c 'exec timeout 20 socat -u TCP-LISTEN:5000,reuseaddr OPEN:/run/got,creat' & sleep 0.5
	head -c 3000000 /dev/urandom > /run/sent
	t "with the flow table: 3 MB go over" ip netns exec lanA timeout 15 socat -u OPEN:/run/sent TCP:192.168.20.2:5000
	sleep 1; cmp -s /run/sent /run/got && ok "with the flow table: every byte is right" || bad "with the flow table: the bytes"
	ip netns exec A nft delete table inet fw
else echo "skip the flow table (this kernel has none here)"; fi

# both start at the same moment: it settles and stays
ctl A --terminate --ike ipsec1 --force >/dev/null 2>&1; sleep 1
ctl A --initiate --child ipsec1 --timeout 5 >/dev/null 2>&1 & ctl B --initiate --child ipsec1 --timeout 5 >/dev/null 2>&1; wait $!
since() { code A 'const s = k.status().sites.ipsec1; print(s.since ?? -1)'; }
both; sleep 12; a=$(since); sleep 6; b=$(since); [ "$a" -ge 0 ] && [ "$b" -gt "$a" ] && ok "both start at once: one connection that stays" || bad "both start at once" "$a then $b"

;;
restart)
# the other router restarts without a word
for p in $(ip netns pids B); do kill -9 $p 2>/dev/null; done
ip -n B xfrm state flush; ip -n B xfrm policy flush
before=$(plain); ip netns exec lanB ping -c1 -W1 192.168.10.2 >/dev/null 2>&1; [ "$(plain)" = "$before" ] && ok "without the service nothing goes out in the clear" || bad "in the clear without the service"
t "the other router starts again" service B
t "connected again" both
t "the LANs reach each other again" across

;;
esac
# wrong settings, and what the page says
say() {	# say WHAT WORD-A WORD-B
	until_ok 50 is A "$2" && ok "$1: A says $2" || bad "$1: A says" "$(state A), not $2"
	until_ok 30 is B "$3" && ok "$1: B says $3" || bad "$1: B says" "$(state B), not $3"
}
case $PART in
wrong)
key B 'another key that is wrong'; uci B 198.51.100.1 "$B4,$B6" "$A4,$A6" '"cortex_local_id": "203.0.113.1"'; reload
say "a wrong key" key key
t "a wrong key: nothing goes over" not across
key B "$KEY"; good '' '"cortex_dpd": "20"'; reload
t "the right key again" both
uci A 203.0.113.1 "$A4" "192.168.77.0/24"; uci B 198.51.100.1 "$B4" "$A4"; reload
say "other networks" nets nets
uci A 203.0.113.1 "$A4" "$B4" '"cortex_local_id": "office-a"'; uci B 198.51.100.1 "$B4" "$A4"; reload
say "another ID" key id
good; reload
t "right again" both
;;
ciphers)
M='"cortex_manual": "1"'
good "$M, \"cortex_ike_enc\": \"aes256\", \"cortex_ike_dh\": \"ecp384\"" "$M, \"cortex_ike_enc\": \"aes128\""; reload
say "no common encryption" ike ike
good "$M, \"cortex_esp_hash\": \"sha512\"" "$M"; reload
say "no common encryption for the data" esp esp
good "$M, \"cortex_esp_enc\": \"aes256gcm16\", \"cortex_esp_dh\": \"ecp256\", \"cortex_ike_enc\": \"aes256gcm16\", \"cortex_ike_dh\": \"x25519\"" "$M, \"cortex_esp_enc\": \"aes256gcm16\", \"cortex_esp_dh\": \"ecp256\", \"cortex_ike_enc\": \"aes256gcm16\", \"cortex_ike_dh\": \"x25519\""; reload
t "AES-GCM by choice: connected" both
t "AES-GCM by choice: the LANs reach each other" across
;;
networks)
# networks in pairs, and everything with routes
ip -n B addr add 192.168.21.1/24 dev lan; ip -n lanB addr add 192.168.21.2/24 dev e0
for how in pairs any; do
	uci A 203.0.113.1 "$A4" "$B4,192.168.21.0/24" "\"cortex_selectors\": \"$how\""; uci B 198.51.100.1 "$B4,192.168.21.0/24" "$A4" "\"cortex_selectors\": \"$how\""; iface A; iface B; reload
	t "$how: connected" both
	t "$how: the first network" across
	t "$how: the second network" until_ok 10 ip netns exec lanA ping -c1 -W2 192.168.21.2
done

;;
names)
# a name whose address changes
uci A b.example.net "$A4" "$B4" '"cortex_remote_id": "office-b", "cortex_dpd": "5"'; uci B '' "$B4" "$A4" '"cortex_local_id": "office-b", "cortex_remote_id": "198.51.100.1"'; iface A; iface B; reload
t "by name, the other side waits" both
t "by name: the LANs reach each other" across
name 203.0.113.7; ip -n B addr add 203.0.113.7/24 dev wan; ip -n B addr del 203.0.113.1/24 dev wan; ip -n B addr replace 203.0.113.7/24 dev wan; ip -n B route replace default via 203.0.113.254; netd B 203.0.113.7 20; prog B reload
t "the address behind the name changed: connected again" until_ok 80 across
echo > /run/hosts; ctl A --terminate --ike ipsec1 --force >/dev/null 2>&1; uci A b.example.net "$A4" "$B4" '"cortex_remote_id": "office-b", "cortex_dpd": "6"'; prog A reload
until_ok 40 is A name && ok "a name without an address: A says name" || bad "a name without an address" "$(state A)"
name 203.0.113.7
t "the name is there again: connected" both 60

;;
nat)
# A goes behind the NAT of its provider. Another address for B, and both are quiet first: the NAT knows nothing of them
uci A 203.0.113.7 "$A4" "$B4" '"disabled": "1"'; uci B '' "$B4" "$A4" '"cortex_local_id": "office-b", "cortex_remote_id": "office-a"'; reload; sleep 1
ip -n B addr add 203.0.113.7/24 dev wan; ip -n B addr del 203.0.113.1/24 dev wan; ip -n B addr replace 203.0.113.7/24 dev wan; ip -n B route replace default via 203.0.113.254; netd B 203.0.113.7 20
ip netns exec net nft 'table ip cg { chain p { type nat hook postrouting priority 100; oifname "isp2" ip saddr 198.51.100.0/24 masquerade; }; }'
netd A 100.64.1.2 10; uci A 203.0.113.7 "$A4" "$B4"; prog A reload
is A local_id && ok "behind CGNAT A needs an ID" || bad "behind CGNAT A needs an ID" "$(state A)"
uci A 203.0.113.7 "$A4" "$B4" '"cortex_local_id": "office-a", "cortex_remote_id": "office-b"'; uci B '' "$B4" "$A4" '"cortex_local_id": "office-b", "cortex_remote_id": "office-a"'; reload
t "behind CGNAT: connected" both 60
t "behind CGNAT: the LANs reach each other" across
ctl A --list-sas | grep -q 'TUNNEL-in-UDP' && ok "behind CGNAT: the data goes in UDP" || bad "behind CGNAT: in UDP" "$(ctl A --list-sas)"
netd B 100.64.9.9 20; [ "$(code B 'print(k.status().sites.ipsec1.problem)')" = both_shared ] && ok "both behind CGNAT: the page says so" || bad "both behind CGNAT" "$(state B)"; netd B 203.0.113.7 20

# no answer
for p in $(ip netns pids B); do kill -9 $p 2>/dev/null; done; ip -n B addr del 203.0.113.7/24 dev wan
uci A 203.0.113.7 "$A4" "$B4" '"cortex_local_id": "office-a", "cortex_remote_id": "office-b", "cortex_dpd": "7"'; prog A reload
until_ok 60 is A silent && ok "no answer: A says silent" || bad "no answer" "$(state A)"
uci A 203.0.113.7 "$A4" "$B4" '"cortex_local_id": "office-a", "cortex_remote_id": "office-b", "disabled": "1"'; prog A reload
[ -z "$(ctl A --list-conns)" ] && ok "switched off: nothing of it is left" || bad "switched off" "$(ctl A --list-conns)"

;;
devices)
# the VPN of phones and computers on A, at the same time. The phone is out on the Internet
SERVER='"ikev2": { ".type": "interface", "proto": "ikev2", "addresses": [ "192.168.8.1/24" ], "cortex_endpoint": "198.51.100.1", "cortex_all": "1" }, "ikev2_phone": { ".type": "ikev2_ikev2", "description": "Phone", "type": "other", "address": "192.168.8.2" }'
uci A 203.0.113.1 "$A4,192.168.8.0/24,$A6" "$B4,$B6"; S2=$SERVER; SERVER=; uci B 198.51.100.1 "$B4,$B6" "$A4,192.168.8.0/24,$A6"; iface A; iface B

eval "$(prog A env)"; ip -n A link add ikev2 mtu "$IKEV2_MTU" type xfrm if_id "$IKEV2_IFID"; ip -n A addr add 192.168.8.1/24 dev ikev2; ip -n A link set ikev2 up
reload
t "the tunnel is there with the VPN of devices" both
t "a profile for the phone" prog A make ikev2_phone other
ip netns add dev; ip -n dev link set lo up; link net out0 dev e0; ip -n net addr add 10.0.0.1/24 dev out0; ip -n dev addr add 10.0.0.2/24 dev e0; ip -n dev route add default via 10.0.0.1
mkdir -p /run/c/private /run/c/x509 /run/c/x509ca
u() { "$UCODE" -L "$L/ucode/*.so" -e "import { readfile } from 'fs'; const p = json(readfile('/run/A/var/run/ikev2/out/ikev2_phone')); print($1);"; }
u 'b64dec(p.data)' > /run/c/p12; pw=$(u p.password)
openssl pkcs12 -in /run/c/p12 -passin "pass:$pw" -nodes -nocerts 2>/dev/null > /run/c/private/k.pem
openssl pkcs12 -in /run/c/p12 -passin "pass:$pw" -nokeys -clcerts 2>/dev/null > /run/c/x509/c.pem
openssl pkcs12 -in /run/c/p12 -passin "pass:$pw" -nokeys -cacerts 2>/dev/null > /run/c/x509ca/ca.pem
cat > /run/c/strongswan.conf <<C
charon { install_virtual_ip = yes
 plugins { vici { socket = unix:///run/c/vici } } }
swanctl { socket = unix:///run/c/vici }
C
cat > /run/c/swanctl.conf <<C
connections { v { version = 2
 remote_addrs = 198.51.100.1
 vips = 0.0.0.0
 proposals = aes256-sha256-ecp256
 local { auth = pubkey
  certs = c.pem }
 remote { auth = pubkey
  id = 198.51.100.1 }
 children { v { remote_ts = 0.0.0.0/0
  esp_proposals = aes128-sha256-ecp256 } } } }
C
phone() { STRONGSWAN_CONF=/run/c/strongswan.conf SWANCTL_DIR=/run/c ip netns exec dev sh -c 'mount -t tmpfs none "$0"; exec "$@"' "$S/run" "$@"; }
phone "$CHARON" >/dev/null 2>&1 &
until_ok 20 test -S /run/c/vici; phone "$CTL" --load-all --file /run/c/swanctl.conf >/dev/null 2>&1
t "the phone connects" phone "$CTL" --initiate --child v --timeout 15
t "the phone reaches the LAN at home" ip netns exec dev ping -c1 -W2 -I 192.168.8.2 192.168.10.2
t "the phone reaches the other site, through both tunnels" ip netns exec dev ping -c1 -W2 -I 192.168.8.2 192.168.20.2
t "the two LANs reach each other meanwhile" across
o=$(code A 'const s = k.status(); print(s.sites.ipsec1.since != null, s.devices.ikev2_phone.since != null)'); [ "$o" = truetrue ] && ok "the page shows both" || bad "the page shows both" "$o"
TAG=ffeeddccbbaa9988; KEY='the new key of A'; key A "$KEY"; uci A 203.0.113.1 "$A4,192.168.8.0/24,$A6" "$B4,$B6" '"cortex_dpd": "5"'; sed -i "s|\"network\": {|& $S2,|" /run/A/uci.json; prog A reload; sleep 2
t "the phone stays when the tunnel gets another key" ip netns exec dev ping -c1 -W2 -I 192.168.8.2 192.168.10.2
t "and the tunnel is down" not across
key B "$KEY"; uci A 203.0.113.1 "$A4,192.168.8.0/24,$A6" "$B4,$B6"; uci B 198.51.100.1 "$B4,$B6" "$A4,192.168.8.0/24,$A6"; reload
t "without the VPN of devices the tunnel comes back" both
[ "$(ctl A --list-conns | grep -c phone)" = 0 ] && ok "nothing of the phone is left" || bad "the phone is left"
;;
changes)
# A calls with the VPN of devices on, whose network is in the tunnel; B waits for whoever has the ID
IDS='"cortex_local_id": "office-a", "cortex_remote_id": "office-b", "cortex_dpd": "5"'; LA="192.168.8.0/24,$A4"
PHONE='"ikev2_phone": { ".type": "ikev2_ikev2", "description": "Phone", "type": "other", "address": "192.168.8.2" }'
VPN='"ikev2": { ".type": "interface", "proto": "ikev2", "addresses": [ "192.168.8.1/24" ], "cortex_endpoint": "vpn.example.net" }'
OTHER='"ipsec2": { ".type": "interface", "proto": "ipsec", "cortex_remote": "203.0.113.99", "cortex_key": "'$TAG'", "local_nets": [ "192.168.10.0/24" ], "remote_nets": [ "192.168.99.0/24" ] }'
NET8='{ "interface": "ikev2", "proto": "ikev2", "up": true, "ipv4-address": [ { "address": "192.168.8.1", "mask": 24 } ] }'
eval "$(prog A env)"
vpn_on() { ip -n A link add ikev2 mtu "$IKEV2_MTU" type xfrm if_id "$IKEV2_IFID"; ip -n A addr add 192.168.8.1/24 dev ikev2; ip -n A link set ikev2 up; }
a() { SERVER=$1; NETS=$2; uci A 203.0.113.1 "$LA" "$B4" "$IDS"; netd A ${3:-198.51.100.1} 10; SERVER=; NETS=; }
src() { ip -n A route show dev ipsec1 | sed -n '/metric/d; s/.* src \([0-9.]*\).*/\1/p'; }
id() { ctl A --list-sas --raw | sed -n 's/.*ipsec1 {uniqueid=\([0-9]*\).*state=ESTABLISHED.*/\1/p'; }
same() {	# same WHAT: nobody started the tunnel again, and the LANs and the router itself reach the other side
	t "$1: the LANs reach each other" across
	t "$1: the router itself reaches the other LAN" ip netns exec A ping -c1 -W2 192.168.20.2
	[ -n "$ID" ] && [ "$(id)" = "$ID" ] && ok "$1: it is the same connection" || bad "$1: another connection" "$ID, then $(id)"
	[ "$(src)" = 192.168.10.1 ] && ok "$1: the router's address there is the LAN's" || bad "$1: the router's address there" "$(ip -n A route show dev ipsec1)"
}
vpn_on; a "$VPN" "$NET8"; uci B '' "$B4" "$LA" '"cortex_local_id": "office-b", "cortex_remote_id": "office-a", "cortex_dpd": "5"'; iface A; iface B; reload
t "with the network of the devices' VPN: connected" both 40; ID=$(id)
same "with the VPN of devices"
a "$VPN, $PHONE" "$NET8"; prog A reload; same "a device was added"
t "a profile for it" prog A make ikev2_phone other; same "it got a profile"
a "$VPN" "$NET8"; prog A reload; same "the device was removed"
# as the first version had set it: the route goes with the address
ip -n A route replace 192.168.20.0/24 dev ipsec1 src 192.168.8.1
a '' ''; ip -n A link del ikev2
t "the VPN of devices goes: the LANs reach each other before anybody does a thing" across
prog A follow; same "the VPN of devices is off"
prog A reload; same "the VPN of devices is off, and the settings are read"
vpn_on; a "$VPN" "$NET8"; prog A reload; same "the VPN of devices is on again"
a "$VPN, $OTHER" "$NET8"; prog A reload; same "another tunnel was added"
a "$VPN" "$NET8"; prog A reload; same "the other tunnel was removed"
sed -i 's/"interface": "lan"/"interface": "home"/' /run/A/net.json; prog A reload; same "the LAN has another name"
a "$VPN" "$NET8"
ip -n A addr del 192.168.10.1/24 dev lan; [ -z "$(src)" ] || bad "the kernel keeps the route without its address" "$(src)"
ip -n A addr add 192.168.10.1/24 dev lan
t "the LAN was away: the LANs reach each other before anybody does a thing" across
prog A reload; same "the LAN was away"
ip -n A route del 192.168.20.0/24 dev ipsec1 src 192.168.10.1
for i in $(seq 30); do [ -z "$(src)" ] || break; sleep 0.5; done
same "a route went and nobody told: the service sees it"
# the address of the Internet side changes
ip -n A addr add 198.51.100.5/24 dev wan; ip -n A addr del 198.51.100.1/24 dev wan; ip -n A addr replace 198.51.100.5/24 dev wan; ip -n A route replace default via 198.51.100.254
a "$VPN" "$NET8" 198.51.100.5; at=$(date +%s); prog A reload
t "another address on the Internet side: the LANs reach each other" until_ok 60 across
echo "     after $(($(date +%s) - at)) s, $([ "$(id)" = "$ID" ] && echo the same || echo another) connection"; both; ID=$(id)
same "another address on the Internet side"
# the line is dead: the page says so before the daemon gives up, and it goes on by itself
quiet() { code A 'print(k.status().sites.ipsec1.quiet ?? "down")'; }
[ "$(quiet)" = false ] && ok "a good line: nothing is said" || bad "a good line" "$(quiet)"
ip netns exec net nft 'table ip dead { chain f { type filter hook forward priority 0; drop; }; }'; at=$(date +%s)
for i in $(seq 60); do [ "$(quiet)" != true ] || break; sleep 0.5; done
[ "$(quiet)" = true ] && ok "a dead line: the page says so after $(($(date +%s) - at)) s (asked every 5 s)" || bad "a dead line" "$(quiet)"
ip netns exec net nft delete table ip dead
for i in $(seq 80); do [ "$(quiet)" != false ] || break; sleep 0.5; done
[ "$(quiet)" = false ] && ok "the line is back: nothing is said any more" || bad "the line is back" "$(quiet)"
same "the line was dead for a moment"
;;
forged)
# somebody on the way changes packets: none gets through, and the kernel counts each
. "$here/forged.sh"
for c in aes128:aes128 aes256:aes256 gcm:aes256gcm16; do
	e="\"cortex_manual\": \"1\", \"cortex_esp_enc\": \"${c#*:}\""
	good "$e" "$e"; reload; t "${c%:*}: connected" both 40; t "${c%:*}: the LANs reach each other" across
	forged net isp1 B "${c%:*}" ip netns exec lanA ping -q -c5 -i0.05 -W0.5 192.168.20.2
done
;;
esac

[ "$(plain)" = 0 ] && ok "$PART: nothing of the LANs was ever seen on the way in the clear" || bad "packets in the clear on the way" "$(plain)"
o=$(grep -rlF "$KEY" /run/A /run/B 2>/dev/null | sort | tr '\n' ' '); [ "$PART" = devices ] || [ "$o" = "/run/A/etc/ikev2/psk/$TAG /run/B/etc/ikev2/psk/$TAG " ] && ok "the key is in its own file only" || bad "the key is in" "$o"
find /run/A /run/B -path '*psk*' -perm /077 | grep -q . && bad "others can read a key" || ok "only root reads the keys"
[ -z "$LOGS" ] || cat /run/A/watch.log /run/B/watch.log > "$LOGS/watch-$PART.log"
[ $fail = 0 ] || { echo "$fail failed"; exit 1; }
