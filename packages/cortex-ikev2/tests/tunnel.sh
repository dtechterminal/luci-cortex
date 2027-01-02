#!/bin/sh
# The IKEv2 VPN, strongSwan to strongSwan, on this computer: a router with the
# package's own module and program, the Internet with a NAT in it, a host in the
# LAN and a device outside that asks for what iPhone, Windows and Android ask
# for. Everything is in namespaces of its own; nothing here needs root.
#
# Needs: STRONGSWAN=<prefix of a strongSwan 6 with openssl, vici, swanctl>,
# ucode, a kernel with XFRM interfaces, openssl, nft, iproute2. Skipped, and
# said so, without them.
here=$(cd "$(dirname "$0")" && pwd); pkg=$(dirname "$here")
H=${UCODE_HOST:-$pkg/../../openwrt/staging_dir/hostpkg}; UCODE=${UCODE:-$H/bin/ucode}; L=$H/lib
S=${STRONGSWAN:-}
CHARON=$(find "$S" -name charon -type f -perm -u+x 2>/dev/null | head -n1); CTL=$(find "$S" -name swanctl -type f -perm -u+x 2>/dev/null | head -n1)
[ -n "$S" ] && [ -x "$CHARON" ] && [ -x "$CTL" ] || { echo "skip the IKEv2 tunnel (no STRONGSWAN)"; exit 0; }
[ -x "$UCODE" ] && command -v nft >/dev/null && command -v openssl >/dev/null || { echo "skip the IKEv2 tunnel (no ucode, nft or openssl)"; exit 0; }
if [ "${IKEV2_APART:-}" != 1 ]; then
	unshare -Urn ip link add x type xfrm if_id 1 2>/dev/null || { echo "skip the IKEv2 tunnel (this kernel has no xfrm interface)"; exit 0; }
	IKEV2_APART=1 exec unshare -Urnmpf --kill-child=KILL --mount-proc sh "$0" "$@"
fi
mount -t tmpfs none /run; mkdir -p /run/netns /run/r/etc /run/r/var/run /run/r/var/lock /run/c/private /run/c/x509 /run/c/x509ca /run/lib/cortex
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=$((fail + 1)); [ -z "${2:-}" ] || echo "$2" | sed 's/^/     /' | tail -n "${3:-12}"; }
t() { local what=$1; shift; if out=$("$@" 2>&1); then ok "$what"; else bad "$what" "$out"; fi; }
not() { ! "$@"; }

# lan (192.168.1.2) - router - net (NAT for the device) - dev (10.0.0.2)
for n in lan router net dev; do ip netns add $n; ip -n $n link set lo up; done
link() { ip link add $2 netns $1 type veth peer name $4 netns $3; ip -n $1 link set $2 up; ip -n $3 link set $4 up; }
link lan e0 router lan; link router wan net r; link net out0 dev e0
ip -n lan addr add 192.168.1.2/24 dev e0; ip -n lan route add default via 192.168.1.1
ip -n router addr add 192.168.1.1/24 dev lan; ip -n router addr add 198.51.100.1/24 dev wan; ip -n router route add default via 198.51.100.254
ip -n router addr add 2001:db8:5::1/64 dev wan nodad; ip -n router addr add 2001:db8:1:2::1/64 dev lan nodad; ip -n router route add default via 2001:db8:5::ff
ip -n lan addr add 2001:db8:1:2::2/64 dev e0 nodad; ip -n lan route add default via 2001:db8:1:2::1
ip -n net addr add 198.51.100.254/24 dev r; ip -n net addr add 10.0.0.1/24 dev out0; ip -n net addr add 203.0.113.9/32 dev lo
ip -n net addr add 2001:db8:5::ff/64 dev r nodad; ip -n net addr add 2001:db8:6::1/64 dev out0 nodad; ip -n net route add 2001:db8:1::/48 via 2001:db8:5::1
ip -n dev addr add 10.0.0.2/24 dev e0; ip -n dev route add default via 10.0.0.1
ip -n dev addr add 2001:db8:6::2/64 dev e0 nodad; ip -n dev route add default via 2001:db8:6::1
for n in router net; do ip netns exec $n sh -c 'echo 1 > /proc/sys/net/ipv4/ip_forward; echo 1 > /proc/sys/net/ipv6/conf/all/forwarding'; done
# the Internet: NAT for the device, and a count of what may never be seen there
ip netns exec net nft -f - <<N
table ip n {
	chain p {
		type nat hook postrouting priority 100
		oifname "r" ip saddr 10.0.0.0/24 masquerade
	}
}
table inet w {
	counter plain {
	}
	chain f {
		type filter hook prerouting priority -300
		ip saddr { 192.168.1.0/24, 192.168.8.0/24 } counter name plain
		ip daddr { 192.168.1.0/24, 192.168.8.0/24 } counter name plain
		ip6 saddr 2001:db8:1:2::/64 ip6 daddr 2001:db8:1:2::/64 counter name plain
	}
}
N
plain() { ip netns exec net nft list counter inet w plain | sed -n 's/.*packets \([0-9]*\).*/\1/p'; }
# the router's own firewall, as the page sets it: masquerade to the Internet
ip netns exec router nft -f - <<N
table ip n {
	chain p {
		type nat hook postrouting priority 100
		oifname "wan" masquerade
	}
}
N

