#!/bin/sh
# Host tests for the health check module (root/usr/share/ucode/cortex/health.uc):
# the log line format and the sysupgrade keep list. Uses the OpenWrt host
# ucode unless UCODE is set.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)

"$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" -D PKG="$pkg" "$here/test.uc"

# the check itself and its store, with made-up pings, in a folder of its own
STORE_TOP=$top
. "$top/packages/cortex-store/tests/build.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
store_build "$tmp/so" || { [ -z "$CI" ] || exit 1; echo "skip the health store: $STORE_WHY"; exit 0; }
mkdir -p "$tmp/lib/cortex" "$tmp/bin" "$tmp/etc"
for m in health healthstore; do
	sed "s#'/var/run/#'$tmp/#; s#'/etc/cortex/#'$tmp/etc/#" "$pkg/root/usr/share/ucode/cortex/$m.uc" > "$tmp/lib/cortex/$m.uc"
done
cat > "$tmp/lib/uci.uc" <<'U'
export function cursor() { return { load: () => true, foreach: (c, t, f) => f({ name: 'wan', network: [ 'wan', 'wanb' ] }), get: () => 'dhcp' }; };
U
cat > "$tmp/bin/ubus" <<'U'
#!/bin/sh
echo '{"interface":[{"interface":"wan","up":true,"l3_device":"eth1"},{"interface":"wanb","up":false}]}'
U
cat > "$tmp/bin/ping" <<'U'
#!/bin/sh
echo "round-trip min/avg/max = 1.0/${PING_MS:-12.3}/20.0 ms"
U
chmod +x "$tmp/bin/"*
L="-L $tmp/lib/*.uc -L $tmp/so/*.so -L $H/lib/ucode/*.so"
set -f
# the clock of the check is the test's: NOW
sed 's/^const now = time();/const now = +getenv("NOW");/' "$pkg/root/usr/libexec/cortex-health" > "$tmp/check"
export CORTEX_STORE_ROOT="$tmp/root"; mkdir "$tmp/root"
check() { PATH="$tmp/bin:$PATH" NOW=$1 "$UCODE" -S $L "$tmp/check" $2; }
db() { find "$tmp/root" -name health.db -exec cksum {} +; }
want() { [ "$2" = "$3" ] && echo "ok   $1" || { echo "FAIL $1: $2, not $3"; fail=1; }; }
fail=0 log=$tmp/cortex-health.log old=$tmp/etc/health.log H0=1800000000

# what the file of before has comes along, and stays where it is
i=0; while [ $i -lt 744 ]; do i=$((i + 1)); echo "$((H0 - i * 3600)) wan 10.0"; done | sort -n > "$old"
was=$(cksum < "$old")
PING_MS=11.5 check $((H0 + 5))
want "the hours of before are there" "$(grep -c ' wan 10.0$' "$log")" 743
want "the new hour too" "$(tail -n1 "$log")" "$H0 wan 11.5"
want "the old file is as it was" "$(cksum < "$old")" "$was"
# one write a day
a=$(db); i=1; while [ $i -lt 24 ]; do check $((H0 + i * 3600 + 5)); i=$((i + 1)); done
want "no write within a day" "$(db)" "$a"
check $((H0 + 24 * 3600 + 5))
[ "$(db)" != "$a" ] && echo "ok   written after a day" || { echo "FAIL not written after a day"; fail=1; }
# a start after a power cut: what was on the flash; --save before an orderly one keeps all
check $((H0 + 25 * 3600 + 5)); rm "$log" "$log.saved"
check $((H0 + 25 * 3600 + 60)) --load
want "after a power cut" "$(tail -n1 "$log")" "$((H0 + 24 * 3600)) wan 12.3"
check $((H0 + 26 * 3600 + 5)); check $((H0 + 26 * 3600 + 9)) --save; cp "$log" "$tmp/before"; rm "$log" "$log.saved"
check $((H0 + 26 * 3600 + 60)) --load
want "after an orderly restart" "$(cmp "$log" "$tmp/before" 2>&1)" ""
a=$(db); check $((H0 + 26 * 3600 + 70)) --save; want "nothing new, nothing written" "$(db)" "$a"
# an undone update goes on in the old file; a later one reads that too
echo "$((H0 + 27 * 3600)) wan 33.0" >> "$old"; rm "$log" "$log.saved"
check $((H0 + 28 * 3600 + 5)); want "hours of the old version in between" "$(grep -c ' 33.0$' "$log")" 1
# --force puts another value into this hour, also on the flash
PING_MS=44.4 check $((H0 + 28 * 3600 + 30)) --force; check $((H0 + 28 * 3600 + 40)) --save; rm "$log" "$log.saved"; check $((H0 + 28 * 3600 + 50)) --load
want "the last value of an hour" "$(grep "^$((H0 + 28 * 3600)) " "$log")" "$((H0 + 28 * 3600)) wan 44.4"
# a WAN that goes down, and the end of the old file
check $((H0 + 60 * 86400 + 5)); [ ! -e "$old" ] && echo "ok   the old file goes when its hours are over" || { echo "FAIL the old file stays"; fail=1; }
want "31 days are shown" "$(wc -l < "$log" | tr -d ' ')" 1
# a damaged store is no reason to stop
for f in $(find "$tmp/root" -name health.db); do echo junk > "$f"; done
rm "$log.saved"; check $((H0 + 60 * 86400 + 3605)); want "a damaged store begins anew" "$(wc -l < "$log" | tr -d ' ')" 2
echo "     the store on the flash: $(find "$tmp/root" -name health.db -exec stat -c %s {} +) bytes"
exit $fail
