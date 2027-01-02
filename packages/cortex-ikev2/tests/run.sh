#!/bin/sh
# Host checks for cortex-ikev2: what is written in several files agrees (the
# module cortex.ikev2, the scripts, the Makefile, luci-app-cortex's page and its
# IPv6 plan), the settings ask for what the crypto chip does first, and the
# tunnels themselves (tunnel.sh, sites.sh: need STRONGSWAN, skipped without).
here=$(cd "$(dirname "$0")" && pwd); pkg=$(dirname "$here"); top=$(cd "$pkg/../.." && pwd); ui=$top/packages/luci-app-cortex
H=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}; UCODE=${UCODE:-$H/bin/ucode}
[ -x "$UCODE" ] || { echo "skip cortex-ikev2 (no ucode)"; exit 0; }
pass=0 fail=0
same() {
	if [ -n "$2" ] && [ "$2" = "$3" ]; then pass=$((pass + 1)); echo "ok   $1: $2"; else fail=$((fail + 1)); echo "FAIL $1: '$2' != '$3'"; fi
}
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; mkdir -p "$T/cortex"
for m in ikev2 ipsec vici; do ln -s "$pkg/files/lib/cortex/$m.uc" "$T/cortex/$m.uc"; done
# the crontab of this computer stays as it is
sed 's/^export function crontab_update(.*/export function crontab_update(line) { print(line ?? "-", "\\n"); return { ok: true }; };\nfunction unused(line, tag, path, install, lockdir) {/' "$top/packages/cortex-common/files/lib/cortex/common.uc" > "$T/cortex/common.uc"
cat > "$T/net.json" <<'J'
{ "interface": [
  { "interface": "wan", "up": true, "ipv4-address": [ { "address": "100.64.3.4", "mask": 10 } ], "ipv6-address": [] },
  { "interface": "lan", "up": true, "ipv4-address": [ { "address": "192.0.2.1", "mask": 24 } ], "ipv6-prefix-assignment": [ { "local-address": { "address": "2001:db8:1:2::1", "mask": 64 } } ] } ] }
J
cat > "$T/uci.json" <<'J'
{ "network": { "ikev2": { ".type": "interface", "proto": "ikev2", "addresses": [ "198.51.100.1/24" ] },
  "ikev2_phone_0a1b": { ".type": "ikev2_ikev2", "description": "Phone", "type": "apple", "address": "198.51.100.2", "cortex_v6_id": "1" } } }
J
mkdir -p "$T/r/var/lock"
export IKEV2_ROOT="$T/r" IKEV2_UCI="$T/uci.json" IKEV2_NET="$T/net.json" IKEV2_CHARON=/nonexistent
uc() { LD_LIBRARY_PATH="$H/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$UCODE" -L "$here/stubs/*.uc" -L "$T/*.uc" -L "$H/lib/ucode/*.so" -e "import * as k from 'cortex.ikev2'; import * as c from 'cortex.common'; $1" 2>&1; }
js() { sed -n "s|^const PROTO = '\([^']*\)', IFACE = '\([^']*\)';\$|\\$1|p" "$ui/htdocs/luci-static/resources/cortex/ikev2.js"; }
plan() { sed -n "s|^$1=||p" "$ui/root/usr/share/cortex/ip6plan.sh"; }

same 'the keys: Makefile IKEV2_DIR = DIR/' "$(sed -n 's/^IKEV2_DIR:=//p' "$pkg/Makefile")" "$(IKEV2_ROOT= uc 'print(k.DIR)')/"
same 'the protocol: PROTO = the page' "$(uc 'print(k.PROTO)')" "$(js 1)"
same 'the network: IFACE = the page' "$(uc 'print(k.IFACE)')" "$(js 2)"
same 'the protocol: PROTO = ip6plan.sh' "$(uc 'print(k.PROTO)')" "$(plan IKE_PROTO)"
same 'the devices: PROTO_ = ip6plan.sh' "$(uc 'print(k.PROTO)')_" "$(plan IKE_DEV)"
same 'the protocols: the service, netifd and the page know both' "$(uc 'import * as i from "cortex.ipsec"; print(join(" ", [ k.PROTO, i.PROTO, k.PROTO, i.PROTO, i.PROTO, i.PREFIX ]))')" \
	"$(sed -n 's/^\t\t\([a-z0-9]*\)) on=1 .*/\1/p' "$pkg/files/ikev2.init" | tr '\n' ' ')$(grep -o 'add_protocol [a-z0-9]*' "$pkg/files/ikev2.proto" | cut -d' ' -f2 | tr '\n' ' ')$(sed -n "s|^const SITE = '\([^']*\)';\$|\1 \1|p" "$ui/htdocs/luci-static/resources/cortex/ikev2.js")"