# the router
for m in ikev2 ipsec vici; do ln -s "$pkg/files/lib/cortex/$m.uc" /run/lib/cortex/$m.uc; done
# the real one, but the crontab and the router's own number
sed 's/^export function \(crontab_update\|router_seed\|spread\)(/function real_\1(/' "$pkg/../cortex-common/files/lib/cortex/common.uc" > /run/lib/cortex/common.uc
cat >> /run/lib/cortex/common.uc <<C
export function crontab_update() { return { ok: true }; };
export function router_seed() { return 'x'; };
export function spread() { return 0; };
C
${CC:-cc} -O1 -w -o /run/keys "$pkg/src/ikev2-keys.c" -lcrypto || exit 1
cat > /run/prog <<P
#!/bin/sh
exec "$UCODE" -L "$here/stubs/*.uc" -L "/run/lib/*.uc" -L "$L/ucode/*.so" "$pkg/files/cortex-ikev2" "\$@"
P
printf '#!/bin/sh\necho "$1" >> /run/ip6share.log\n' > /run/ip6share
chmod +x /run/prog /run/ip6share
export IKEV2_ROOT=/run/r IKEV2_KEYS=/run/keys IKEV2_CHARON=$CHARON IKEV2_SWANCTL=$CTL IKEV2_PROGRAM=/run/prog IKEV2_IP6SHARE=/run/ip6share IKEV2_UCI=/run/uci.json IKEV2_NET=/run/net.json LD_LIBRARY_PATH=$L${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
R=/run/r/var/run/ikev2
settings() {	# settings ALL [sed]
	cat > /run/uci.json <<U
{ "network": {
  "ikev2": { ".type": "interface", "proto": "ikev2", "addresses": [ "192.168.8.1/24" ], "cortex_endpoint": "${END-198.51.100.1}", "cortex_all": "$1", "cortex_ip6share": "1" },
  "ikev2_phone": { ".type": "ikev2_ikev2", "description": "Anna's <phone> & 'co'", "type": "apple", "address": "192.168.8.2", "cortex_v6_id": "1" },
  "ikev2_pc": { ".type": "ikev2_ikev2", "description": "PC", "type": "windows", "address": "192.168.8.3", "cortex_v6_id": "2" },
  "ikev2_droid": { ".type": "ikev2_ikev2", "description": "Droid", "type": "android", "address": "192.168.8.4", "cortex_v6_id": "3" } },
  "dhcp": { "d": { ".type": "dnsmasq", "domain": "lan" } } }
U
	[ -z "${2:-}" ] || sed -i "$2" /run/uci.json
}
cat > /run/net.json <<N
{ "interface": [
  { "interface": "wan", "up": true, "ipv4-address": [ { "address": "198.51.100.1", "mask": 24 } ], "ipv6-address": [ { "address": "2001:db8:5::1", "mask": 64 } ] },
  { "interface": "lan", "up": true, "ipv4-address": [ { "address": "192.168.1.1", "mask": 24 } ], "ipv6-prefix-assignment": [ { "address": "2001:db8:1:2::", "local-address": { "address": "2001:db8:1:2::1", "mask": 64 } } ] } ] }
N
on() { ip netns exec "$1" sh -c "mount -t tmpfs none '$S/run' 2>/dev/null; $2"; }
mkdir -p "$S/run"
settings 1
# what netifd does with the protocol's answer (files/ikev2.proto)
eval "$(/run/prog env)"
ip -n router link add ikev2 mtu "$IKEV2_MTU" type xfrm if_id "$IKEV2_IFID"; ip -n router addr add 192.168.8.1/24 dev ikev2; ip -n router link set ikev2 up
# twice at once, as the service and the web page may: one CA comes out
t "the router makes its keys and settings" ip netns exec router sh -c '/run/prog prepare & /run/prog prepare && wait $! && openssl verify -CAfile /run/r/etc/ikev2/ca.crt /run/r/etc/ikev2/server.crt'
printf 'charon {\n filelog {\n  f {\n   path = /run/router.log\n   default = 1\n   cfg = 2\n  }\n }\n}\n' >> $R/strongswan.conf
on router "STRONGSWAN_CONF=$R/strongswan.conf exec '$CHARON'" > /dev/null 2>&1 &
t "the service takes its settings" ip netns exec router /run/prog load
for d in phone:apple pc:windows droid:android; do
	t "a profile for ${d#*:}" ip netns exec router /run/prog make "ikev2_${d%:*}" "${d#*:}"
	cp "$R/out/ikev2_${d%:*}" "/run/${d%:*}.json"
done

# the device outside
cat > /run/c/strongswan.conf <<C
charon { install_routes = no
 install_virtual_ip = yes
 retransmit_tries = 2
 retransmit_timeout = 1
 plugins { vici { socket = unix:///run/c/vici } } }
swanctl { socket = unix:///run/c/vici }
C
on dev "STRONGSWAN_CONF=/run/c/strongswan.conf exec '$CHARON'" > /run/dev.log 2>&1 &
ctl() { STRONGSWAN_CONF=/run/c/strongswan.conf SWANCTL_DIR=/run/c ip netns exec dev "$CTL" "$@"; }
rctl() { STRONGSWAN_CONF=$R/strongswan.conf SWANCTL_DIR=$R ip netns exec router "$CTL" "$@"; }
u() { "$UCODE" -L "$L/ucode/*.so" -e "import { readfile } from 'fs'; const p = json(readfile('$1')); print($2);"; }
RID=$(cat /run/r/etc/ikev2/id)
use() {	# use NAME: take the key out of its profile, as the system does
	rm -f /run/c/private/* /run/c/x509/* /run/c/x509ca/*
	case "$(u /run/$1.json p.type)" in
		apple) u /run/$1.json 'b64dec(p.data)' > /run/$1.xml
			pw=$(sed -n '/<key>Password</{n;s/.*<string>\(.*\)<.*/\1/p}' /run/$1.xml)
			sed -n '/pkcs12</,/<data>/s/.*<data>\(.*\)<.*/\1/p' /run/$1.xml | openssl base64 -d -A > /run/$1.p12
			[ -s /run/$1.p12 ] || sed -n '/<data>/s/.*<data>\(.*\)<.*/\1/p' /run/$1.xml | tail -n1 | openssl base64 -d -A > /run/$1.p12 ;;
		windows) u /run/$1.json 'b64dec(p.data)' > /run/$1.ps1
			pw=$(sed -n "s/.*FromBase64String('[^']*'), '\([^']*\)'.*/\1/p" /run/$1.ps1); sed -n "s/.*FromBase64String('\([^']*\)').*/\1/p" /run/$1.ps1 | openssl base64 -d -A > /run/$1.p12 ;;
		*) pw=$(u /run/$1.json p.password); u /run/$1.json 'b64dec(p.data)' > /run/$1.p12 ;;
	esac
	openssl pkcs12 -in /run/$1.p12 -passin "pass:$pw" -nodes -nocerts 2>/dev/null > /run/c/private/k.pem
	openssl pkcs12 -in /run/$1.p12 -passin "pass:$pw" -nokeys -clcerts 2>/dev/null > /run/c/x509/c.pem
	openssl pkcs12 -in /run/$1.p12 -passin "pass:$pw" -nokeys -cacerts 2>/dev/null > /run/c/x509ca/ca.pem
}
conn() {	# conn LOCAL-ID REMOTE-ID IKE ESP [ADDRESS]; LOST=1: the connection before just broke off
	cat > /run/c/swanctl.conf <<C
connections { v { version = 2
 remote_addrs = ${5:-198.51.100.1}
 vips = 0.0.0.0, ::
 proposals = $3
 local { auth = pubkey
  certs = c.pem
  ${1:+id = $1} }
 remote { auth = pubkey
  id = $2 }
 children { v { remote_ts = 0.0.0.0/0, ::/0
  esp_proposals = $4 } } } }
C
	if [ "${LOST:-}" = 1 ]; then
		ip netns exec dev nft 'table inet lost { chain o { type filter hook output priority 0; udp dport { 500, 4500 } drop; }; }'
		ctl --terminate --ike v --force --timeout 1 >/dev/null 2>&1
		ip netns exec dev nft delete table inet lost
	else
		ctl --terminate --ike v --force >/dev/null 2>&1
	fi
	ctl --load-all --clear --file /run/c/swanctl.conf >/dev/null 2>&1
	ctl --initiate --child v --timeout 15
}
ping4() { ip netns exec "$1" ping -c1 -W2 ${3:+-I $3} "$2"; }
inside() {	# inside WHAT LAST CIPHER
	local v4=192.168.8.$2 v6=2001:db8:1:2::f:2:$(($2 - 1)) o
	# the routes of the system's VPN: everything that is not for the router itself
	ip -n dev route replace 192.168.0.0/16 dev e0 via 10.0.0.1 src $v4 2>/dev/null; ip -n dev route replace 203.0.113.0/24 via 10.0.0.1 src $v4
	t "$1: reaches the LAN" ping4 dev 192.168.1.2 $v4
	t "$1: reaches the router" ping4 dev 192.168.8.1 $v4
	t "$1: reaches the Internet through the router" ping4 dev 203.0.113.9 $v4
	t "$1: the LAN reaches it" ping4 lan $v4
	ip -n router -6 route replace $v6/128 dev ikev2
	ip -n router neigh replace proxy $v6 dev lan; ip netns exec router sh -c 'echo 1 > /proc/sys/net/ipv6/conf/lan/proxy_ndp'
	ip -n dev -6 route replace 2001:db8:1:2::/64 via 2001:db8:6::1 src $v6
	t "$1: reaches the LAN over IPv6" ip netns exec dev ping -6 -c1 -W3 -I $v6 2001:db8:1:2::2
	o=$(ip netns exec router "$UCODE" -L "$here/stubs/*.uc" -L "/run/lib/*.uc" -L "$L/ucode/*.so" -e "
		import * as v from 'cortex.ikev2'; const s = v.status(); let d = filter(keys(s.devices), (k) => s.devices[k].since != null);
		print(join(' ', d), '|', s.devices[d[0]]?.cipher, '|', s.devices[d[0]]?.from, '|', s.devices[d[0]]?.rx > 0 && s.devices[d[0]]?.tx > 0, '|', s.error);" 2>&1)
	case "$o" in "$3|198.51.100.254|true|") ok "$1: the page shows $o" ;; *) bad "$1: the page shows something else" "$o, not $3|198.51.100.254|true|" ;; esac
}

use phone
o=$(grep -c '<string>VPN Anna.s &lt;phone&gt; &amp; .co.</string>' /run/phone.xml)
[ "$o" -ge 3 ] && ok "iPhone: the name is text in the profile" || bad "iPhone: the name in the profile" "$(grep VPN /run/phone.xml)"
if command -v python3 >/dev/null; then t "iPhone: the profile can be read" python3 -I -c "
import plistlib,sys; p = plistlib.load(open('/run/phone.xml','rb')); v = p['PayloadContent'][2]; i = v['IKEv2']
assert v['PayloadType'] == 'com.apple.vpn.managed' and i['RemoteAddress'] == '198.51.100.1' and i['RemoteIdentifier'] == '$RID' and i['LocalIdentifier'] == 'phone.$RID'
assert i['PayloadCertificateUUID'] == p['PayloadContent'][1]['PayloadUUID'] and i['ExtendedAuthEnabled'] == 0"; fi
t "iPhone: connects" conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256
inside iPhone 2 "ikev2_phone|AES_CBC 128 HMAC_SHA2_256_128"
t "iPhone: connects again" conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256
t "iPhone: has the same address" ping4 dev 192.168.1.2 192.168.8.2
t "iPhone: new keys for the connection" ctl --rekey --ike v
t "iPhone: new keys for the data" ctl --rekey --child v
sleep 1
t "iPhone: still reaches the LAN" ping4 dev 192.168.1.2 192.168.8.2
ip -n dev -6 route replace 2001:db8:5::/64 via 2001:db8:6::1
t "iPhone: connects over IPv6" conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256 2001:db8:5::1
t "iPhone: reaches the LAN then" ping4 dev 192.168.1.2 192.168.8.2
LOST=1
t "iPhone: lost the connection, comes back over IPv4" conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256
t "iPhone: reaches the LAN at once" ping4 dev 192.168.1.2 192.168.8.2
t "iPhone: lost it again, comes back over IPv6" conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256 2001:db8:5::1
t "iPhone: reaches the LAN at once then, too" ping4 dev 192.168.1.2 192.168.8.2
LOST=
# the lost ones end: what the living one uses stays
ID=$(rctl --list-sas --raw | sed -n 's/.*uniqueid=\([0-9]*\).*/\1/p' | sort -n | tail -n1)
for i in $(rctl --list-sas --raw | sed -n 's/.*uniqueid=\([0-9]*\).*/\1/p'); do [ "$i" = "$ID" ] || rctl --terminate --ike-id $i --force --timeout 1 >/dev/null 2>&1; done
t "iPhone: still does when the lost one has ended" ping4 dev 192.168.1.2 192.168.8.2

use pc
t "Windows: connects" conn "" %any aes256-sha256-ecp256 aes128-sha256-ecp256
inside Windows 3 "ikev2_pc|AES_CBC 128 HMAC_SHA2_256_128"

use droid
t "Android: connects" conn droid.$RID 198.51.100.1 aes256ctr-aes256-aes128ctr-aes128-sha512-sha384-sha256-prfsha512-prfsha256-modp4096-x25519-modp3072-modp2048,chacha20poly1305-aes256gcm16-aes128gcm16-prfsha512-prfsha256-modp4096-x25519 \
	aes256ctr-aes256-aes192-aes128-sha512-sha384-sha256,chacha20poly1305-aes256gcm16-aes128gcm16
inside Android 4 "ikev2_droid|AES_CBC 128 HMAC_SHA2_256_128"
t "a device with AES-GCM only: connects" conn droid.$RID 198.51.100.1 aes256gcm16-prfsha256-x25519 aes256gcm16
t "a device with AES-GCM only: reaches the LAN" ping4 dev 192.168.1.2 192.168.8.4

# somebody on the way changes packets of the device
. "$here/forged.sh"
for c in gcm:aes256gcm16 aes128:aes128-sha256 aes256:aes256-sha256; do
	[ "$c" = gcm:aes256gcm16 ] || t "changed packets, ${c%:*}: connected" conn droid.$RID 198.51.100.1 aes256-sha256-x25519 "${c#*:}"
	forged net out0 router "a device, ${c%:*}" ip netns exec dev ping -q -c5 -i0.05 -W0.5 -I 192.168.8.4 192.168.1.2
done

t "old ciphers for the connection are refused" not conn droid.$RID 198.51.100.1 aes128-sha1-modp1024,3des-sha1-modp1024 aes256-sha256
t "old ciphers for the data are refused" not conn droid.$RID 198.51.100.1 aes256-sha256-x25519 aes256-sha1,3des-sha1
t "the key of one device does not open another's name" not conn pc.$RID 198.51.100.1 aes256-sha256-x25519 aes256-sha256

[ "$(plain)" = 0 ] && ok "nothing of the networks was ever seen on the way in the clear" || bad "packets in the clear on the way" "$(plain)"

# a person takes a device out of the list while it is connected
t "Android: connects once more" conn droid.$RID 198.51.100.1 aes256-sha256-x25519 aes256-sha256
settings 1 '/ikev2_droid/s/"type"/"disabled": "1", "type"/'
t "the device is switched off" ip netns exec router /run/prog reload
sleep 1
t "its tunnel ends" not ping4 dev 192.168.1.2 192.168.8.4
t "it does not come back" not conn droid.$RID 198.51.100.1 aes256-sha256-x25519 aes256-sha256
t "nor as nobody in particular" not conn droid.$RID %any aes256-sha256-x25519 aes256-sha256
[ "$(cat /run/ip6share.log 2>/dev/null)" = apply ] && ok "cortex-ip6share hears of it once" || bad "cortex-ip6share" "$(cat /run/ip6share.log 2>&1)"

# removed, and later a device of the same name: the old profile stays out
settings 1
t "the device is switched on again" ip netns exec router /run/prog reload
t "its profile is good again" conn droid.$RID 198.51.100.1 aes256-sha256-x25519 aes256-sha256
settings 1 '/ikev2_droid/d; /ikev2_pc/s/},$/} },/'
t "the device is removed" ip netns exec router /run/prog reload
sleep 1
t "removed: its tunnel ends" not ping4 dev 192.168.1.2 192.168.8.4
[ ! -e /run/r/etc/ikev2/devices/ikev2_droid.crt ] && [ ! -e $R/out/ikev2_droid ] && ok "removed: its certificate is gone at once" || bad "removed: its certificate is still there"
settings 1
t "one of the same name is added" ip netns exec router /run/prog reload
t "the removed one's profile is refused" not conn droid.$RID 198.51.100.1 aes256-sha256-x25519 aes256-sha256
t "the new one gets a profile" ip netns exec router /run/prog make ikev2_droid android
t "the removed one's profile is still refused" not conn droid.$RID 198.51.100.1 aes256-sha256-x25519 aes256-sha256
cp $R/out/ikev2_droid /run/droid.json; use droid
t "the new one connects" conn droid.$RID 198.51.100.1 aes256-sha256-x25519 aes256-sha256

# another IPv6 prefix while a device is connected, and another device goes at the same time
use pc
t "Windows: connects once more" conn "" %any aes256-sha256-ecp256 aes128-sha256-ecp256
sed -i 's/2001:db8:1:2:/2001:db8:1:7:/g' /run/net.json
settings 1 '/ikev2_\(droid\|phone\)/s/"type"/"disabled": "1", "type"/'
t "a new IPv6 prefix: the settings are taken" ip netns exec router /run/prog reload
o=$(rctl --list-conns; rctl --list-pools); case "$o" in *ikev2_phone*) bad "the other device is out" "$o" ;; *2001:db8:1:7:*f:2:2*) ok "the other device is out, the new address is there" ;; *) bad "the new address" "$o" ;; esac
t "Windows: connects with the new prefix" conn "" %any aes256-sha256-ecp256 aes128-sha256-ecp256
sed -i 's/2001:db8:1:7:/2001:db8:1:2:/g' /run/net.json
settings 1 '/ikev2_droid/s/"type"/"disabled": "1", "type"/'
t "and the old prefix again" ip netns exec router /run/prog reload

