#!/bin/sh
# Host checks for cortex-tailscale: the scripts parse; the values that
# files/env.sh holds for the shell are the same where other languages need
# a copy (the rpcd plugin, luci-app-cortex's menu and cortex/tailscale.js);
# the rpcd plugin sends the input formats the page falls back to, and
# checks a tailnet address with its own TAILNET4. Uses the OpenWrt host
# ucode unless UCODE is set (a stub stands in for its uci module).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)

f=$pkg/files
rpcd=$f/rpcd-cortex-tailscale.uc
res=$top/packages/luci-app-cortex/htdocs/luci-static/resources/cortex
fail=0 pass=0

ok() { pass=$((pass + 1)); echo "ok   $*"; }
bad() { fail=$((fail + 1)); echo "FAIL $*"; }
# same WHAT A B: the two values are equal and not empty
same() { if [ -n "$2" ] && [ "$2" = "$3" ]; then ok "$1: $2"; else bad "$1: '$2' != '$3'"; fi; }

for s in env.sh tailscale.init installer.sh keep.sh uci-defaults keep.uci-defaults; do
	if sh -n "$f/$s"; then ok "sh -n $s"; else bad "sh -n $s"; fi
done

env() { sed -n "s|^$1=||p" "$f/env.sh" | head -n1; }
uc() { sed -n "s|^const $1 = '\\(.*\\)';\$|\\1|p" "$rpcd" | head -n1; }
ucfmt() { sed -n "s|^[ \\t]*$1: '\\(.*\\)',\\{0,1\\}\$|\\1|p" "$rpcd" | head -n1; }
jsfmt() { sed -n "s|^[ \\t]*$1: '\\(.*\\)',\\{0,1\\}\$|\\1|p" "$res/tailscale.js" | head -n1; }
js() { sed -n "s|^const $1 = '\\(.*\\)';\$|\\1|p" "$2" | head -n1; }

same 'tailscale: env TS_BIN = rpcd TS' "$(env TS_BIN)" "$(uc TS)"
same 'tailscaled: env TS_DAEMON = rpcd TSD' "$(env TS_DAEMON)" "$(uc TSD)"
same 'installer: env TS_INSTALLER = rpcd INST' "$(env TS_INSTALLER)" "$(uc INST)"
same 'keep helper: env TS_KEEPER = rpcd KEEP' "$(env TS_KEEPER)" "$(uc KEEP)"
same 'job file: env TS_JOB = rpcd JOB' "$(env TS_JOB)" "$(uc JOB)"
same 'installer: env TS_INSTALLER = menu.d dependency' "$(env TS_INSTALLER)" \
	"$(sed -n '/"admin\/services\/tailscale"/,/^\t}/s|^[ \t]*"\(/[^"]*\)": "executable".*|\1|p' "$top/packages/luci-app-cortex/root/usr/share/luci/menu.d/luci-app-cortex.json")"
same 'network: env TS_IFACE = tailscale.js IFACE' "$(env TS_IFACE)" "$(js IFACE "$res/tailscale.js")"
same 'device: env TS_DEV = tailscale.js DEV' "$(env TS_DEV)" "$(js DEV "$res/tailscale.js")"
same 'tailnet: rpcd TAILNET4 = data.js TAILNET4' "$(uc TAILNET4)" "$(js TAILNET4 "$res/data.js")"
same 'host name: rpcd FORMATS = data.js HOSTNAME (tailscale.js fallback)' "$(ucfmt hostname)" \
	"$(sed -n 's|^const HOSTNAME = /\(.*\)/;$|\1|p' "$res/data.js")"
same 'auth key: rpcd FORMATS = tailscale.js FORMATS' "$(ucfmt auth_key)" "$(jsfmt auth_key)"
same 'subnet: rpcd FORMATS = tailscale.js FORMATS' "$(ucfmt route)" "$(jsfmt route)"
same 'kept directory: Makefile reads env TS_STATE_DIR' "$(grep -c 'call ts_env,TS_STATE_DIR' "$pkg/Makefile")" 1
# the scripts take the paths from env.sh: no other copy of the state directory
if grep -n '/etc/tailscale' "$f/tailscale.init" "$f/installer.sh" "$f/keep.sh" "$f/uci-defaults" "$f/keep.uci-defaults" "$pkg/Makefile"; then
	bad 'a script writes /etc/tailscale itself (use TS_STATE_DIR from env.sh)'
else ok 'the scripts read the state directory from env.sh'; fi

if [ -x "$UCODE" ]; then
	L=$(dirname "$(dirname "$UCODE")")/lib
	out=$(cd "$f" && LD_LIBRARY_PATH="$L${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$UCODE" -L "$here/stubs/*.uc" -L "$top/packages/cortex-common/files/lib/*.uc" -L "$L/ucode/*.so" -e "
		const m = loadfile('$rpcd')()['cortex.tailscale'];
		const ip = (a) => m.set_ip.call({ args: { ipv4: a } }).error == 'Add a Tailscale API access token first.' ? 'in' : 'out';
		print(join(',', map([ '100.64.0.0', '100.127.255.255', '100.128.0.0', '100.63.255.255', '198.51.100.1', 'x' ], ip)), '|',
			m.login.call({ args: { authkey: 'tskey-auth-k', hostname: '-x' } }).error, '|',
			m.api_key.call({ args: { key: 'tskey-auth-x' } }).error, '|', sort(keys(m.status.call().formats)), '\n');" 2>&1)
	same 'rpcd: tailnet check, host name and key formats, status formats' "$out" \
		'in,in,out,out,out,out|Use letters, digits and hyphens for the name.|An API access token starts with tskey-api-.|[ "api_key", "auth_key", "hostname", "route" ]'
else
	echo "skip rpcd plugin (no ucode)"
fi

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