same 'the running VPN: the hotplug script looks for RUN' "$(IKEV2_ROOT= uc 'print(k.RUN)')/charon.vici" "$(sed -n 's/^.*! -S \([^ ]*\) .*/\1/p' "$pkg/files/ikev2.hotplug")"
same 'the running VPN: the service clears RUN' "$(IKEV2_ROOT= uc 'print(k.RUN)')" "$(sed -n 's/^.*rm -rf //p' "$pkg/files/ikev2.init")"
same 'the weekly look: TAG = the service' "$(uc 'print(k.TAG)')" "$(sed -n "s/^.*grep -q '\(.*\)\\$' .*/\1/p" "$pkg/files/ikev2.init")"
same 'the weekly look: a line of cron' "$(uc 'k.weekly(true)' | grep -cE '^[0-9]+ [0-9]+ \* \* [0-6] /usr/sbin/cortex-ikev2 weekly # cortex-ikev2$')" 1
same 'the kinds of devices: TYPES = the page' "$(uc 'print(join(" ", k.TYPES))')" "$(sed -n "s/^const TYPE = {\(.*\)};/\1/p" "$ui/htdocs/luci-static/resources/cortex/ikev2.js" | grep -oE '[a-z]+: _' | cut -d: -f1 | tr '\n' ' ' | sed 's/ $//')"
same 'private addresses: PRIVATE4 = data.js' "$(uc 'print(join(" ", k.PRIVATE4))')" "$(sed -n "s/^const PRIVATE4 = \[ \(.*\) \];/\1/p" "$ui/htdocs/luci-static/resources/cortex/data.js" | tr -d "',")"
same 'IPv6 of a device: address6() = cortex-ip6share' "$(uc 'print(k.address6("2001:db8:1:2", 27))')" \
	"$(export INCLUDE_ONLY=1 IP6PLAN="$ui/root/usr/share/cortex/ip6plan.sh"; . "$ui/root/usr/sbin/cortex-ip6share"; PFX=2001:db8:1:2 PROXYDEVS=br-lan IKEIF=ikev2
	config_get() { case "$3" in cortex_v6_id) eval "$1=27" ;; *) eval "$1=\${4:-}" ;; esac; }
	ip() { [ "$2 $3 $4 $6 $7" != "neigh replace proxy dev br-lan" ] || echo "$5"; }; add() { :; }
	ike_device x)"