use phone
t "the others still do" conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256
t "a new profile for iPhone" ip netns exec router /run/prog make ikev2_phone apple
t "ends the tunnel of the old one" not ping4 dev 192.168.1.2 192.168.8.2
t "and the old one does not connect any more" not conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256

# only the LAN through the VPN
settings 0
t "only the home network: new settings" ip netns exec router /run/prog reload
cp "$R/out/ikev2_phone" /run/phone.json; use phone
t "only the home network: connects" conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256
t "only the home network: reaches the LAN" ping4 dev 192.168.1.2 192.168.8.2
o=$(ctl --list-sas); case "$o" in *"192.168.1.0/24 192.168.8.0/24"*) ok "only the home network goes through it" ;; *) bad "only the home network" "$o" ;; esac

# the address of the Internet side changes: same CA, so the profile stays good
old=$(openssl x509 -in /run/r/etc/ikev2/ca.crt -noout -fingerprint)
END=vpn.example.net settings 1
t "another public name: new server certificate" ip netns exec router /run/prog reload
openssl x509 -in /run/r/etc/ikev2/server.crt -noout -ext subjectAltName | grep -q vpn.example.net && ok "it holds the new name" || bad "the new name"
[ "$old" = "$(openssl x509 -in /run/r/etc/ikev2/ca.crt -noout -fingerprint)" ] && ok "the CA is the same" || bad "another CA"
t "the profile still connects" conn phone.$RID $RID aes256-sha256-ecp256 aes128-sha256-ecp256

