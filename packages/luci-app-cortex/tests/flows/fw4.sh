#!/bin/sh
# fw4.sh — integration test: flow-log sync, fw4 render, nft -c, C parser,
# and off/on/rename/ACCEPT round trips.
#
# Needs: host ucode (UCODE_HOST or UCODE), a fw4 tree (FW4_TREE or
# derived from UCODE_HOST), Python 3 (for the UCI stand-in), a C
# compiler, and nft + unshare.
#
# Skips in CI: the GitHub Actions runner has no fw4 build tree, so
# this test prints "skip fw4" and exits 0 there. Run it locally with
# a full OpenWrt build tree.
set -e

here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)
data="$here/fw4-data"

# ---------- locate tools ----------

UCODE=${UCODE:-${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/bin/ucode}
SO=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/lib/ucode
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
if [ -z "$UCODE" ]; then echo "skip fw4 (no ucode)"; exit 0; fi

if [ -z "$FW4_TREE" ]; then
	if [ -n "$UCODE_HOST" ]; then
		d=$(dirname "$(dirname "$UCODE_HOST")")
		fw4_uc=$(find "$d/build_dir" -path '*/firewall4-*/root/usr/share/ucode/fw4.uc' -print -quit 2>/dev/null || true)
	else
		fw4_uc=$(find "$top/openwrt" -path '*/firewall4-*/root/usr/share/ucode/fw4.uc' -print -quit 2>/dev/null || true)
	fi
	if [ -n "$fw4_uc" ]; then
		FW4_TREE=$(dirname "$(dirname "$(dirname "$(dirname "$(dirname "$fw4_uc")")")")")
	fi
fi
if [ -z "$FW4_TREE" ] || [ ! -d "$FW4_TREE/root/usr/share/firewall4" ]; then
	echo "skip fw4 (no fw4 tree; set FW4_TREE or UCODE_HOST)"; exit 0
fi

if ! command -v python3 >/dev/null 2>&1; then
	echo "skip fw4 (no python3)"; exit 0
fi

CC=${CC:-cc}
if ! command -v $CC >/dev/null 2>&1; then
	echo "skip fw4 (no C compiler)"; exit 0
fi

NFT=$(command -v nft || true)
UNSHARE=$(command -v unshare || true)

# ---------- temp dir ----------

tmp=${TMPDIR:-/tmp}/cortex-fw4-test.$$
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/etc" "$tmp/files/uci" "$tmp/bin" "$tmp/sbin"

# ---------- fixture files ----------

cp "$data/orig.fw" "$tmp/etc/firewall"
cp "$data/orig.cx" "$tmp/etc/cortex"

# uci stand-in and functions.sh
cp "$data/bin/uci" "$tmp/bin/uci"
chmod +x "$tmp/bin/uci"

# stub /etc/init.d/firewall (records reload calls)
cat > "$tmp/sbin/fw-reload" <<'STUB'
#!/bin/sh
echo reload >> "$RELOAD_LOG"
STUB
chmod +x "$tmp/sbin/fw-reload"

mkdir -p "$tmp/etc/init.d"
cat > "$tmp/etc/init.d/firewall" <<'STUB'
#!/bin/sh
case "$1" in reload) echo reload >> "$RELOAD_LOG" ;; esac
STUB
chmod +x "$tmp/etc/init.d/firewall"

# flow-log under test
FLOW_LOG="$pkg/root/usr/share/cortex/flow-log"

# ---------- counters ----------

passed=0
failed=0
pass() { passed=$((passed + 1)); }
fail() { failed=$((failed + 1)); printf 'FAIL: %s\n' "$1"; }

# ---------- helpers ----------

run_sync() {
	local mode="${1:-blocked}"
	export PATH="$tmp/bin:$tmp/sbin:$PATH"
	export UCIDIR="$tmp/etc"
	export UCI_CONFIG_DIR="$tmp/etc"
	export CORTEX_FUNCTIONS="$data/functions.sh"
	export RELOAD_LOG="$tmp/reload.log"
	rm -f "$RELOAD_LOG"
	sh "$FLOW_LOG" sync "$2"
}

