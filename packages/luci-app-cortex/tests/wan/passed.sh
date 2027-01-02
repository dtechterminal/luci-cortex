#!/bin/sh
# The provider of a line that is passed on: what cortex.isp asks, when, and what
# leaves the router. The plugin and its helper as they are, in a folder of their
# own, with a made-up nslookup. Run by run.sh (UCODE, SO).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
T=$(mktemp -d); export T; trap 'rm -rf "$T"' EXIT
fail=0
want() { [ "$2" = "$3" ] && echo "ok   $1" || { echo "FAIL $1: $2, not $3"; fail=1; }; }
mkdir -p "$T/bin" "$T/m/cortex" "$T/share"
for m in "$pkg"/root/usr/share/ucode/cortex/*.uc; do sed "s#'/tmp/cortex'#'$T/c'#; s#/usr/share/cortex/#$pkg/root/usr/share/cortex/#g" "$m" > "$T/m/cortex/${m##*/}"; done
cat > "$T/m/cortex/flows.uc" <<'U'
import { readfile } from 'fs';
export function passthrough_client() { return json(readfile(`${getenv('T')}/line`)); };
U
echo "export function cursor() { return { get: () => getenv('OFF') ? '0' : null, set: () => 1, commit: () => 1 }; };" > "$T/m/uci.uc"
echo "export function connect() { return null; };" > "$T/m/ubus.uc"
sed "s#/usr/libexec/cortex-isp '#$T/isp '#; s#/dev/null 2>&1 &#$T/log 2>\&1#" "$pkg/root/usr/share/rpcd/ucode/cortex-isp.uc" > "$T/plugin.uc"
printf '#!/bin/sh\nexec %s -S -L "%s/m/*.uc" -L "%s/*.so" %s "$@"\n' "$UCODE" "$T" "$SO" "$pkg/root/usr/libexec/cortex-isp" > "$T/isp"
cat > "$T/bin/nslookup" <<'N'
#!/bin/sh
echo "$*" >> "$T/asked"
no() { echo "** server can't find $1: NXDOMAIN"; exit 1; }
[ -z "$DOWN" ] || { echo ";; connection timed out; no servers could be reached"; exit 1; }
case "$2" in
[0-9a-f].[0-9a-f].[0-9a-f].[0-9a-f].[0-9a-f].[0-9a-f].[0-9a-f].[0-9a-f].origin6.*) [ -z "$NOT32" ] || no "$2" ;;
*.origin6.*) [ -z "$NOT40" ] || no "$2" ;;
esac
case "$2" in
*.origin6.asn.cymru.com) echo "$2	text = \"64511 | 2001:db8::/32 | ZZ | example | 2020-01-01\"" ;;
AS64511.*) echo "$2	text = \"64511 | ZZ | example | 2020-01-01 | EXAMPLE-AS - Example Limited, ZZ\"" ;;
esac
N
chmod +x "$T/isp" "$T/bin/nslookup"; PATH=$T/bin:$PATH
cat > "$T/call.uc" <<'U'
const m = loadfile(`${getenv('T')}/plugin.uc`, { raw_mode: true })()['cortex.isp'];
const r = ARGV[0] ? m.set_settings.call({ args: { enabled: false } }) : m.wans.call({ args: { interfaces: [] } }).wans['@passed'];
print(r?.name ?? r?.error ?? (r == null ? 'none' : 'asked'), '\n');
U
call() { "$UCODE" -S -L "$T/m/*.uc" -L "$SO/*.so" "$T/call.uc" "$@"; }
asked() { [ -f "$T/asked" ] && wc -l < "$T/asked" | tr -d ' ' || echo 0; }

echo '{ "prefix": "2001:db8:7b:1e::/64", "address": "192.0.2.7" }' > "$T/line"
want "the lookup is off: nothing is asked" "$(OFF=1 call) $(asked)" "none 0"
call >/dev/null; want "the provider" "$(call)" "Example"
want "asked for 32 bits and for the name, and no more" "$(cat "$T/asked" | tr '\n' ' ')" "-type=TXT 8.b.d.0.1.0.0.2.origin6.asn.cymru.com -type=TXT AS64511.asn.cymru.com "
echo '{ "prefix": "2001:db8:99:77::/64", "address": "192.0.2.8" }' > "$T/line"
want "another prefix of the same provider: not asked again" "$(call) $(asked)" "Example 2"
sed 's/"time": *[0-9]*/"time": 1000/' "$T/c/isp-@passed.json" > "$T/t" && mv "$T/t" "$T/c/isp-@passed.json"
want "nor after days" "$(call) $(asked)" "Example 2"
echo '{ "prefix": "2001:db9:1::/48" }' > "$T/line"
export DOWN=1; call >/dev/null; call >/dev/null; want "another provider's: asked once, and after a failure not at once again" "$(call) $(asked)" "no answer 3"
touch -d '1 hour ago' "$T/c/isp-@passed.attempt"; sed 's/"time": *[0-9]*/"time": 1000/' "$T/c/isp-@passed.json" > "$T/t" && mv "$T/t" "$T/c/isp-@passed.json"
unset DOWN; call >/dev/null; want "later it is" "$(call)" "Example"
# nobody is known for 32 bits: 40, and never more; that answer, good or empty, stays
past() { sed 's/"time": *[0-9]*/"time": 1000/' "$T/c/isp-@passed.json" > "$T/t" && mv "$T/t" "$T/c/isp-@passed.json"; touch -d '9 days ago' "$T/c/isp-@passed.attempt"; }
last() { tail -n "$1" "$T/asked" | sed 's/-type=TXT //; s/.origin6.asn.cymru.com//' | tr '\n' ' '; }
echo '{ "prefix": "2001:dba:abcd:ef12::/64" }' > "$T/line"
NOT32=1; export NOT32; n=$(asked); call >/dev/null; want "nobody known for 32 bits: once more with 40" "$(call) $(($(asked) - n)) $(last 3)" "Example 3 a.b.d.0.1.0.0.2 b.a.a.b.d.0.1.0.0.2 AS64511.asn.cymru.com "
NOT40=1; export NOT40; echo '{ "prefix": "2001:dbb:abcd:ef12::/64" }' > "$T/line"
n=$(asked); call >/dev/null; want "nor for 40: no more bits are asked for" "$(call) $(($(asked) - n)) $(last 2)" "not known 2 b.b.d.0.1.0.0.2 b.a.b.b.d.0.1.0.0.2 "
past; want "and that is kept, not asked again after days" "$(call) $(($(asked) - n))" "not known 2"
unset NOT32 NOT40
want "no name that was asked for has more than 40 bits" "$(sed -n 's/.*TXT \(.*\)\.origin6.*/\1/p' "$T/asked" | tr -d . | awk 'length > 10' | wc -l | tr -d ' ')" "0"
echo '{ "address": "192.0.2.8" }' > "$T/line"; n=$(asked); want "a line without IPv6: nothing is asked" "$(call) $(asked)" "none $n"
call off >/dev/null; want "switched off: what was kept is gone" "$(ls "$T/c" | tr '\n' ' ')" ""
exit $fail