same 'behind CGNAT: only IPv6 is left to connect to' "$(uc 'const s = k.status(); print(s.server, " ", s.shared)')" '2001:db8:1:2::1 true'
same 'a public address comes first' "$(uc 'print(join(" ", k.names({ endpoint: "" }, { wan: [ "2001:db8:5::1", "10.1.2.3", "203.0.113.4" ], prefix: null })))')" '203.0.113.4 2001:db8:5::1'
same 'nobody can connect: no address' "$(uc 'print(length(k.names({ endpoint: "" }, { wan: [ "100.64.1.1", "fe80::1" ], prefix: null })), ".")')" '0.'
same 'an address with a port is no name for the certificate' "$(uc 'print(length(k.names({ endpoint: "vpn.example.net:4500" }, {})), length(k.names({ endpoint: "2001:db8::1" }, {})), length(k.names({ endpoint: "vpn.example.net" }, {})))')" 011
same 'DS-Lite is no public address' "$(uc 'print(length(k.names({ endpoint: "" }, { wan: [ "192.0.0.2" ] })), ".")')" '0.'
mkdir -p "$T/r/var/run/ikev2/out" "$T/r/etc/ikev2/psk"
same 'a device that is not saved gets no profile' "$(uc 'print(k.make_later("ikev2_gone_0a1b", "apple"))')" 'Apply your changes first.'
same 'nor one of another type' "$(uc 'print(k.make_later("ikev2_phone_0a1b", "windows"))')" 'Apply your changes first.'
b=$T/r/var/run/ikev2/out/ikev2_phone_0a1b; echo 999999999 > "$b.busy"
same 'a maker that died is not waited for' "$(uc 'print(k.status().devices.ikev2_phone_0a1b.making)')" false
rm "$b.busy"; echo '{}' > "$b"; uc 'k.expire("ikev2_phone_0a1b")'; [ -e "$b" ] && a=kept || a=gone
touch -d '11 minutes ago' "$b"; uc 'k.expire("ikev2_phone_0a1b")'; [ -e "$b" ] && a="$a kept" || a="$a gone"
same 'a profile that nobody fetched goes after a while' "$a" 'kept gone'
same 'first in both proposals: AES-CBC with SHA-256, what the crypto chip does in one go' \
	"$(uc 'print(k.connections(k.settings(), k.around(), () => true))' | sed -n 's/^.*proposals = \(aes[0-9]*-sha256-\).*/\1/p' | sort | uniq -c | sed 's/^ *//' | tr '\n' ' ')" '2 aes128-sha256- 2 aes256-sha256- '
same 'nothing old is offered' "$(uc 'print(k.connections(k.settings(), k.around(), () => true))' | grep -cE '3des|des-|md5|sha1|modp1024|modp1536')" 0
same 'without strongSwan the page says so' "$(uc 'print(k.status().installed)')" false
same 'the rpcd object' "$(uc "print(join(' ', keys(loadfile('$pkg/files/rpcd-cortex-ikev2.uc')()['cortex.ikev2'])))")" 'status make key take'
same 'certificates of devices that are gone: the service looks, also while the VPN is off' "$(IKEV2_ROOT= uc 'print(k.DIR)')/devices" "$(grep -o '[^ ]*/devices' "$pkg/files/ikev2.init")"
mkdir -p "$T/r/etc/ikev2/devices"; : > "$T/r/etc/ikev2/devices/ikev2_phone_0a1b.crt"; : > "$T/r/etc/ikev2/devices/ikev2_gone_0a1b.crt"; echo '{}' > "$T/r/var/run/ikev2/out/ikev2_gone_0a1b"; echo '{}' > "$T/r/var/run/ikev2/out/ikev2_phone_0a1b"; uc 'k.clean()'
same 'a removed device: certificate and waiting profile go, the others stay' "$(cd "$T/r" && echo etc/ikev2/devices/* var/run/ikev2/out/*)" 'etc/ikev2/devices/ikev2_phone_0a1b.crt var/run/ikev2/out/ikev2_phone_0a1b'
rm -f "$T/r/var/run/ikev2/out/ikev2_phone_0a1b"
for f in ikev2.init ikev2.proto ikev2.hotplug run.sh; do
	if sh -n "$pkg/files/$f"; then pass=$((pass + 1)); else echo "FAIL $f"; fail=$((fail + 1)); fi
done