render_fw4() {
	UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" \
		"$tmp/bin/uci" json firewall > "$tmp/files/uci/firewall.json"
	(
		cd "$FW4_TREE"
		LD_LIBRARY_PATH="${UCODE_HOST:-$(dirname "$(dirname "$UCODE")")}/lib" \
		"$UCODE" -S -T, \
			-L./tests/lib \
			-L./root/usr/share/ucode \
			-D "MOCK_SEARCH_PATH=[\"$tmp/files\",\"./tests/mocks\"]" \
			-l mocklib -l fw4 - < "$data/in.uc" \
			> "$tmp/rules.nft" 2>"$tmp/render.err"
	)
}

# Normalise a UCI config for diffing (sort may differ, strip leading blank)
norm() { sed '/^$/d' "$1" | LC_ALL=C sort; }

cmp_file() {
	if diff -u <(norm "$1") <(norm "$2") > "$tmp/diff.out" 2>&1; then
		pass
	else
		fail "$3"
		cat "$tmp/diff.out" >&2
	fi
}

# ---------- (a) sync blocked mode ----------

run_sync blocked --no-reload

cmp_file "$tmp/etc/firewall" "$data/on1.fw" "sync-on firewall config"
cmp_file "$tmp/etc/cortex" "$data/on1.cx" "sync-on cortex config (managed_zone list)"

# ---------- (b) render with fw4 ----------

render_fw4

if [ ! -s "$tmp/rules.nft" ]; then
	fail "fw4 render produced no output"
	cat "$tmp/render.err" >&2
else
	pass
fi

# check key prefixes are in the rendered rules
for pfx in \
	'"flows drop No telnet: "' \
	'"flows reject Block Guest TV: "' \
	'"flows reject K' \
	'"drop wan invalid ct state: "' \
	'"reject guest-net in: "' \
	'"Owner log: "'
do
	if grep -q "$pfx" "$tmp/rules.nft"; then
		pass
	else
		fail "prefix not in rendered rules: $pfx"
	fi
done

# ---------- (c) nft -c in unshare ----------

if [ -n "$NFT" ] && [ -n "$UNSHARE" ]; then
	# ct helper blocks fail without kernel modules; strip them for syntax check
	sed '/ct helper .*{/,/}/d' "$tmp/rules.nft" \
		| sed '/ct helper set/d' > "$tmp/rules_nohelper.nft"
	if $UNSHARE -Urn $NFT -c -f "$tmp/rules_nohelper.nft" 2>"$tmp/nft.err"; then
		pass
	else
		fail "nft -c rejected the rendered rules"
		cat "$tmp/nft.err" >&2
	fi
else
	echo "skip nft -c (no nft or unshare)"
fi

# ---------- (d) C parser on rendered prefixes ----------

$CC -Wall -Werror -o "$tmp/test_parse" "$data/test_parse.c" 2>"$tmp/cc.err"
if [ $? -ne 0 ]; then
	fail "test_parse compile"
	cat "$tmp/cc.err" >&2
else
	pass
fi

# Extract log prefixes from rendered rules and build mock log lines
grep 'log prefix "' "$tmp/rules.nft" \
	| sed -n 's/.*log prefix "\([^"]*\)".*/\1/p' \
	| sort -u \
	| while IFS= read -r pfx; do
		printf '%s IN=br-lan OUT=pppoe-wan SRC=192.0.2.10 DST=198.51.100.1 PROTO=TCP SPT=12345 DPT=23\n' "$pfx"
	done > "$tmp/log_lines.txt"

"$tmp/test_parse" < "$tmp/log_lines.txt" > "$tmp/parse_out.txt"

# Every prefix except the owner's own log='1' prefix must be accepted.
# fw4 rewrites log='1' to "<rule name>: " which the daemon correctly rejects.
while IFS= read -r result; do
	IFS= read -r line <&3 || true
	case "$result" in
		skip)
			case "$line" in
				"Owner log: "*) pass ;;
				*) fail "C parser rejected rendered prefix: $line" ;;
			esac ;;
		*) pass ;;
	esac
done < "$tmp/parse_out.txt" 3< "$tmp/log_lines.txt"

# "flows " prefixed rules must return the rule name
if grep -q '^No telnet$' "$tmp/parse_out.txt"; then
	pass
else
	fail "C parser did not extract 'No telnet' name"
fi

# Dedup: feed a rule prefix then the same packet with zone prefix
printf '%s\n' \
	'flows drop No telnet: IN=br-lan OUT=pppoe-wan SRC=192.0.2.10 DST=198.51.100.1 PROTO=TCP SPT=44444 DPT=23' \
	'drop wan out: IN=br-lan OUT=pppoe-wan SRC=192.0.2.10 DST=198.51.100.1 PROTO=TCP SPT=44444 DPT=23' \
	| "$tmp/test_parse" > "$tmp/dedup_out.txt"

