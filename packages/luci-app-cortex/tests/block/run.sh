#!/bin/sh
# Host test for root/etc/init.d/cortex-block: which rules count as "this
# device is blocked", and that only that device's addresses are written to
# the conntrack file, once the rule is active. nft, ip, sleep and the config
# functions are stubs; nothing here touches a router.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
w=$(mktemp -d "${TMPDIR:-/tmp}/block.XXXXXX")
trap 'rm -rf "$w"' EXIT
mkdir "$w/bin"
# the rule shows up at the second look, as on a router that is reloading
cat > "$w/bin/nft" <<'S'
#!/bin/sh
echo x >> "$STUB/looks"
[ -e "$STUB/never" ] || [ "$(wc -l < "$STUB/looks")" -lt 2 ] || echo 'ether saddr 02:00:00:00:00:aa jump handle_reject'
S
cat > "$w/bin/ip" <<'S'
#!/bin/sh
cat <<'N'
192.0.2.10 dev br-lan lladdr 02:00:00:00:00:aa REACHABLE
192.0.2.11 dev br-lan lladdr 02:00:00:00:00:bb REACHABLE
192.0.2.12 dev br-lan  FAILED
2001:db8::10 dev br-lan lladdr 02:00:00:00:00:aa STALE
N
S
printf '#!/bin/sh\n' > "$w/bin/sleep"
chmod +x "$w/bin/"*
# config stub: $STUB/rule has option=value lines of the one rule
cat > "$w/functions.sh" <<'S'
config_load() { :; }
config_foreach() { "$1" r; }
config_get() { eval "$1=\$(sed -n 's/^$3=//p' \"\$STUB/rule\")"; }
S
# each write is one line of the log: a write without an address would drop
# every connection, so an empty one must show
export STUB=$w PATH="$w/bin:$PATH" CORTEX_FUNCTIONS=$w/functions.sh CORTEX_CONNTRACK=$w/ct
fails=0
t() { # NAME WANT option=value...
	name=$1 want=$2; shift 2
	printf '%s\n' 'src=*' 'src_mac=02:00:00:00:00:AA' 'dest=*' 'target=REJECT' "$@" > "$w/rule"
	rm -f "$w/looks" "$w/ct"
	sh -c '. "$1"; end_open' sh "$pkg/root/etc/init.d/cortex-block"
	got=$(cat "$w/ct" 2>/dev/null || true)
	if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: got [$got] want [$want]"; fails=$((fails + 1)); fi
}
# the file keeps the last write only: the device's last address
t 'a blocked device' 2001:db8::10 proto=all
t 'a rule from before proto was set' 2001:db8::10
t 'a rule that is off' '' proto=all enabled=0
t 'a rule for some ports' '' proto=tcp dest_port=80
t 'one protocol' '' proto=udp
t 'a rule with hours' '' proto=all start_time=21:00:00
touch "$w/never"
t 'the firewall never took the rule' '' proto=all
rm "$w/never"
sed -i '/lladdr 02:00:00:00:00:aa/d' "$w/bin/ip"
t 'a device without an address: nothing written' '' proto=all
[ "$fails" = 0 ] || { echo "$fails failed"; exit 1; }
echo 'all passed'
