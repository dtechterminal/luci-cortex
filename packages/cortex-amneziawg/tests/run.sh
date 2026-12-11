#!/bin/sh
# Host checks for cortex-amneziawg: the paths and the tunnel name rule are
# written in several files (Makefiles, the netifd handler, the rpcd plugin,
# luci-app-cortex's menu and awg.js) and must agree; the rpcd plugin
# compiles and refuses a name outside its rule. Uses the OpenWrt host ucode
# unless UCODE is set.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)

rpcd=$pkg/files/rpcd-cortex-awg.uc
proto=$pkg/files/amneziawg.sh
ui=$top/packages/luci-app-cortex
fail=0 pass=0

# same WHAT A B: the two values are equal and not empty
same() {
	if [ -n "$2" ] && [ "$2" = "$3" ]; then pass=$((pass + 1)); echo "ok   $1: $2"
	else fail=$((fail + 1)); echo "FAIL $1: '$2' != '$3'"; fi
}

mk() { sed -n "s|^$2:=||p" "$1" | head -n1; }
uc() { sed -n "s|^const $1 = '\\(.*\\)';\$|\\1|p" "$rpcd" | head -n1; }
sh_var() { sed -n "s|^$1=||p" "$proto" | head -n1; }

bin=$(mk "$top/packages/amneziawg-tools/Makefile" AWG_BIN)
same 'awg tool: amneziawg-tools AWG_BIN = amneziawg.sh AWG' "$bin" "$(sh_var AWG)"
same 'awg tool: AWG_BIN = rpcd AWG' "$bin" "$(uc AWG)"
same 'awg tool: AWG_BIN = menu.d dependency' "$bin" \
	"$(sed -n '/"admin\/network\/amneziawg"/,/^\t}/s|^[ \t]*"\(/[^"]*\)": "executable".*|\1|p' "$ui/root/usr/share/luci/menu.d/luci-app-cortex.json")"
dir=$(mk "$pkg/Makefile" AWG_CONFDIR)
same 'config dir: Makefile AWG_CONFDIR = amneziawg.sh CONFDIR/' "$dir" "$(sh_var CONFDIR)/"
same 'config dir: AWG_CONFDIR = rpcd DIR/' "$dir" "$(uc DIR)/"
same 'netifd handler: Makefile AWG_PROTO = rpcd PROTO_SH' "$(mk "$pkg/Makefile" AWG_PROTO)" "$(uc PROTO_SH)"
same 'tunnel name: rpcd NAME_RE = awg.js NAME_RE' "$(uc NAME_RE)" \
	"$(sed -n "s|^const NAME_RE = '\\(.*\\)';\$|\\1|p" "$ui/htdocs/luci-static/resources/cortex/awg.js")"

if [ -x "$UCODE" ]; then
	out=$("$UCODE" -e "
		const m = loadfile('$rpcd')()['cortex.awg'];
		const st = m.status.call();
		print(st.name_re, '|', m.save.call({ args: { name: 'aWG0', text: '' } }).error, '|',
			m.save.call({ args: { name: 'awg0', text: '' } }).error, '|', match('awg_tunnel_1234', regexp(st.name_re)) ? 'y' : 'n', '\n');" 2>&1)
	same 'rpcd: status name_re, a capital refused, a good name passes the name check' "$out" \
		"$(uc NAME_RE)|Invalid interface name.|The [Interface] section has no PrivateKey.|y"
	# Address and AllowedIPs lists keep every entry whole (words() once let
	# map() hand its index to trim() as the characters to strip)
	out=$("$UCODE" -e "
		const m = loadfile('$rpcd')()['cortex.awg'];
		const k = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
		const r = m.parse.call({ args: { text: join('\n', [ '[Interface]', 'PrivateKey = ' + k,
			'Address = 192.0.2.2/32, 198.51.100.11/32,2001:db8::2/128', 'Jc = 4', '[Peer]', 'PublicKey = ' + k,
			'Endpoint = 203.0.113.1:51820', 'AllowedIPs = 0.0.0.0/0, ::/0' ]) } });
		print(r.ok, '|', join(' ', r.addresses), '|', join(' ', r.allowed_ips), '\n');" 2>&1)
	same 'rpcd: parse keeps every Address and AllowedIPs entry whole' "$out" \
		"true|192.0.2.2/32 198.51.100.11/32 2001:db8::2/128|0.0.0.0/0 ::/0"
else
	echo "skip rpcd plugin (no ucode)"
fi

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