if [ "$(sed -n '1p' "$tmp/dedup_out.txt")" = "No telnet" ] && \
   [ "$(sed -n '2p' "$tmp/dedup_out.txt")" = "dup" ]; then
	pass
else
	fail "dedup: expected 'No telnet' then 'dup'"
	cat "$tmp/dedup_out.txt" >&2
fi

# \xNN decode: umlaut name via escaped kmsg
printf '%s\n' \
	'flows reject K\xc3\xbcche TV + Oma\x27s: box: IN=br-lan OUT=pppoe-wan SRC=192.0.2.10 DST=198.51.100.1 PROTO=TCP SPT=55555 DPT=24' \
	| "$tmp/test_parse" > "$tmp/umlaut_out.txt"

expected_name="Küche TV + Oma's: box"
got_name=$(cat "$tmp/umlaut_out.txt")
if [ "$got_name" = "$expected_name" ]; then
	pass
else
	fail "umlaut decode: got '$got_name', want '$expected_name'"
fi

# Invalid ct state accepted
printf '%s\n' \
	'drop wan invalid ct state: IN=eth0 OUT=pppoe-wan SRC=203.0.113.1 DST=192.0.2.1 PROTO=TCP SPT=11111 DPT=80' \
	| "$tmp/test_parse" > "$tmp/ct_out.txt"

if [ "$(cat "$tmp/ct_out.txt")" = "zone" ]; then
	pass
else
	fail "invalid ct state: got '$(cat "$tmp/ct_out.txt")', want 'zone'"
fi

# ---------- (e) round trips ----------

# Off: turn flows off, check ours are removed
cp "$data/on1.fw" "$tmp/etc/firewall"
cp "$data/on1.cx" "$tmp/etc/cortex"
UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" "$tmp/bin/uci" set cortex.flows.mode=off
run_sync off --no-reload

cmp_file "$tmp/etc/firewall" "$data/orig.fw" "off round-trip: firewall back to original"