# the site-to-site tunnels: what is wrong with one, in words (cortex.ipsec)
it() { uc "import * as i from 'cortex.ipsec'; const T = (o) => ({ name: 'ipsec1', on: true, title: '', remote: '203.0.113.5', key: '00112233445566aa', starts: true, local_id: '', remote_id: '', local: [ '192.0.2.0/24' ], remotes: [ '198.51.100.0/24' ], nets: 'list', manual: false, ...i.DEFAULTS, ...o }); const P = (o, others, own, shared, key) => i.problem(T(o), others ?? [], { own: own ?? [] }, shared, key ?? 'aa') ?? 'fine'; $1"; }
says() { same "site-to-site: $1" "$(it "print(P($2))")" "$3"; }
says 'nothing wrong' '{}' fine
says 'networks that are none' '{ remotes: [ "198.51.100.0/33" ] }' nets
says 'no networks' '{ local: [] }' nets
says 'everything as a network of the other side' '{ remotes: [ "0.0.0.0/0" ] }' nets
says 'the same network on both sides' '{ remotes: [ "192.0.2.128/25" ] }' overlap_self
says 'the same IPv6 network on both sides' '{ local: [ "2001:db8:1::/48" ], remotes: [ "2001:db8:1:2::/64" ] }' overlap_self
says 'a network that this router has itself' '{}, null, [ [ "198.51.100.1/25", "lan" ] ]' overlap_own
says 'a network that another tunnel has' '{}, [ T({ name: "ipsec2", remote: "203.0.113.6", remotes: [ "198.51.100.64/26" ] }) ]' overlap_other
says 'not with one that is off' '{}, [ T({ name: "ipsec2", on: false }) ]' fine
says 'two tunnels to the same other side' '{}, [ T({ name: "ipsec2", remotes: [ "203.0.113.128/25" ] }) ]' same_id
says 'an address that is none' '{ remote: "a b" }' remote
says 'a name that would be more than a name' '{ remote: "x\\n}" }' remote
says 'an address inside the networks behind it' '{ remotes: [ "203.0.113.0/24" ] }' remote_inside
says 'an ID that would be more than an ID' '{ local_id: "x } secrets {" }' local_id
says 'behind CGNAT, without an ID of its own' '{}, null, null, true' local_id
says 'both behind CGNAT' '{ remote: "", remote_id: "b" }, null, null, true' both_shared
says 'the other side calls, and has no ID' '{ remote: "" }' remote_id
says 'no key' '{ key: "" }' key
same 'site-to-site: the key is in the secrets and in hex' "$(it 'const r = i.connection(T({ title: "x } y" }), 4501, "6b6579"); print(index(r.connection, "6b6579"), index(r.connection, "x }"), index(r.secret, "0x6b6579") > 0)')" '-1-1true'
same 'site-to-site: first AES-CBC with SHA-256' "$(it 'print(i.connection(T({}), 4501, "aa").connection)' | sed -n 's/^.*proposals = \(aes[0-9]*-sha256-\).*/\1/p' | tr -d '\n')" 'aes256-sha256-aes128-sha256-'
same 'site-to-site: nothing old is offered, nor can be chosen' "$(it 'print(i.connection(T({}), 4501, "aa").connection, i.ENC, i.HASH, i.DH)' | grep -cE '3des|des-|md5|sha1|modp(768|1024|1536)')" 0
printf 'name : authenc(hmac(sha256),cbc(aes))\ndriver : authenc(hmac(sha256-eip93), cbc(aes-eip93))\n\nname : x\ndriver : authenc(hmac(sha256-eip93),cbc(aes-eip93))\n\nname : y\ndriver : authenc(hmac(sha1-eip93),cbc(aes-eip93))\n' > "$T/crypto"
same 'site-to-site: what the chip does in one go' "$(IKEV2_CRYPTO=$T/crypto it 'print(i.chip())')" '{ "name": "EIP-93", "esp": [ [ "aes128", "sha256" ], [ "aes256", "sha256" ] ] }'
printf 'name : y\ndriver : authenc(hmac(sha256-lib),cbc(aes-lib))\n' > "$T/crypto"
same 'site-to-site: a router without the chip' "$(IKEV2_CRYPTO=$T/crypto it 'print(i.chip() ?? "none")')" none
same 'a pre-shared key that is too short is not kept' "$(uc 'print(k.keep_key("00112233445566aa", "short") == null)')" false
printf x > "$T/r/etc/ikev2/psk/ffffffffffffffff"; touch -d '2 days ago' "$T/r/etc/ikev2/psk/ffffffffffffffff"; uc 'k.keep_key("00112233445566aa", "a key that is long"); k.clean()'
same 'a key that no tunnel has goes after a day' "$(ls "$T/r/etc/ikev2/psk" | tr '\n' ' ')" '00112233445566aa '
same 'nor one under a name that leads elsewhere' "$(uc 'print(k.keep_key("../../etc/passwd", "a key that is long") == null)')" false
echo "$pass passed, $fail failed"
# side by side: each is in namespaces of its own
sh "$here/sites.sh" > "$T/sites" 2>&1 & sites=$!
sh "$here/tunnel.sh" || fail=$((fail + 1))
wait $sites || fail=$((fail + 1))
cat "$T/sites"
[ "$fail" = 0 ]