# a long name in letters of three bytes each
settings 1 's/"description": "[^"]*<[^"]*"/"description": "a मेरा मोबाइल फोन घर का नया है और यह"/'
t "a long name: profile" ip netns exec router /run/prog make ikev2_phone apple
u "$R/out/ikev2_phone" 'b64dec(p.data)' > /run/long.xml
t "a long name: no letter is cut in half" iconv -f UTF-8 -t UTF-16 -o /dev/null /run/long.xml
grep -q 'VPN a मेरा' /run/long.xml && ok "a long name: it is there" || bad "a long name" "$(grep VPN /run/long.xml)"
# a removed device's certificate goes with the weekly look
settings 1 '/ikev2_droid/d; /ikev2_pc/s/},$/} },/'
t "the weekly look" ip netns exec router /run/prog weekly

# the daemon dies: nothing may leave in the clear
before=$(plain)
pkill -KILL -f "$CHARON"; ip -n router xfrm state flush; ip -n router xfrm policy flush
ping4 lan 192.168.8.2 >/dev/null 2>&1
ping4 router 192.168.8.2 192.168.8.1 >/dev/null 2>&1
[ "$(plain)" = "$before" ] && ok "without the service the router sends nothing in the clear" || bad "packets in the clear after the service died"
find /run/r -name '*.key' -perm /077 | grep -q . && bad "a key others can read" || ok "only root reads the keys"
n=$(find /run/r/etc/ikev2 -type f | sed 's|.*/||' | sort | tr '\n' ' ')
[ "$n" = "ca.crt ca.key id ikev2_pc.crt ikev2_phone.crt server.crt server.key " ] && ok "no key of a device stays on the router" || bad "files of the router" "$n"
[ -z "$LOGS" ] || cp /run/router.log /run/dev.log "$LOGS"
[ $fail = 0 ] || { echo "$fail failed"; exit 1; }