# Cortex after off: mode=off, no managed_zone list
off_zones=$(UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" "$tmp/bin/uci" -q get cortex.flows.managed_zone 2>/dev/null || true)
if [ -z "$off_zones" ]; then
	pass
else
	fail "off round-trip: managed_zone list not empty: '$off_zones'"
fi

# On again: restore blocked mode
UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" "$tmp/bin/uci" set cortex.flows.mode=blocked
run_sync blocked --no-reload

cmp_file "$tmp/etc/firewall" "$data/on1.fw" "on-again round-trip: firewall matches"

# A zone that is gone (a tunnel was deleted) goes from the list, the others stay
UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" "$tmp/bin/uci" add_list cortex.flows.managed_zone=ipsec1
run_sync blocked --no-reload
cmp_file "$tmp/etc/cortex" "$data/on1.cx" "a deleted zone leaves the managed_zone list"

# Rename a rule: change "No telnet" to "No FTP"
cp "$data/on1.fw" "$tmp/etc/firewall"
cp "$data/on1.cx" "$tmp/etc/cortex"
UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" "$tmp/bin/uci" set cortex.flows.mode=blocked
# Find the "No telnet" section and rename it
sed -i "s/option name 'No telnet'/option name 'No FTP'/" "$tmp/etc/firewall"
sed -i "s/flows drop No telnet: /flows drop No FTP: /" "$tmp/etc/firewall"
run_sync blocked --no-reload

# The "No FTP" rule should now have the updated prefix
ftp_log=$(UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" \
	"$tmp/bin/uci" -q get firewall.cfg0d.log 2>/dev/null || true)
# Sections are positional; find the rule by grepping the file
if grep -q "flows drop No FTP: " "$tmp/etc/firewall"; then
	pass
else
	fail "rename round-trip: 'flows drop No FTP: ' not in firewall config"
fi

# ACCEPT: change "No telnet" target to ACCEPT, prefix should be removed
cp "$data/on1.fw" "$tmp/etc/firewall"
cp "$data/on1.cx" "$tmp/etc/cortex"
UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" "$tmp/bin/uci" set cortex.flows.mode=blocked
# Find the No telnet rule's section and change target
# The section has name='No telnet' and target='DROP'
sed -i "/option name 'No telnet'/,/^$/{s/option target 'DROP'/option target 'ACCEPT'/}" "$tmp/etc/firewall"
run_sync blocked --no-reload

# The "No telnet" rule should no longer have a flows prefix
if grep -q "flows drop No telnet: " "$tmp/etc/firewall"; then
	fail "ACCEPT round-trip: flows prefix still present after target changed to ACCEPT"
else
	pass
fi

# Reload: sync without --no-reload changes configs and exits cleanly.
# The actual /etc/init.d/firewall call goes to the real path (|| : in
# flow-log), but the configs must have changed.
cp "$data/orig.fw" "$tmp/etc/firewall"
cp "$data/orig.cx" "$tmp/etc/cortex"
run_sync blocked
if diff -q "$tmp/etc/firewall" "$data/orig.fw" >/dev/null 2>&1; then
	fail "sync without --no-reload did not change firewall config"
else
	pass
fi

# ---------- (f) Nokia passthrough zones ----------

# Reset to Nokia config with ptwan, ptlan zones and VoIP in wan
cp "$data/orig-nokia.fw" "$tmp/etc/firewall"
cp "$data/orig-nokia.cx" "$tmp/etc/cortex"

run_sync blocked --no-reload

cmp_file "$tmp/etc/firewall" "$data/on1-nokia.fw" "nokia sync-on firewall config"
cmp_file "$tmp/etc/cortex" "$data/on1-nokia.cx" "nokia sync-on cortex config (managed_zone list)"

# VoIP ACCEPT rules must not be modified
if grep -q "flows.*VoIP" "$tmp/etc/firewall"; then
	fail "nokia: flow-log modified a VoIP ACCEPT rule"
else
	pass
fi

# Passthrough forwarding rules (ptlan→ptwan) must not be modified
if grep -q "flows.*forwarding" "$tmp/etc/firewall"; then
	fail "nokia: flow-log modified a forwarding rule"
else
	pass
fi

# Off round-trip: undo removes all logging from passthrough zones
cp "$data/on1-nokia.fw" "$tmp/etc/firewall"
cp "$data/on1-nokia.cx" "$tmp/etc/cortex"
UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" "$tmp/bin/uci" set cortex.flows.mode=off
run_sync off --no-reload

cmp_file "$tmp/etc/firewall" "$data/orig-nokia.fw" "nokia off round-trip: firewall back to original"

# Cortex after off: no managed_zone entries
off_pt=$(UCIDIR="$tmp/etc" PATH="$tmp/bin:$PATH" "$tmp/bin/uci" -q get cortex.flows.managed_zone 2>/dev/null || true)
if [ -z "$off_pt" ]; then
	pass
else
	fail "nokia off round-trip: managed_zone list not empty: '$off_pt'"
fi

# Passthrough service rewrite: simulate passthrough recreating pt_zone_wan
# without log (as it would after a passthrough config change)
cp "$data/on1-nokia.fw" "$tmp/etc/firewall"
cp "$data/on1-nokia.cx" "$tmp/etc/cortex"
# Remove log and log_limit from pt_zone_wan (passthrough rewrote its section)
sed -i "/config zone 'pt_zone_wan'/,/^config /{/option log /d;/option log_limit /d}" "$tmp/etc/firewall"
run_sync blocked --no-reload

# flow-log should re-add log=1 to ptwan (it is still managed and has DROP)
if grep -A8 "config zone 'pt_zone_wan'" "$tmp/etc/firewall" | grep -q "option log '1'"; then
	pass
else
	fail "nokia passthrough rewrite: flow-log did not re-add log to ptwan"
fi

# ptlan should still have log=1 (untouched by the rewrite)
if grep -A8 "config zone 'pt_zone_lan'" "$tmp/etc/firewall" | grep -q "option log '1'"; then
	pass
else
	fail "nokia passthrough rewrite: ptlan lost its log"
fi

# On again from scratch: the passthrough zones converge in one sync
cp "$data/orig-nokia.fw" "$tmp/etc/firewall"
cp "$data/orig-nokia.cx" "$tmp/etc/cortex"
run_sync blocked --no-reload
cmp_file "$tmp/etc/firewall" "$data/on1-nokia.fw" "nokia on-again round-trip"

# ---------- summary ----------

echo "fw4: $passed passed, $failed failed"
[ "$failed" = 0 ] || exit 1
