#!/bin/sh
# In the one file with SQL (cortex-store), no text is put between the quotes of
# a statement: values are bound. And cortex-nas hides the folder the store has
# on a drive. $1: the top of the luci-cortex checkout.
top=${1:?usage: store.sh TOP}
c=$top/packages/cortex-store/src/store.c nas=$top/packages/cortex-nas/files/lib/cortex/nas.uc
fail=0

# bad FILE: a quoted or glued-in value, or a way around the locks
bad() {
	local r=1

	grep -nE "'%[a-z]|=[ ]*%s|%[qQ]|ENABLE_LOAD_EXTENSION, 1|sqlite3_(enable_load_extension|load_extension|create_function)|ATTACH " "$1" && r=0
	# a name between double quotes is one of DEFS: the line or the next says so
	awk '{ n = $0; if (p != "" && n !~ /(->|\]\.)name|def->time/) { print p; f = 1 } p = "" }
		/\\"%[ws]\\"/ && !/(->|\]\.)name|def->time/ { p = FNR ":" $0 }
		END { if (p != "") { print p; f = 1 } exit !f }' "$1" && r=0
	return $r
}

if bad "$c"; then echo "store.c: a value goes into a statement as ? with sqlite3_bind_*"; fail=1; fi
for k in DEFENSIVE,1 TRUSTED_SCHEMA,0 ENABLE_TRIGGER,0 ENABLE_VIEW,0 ENABLE_LOAD_EXTENSION,0 DQS_DML,0 DQS_DDL,0; do
	grep -q "SQLITE_DBCONFIG_${k%,*}, ${k#*,}, NULL" "$c" || { echo "store.c: $k is not set any more"; fail=1; }
done
grep -q 'SQLITE_LIMIT_ATTACHED, 0)' "$c" || { echo "store.c: another database could be attached"; fail=1; }

dir=$(sed -n 's/^#define DIR_DRIVE[^"]*"\([^"]*\)".*/\1/p' "$c")
[ -n "$dir" ] && grep -qF "HIDDEN = '/$dir*/'" "$nas" || { echo "cortex-nas does not hide the store's folder ($dir)"; fail=1; }

# Limits that both sides have. num FILE NAME: the number of a constant
num() { sed -n "s/.*[ ,]$2 = \([0-9]*\)[,;].*/\1/p" "$top/packages/$1" | head -n 1; }
rows() { sed -n "s/^	{ \"$1\", P_[A-Z]*, \"time\", false, \([0-9]*\), .*/\1/p" "$c"; }
# room STORE WANT HOW: the store has WANT rows, and with HOW = about up to an eighth more
room() {
	r=$(rows "$1"); w=$(($2)) || w=0
	[ "${r:-0}" -ge "$w" ] && [ "$w" -gt 0 ] && [ "$r" -le $((w + ${3:-0} * w / 8)) ] || { echo "store.c: $1 has ${r:-no} rows, its service needs $w"; fail=1; }
}
charts=luci-app-cortex/root/usr/share/ucode/cortex/charthistory.uc
clients=$(sed -n 's/.*opts?\.max_clients ?? \([0-9]*\).*/\1/p' "$top/packages/cortex-clientid/files/lib/cortex/clientid/history.uc")
room speedtest "$(num cortex-speedtest/files/lib/cortex/speedtest.uc HISTORY_MAX)"
room chanai "$(num cortex-chanai/files/lib/cortex/chanai.uc HISTORY_CAP)"
# 40 days; one row more for what is counted together
room latency "40 * 288 * $(num cortex-latency/files/lib/cortex/latency.uc MAX_TARGETS)" 1
room traffic "40 * 24 * (${clients:-0} + 1)" 1
room ports "40 * 24 * $(num $charts PORTS)" 1
room usage "40 * ($(num $charts PAIRS) + 1)" 1
free=$(sed -n 's/^#define FLASH_FREE[ 	]*(\([0-9]*\) << 10).*/\1/p' "$c")
[ -n "$free" ] && grep -qF "FLASH_FREE = $free * 1024;" "$top/packages/cortex-common/files/lib/cortex/common.uc" || { echo "store.c and common.uc leave different room on the flash"; fail=1; }

# A table only grows at its end, or the history of every router is set aside:
# store.c begins with what store.tables has (the released ones; add to it, never change it)
tables() {
	awk '/^static const struct col [A-Z]+\[\]/ { n = tolower($5); sub(/\[.*/, "", n); next } /^};/ { if (n != "") print n l; n = l = "" }
		n != "" { while (match($0, /{ "[a-z_]+", T_[A-Z]+/)) { s = substr($0, RSTART + 3, RLENGTH - 3); sub(/", T_/, ":", s); l = l " " s; $0 = substr($0, RSTART + RLENGTH) } }' "$1"
}
# kept FILE: every released table is at the beginning of one in FILE
kept() { tables "$1" | awk 'NR == FNR { now[$1] = $0 " "; next } !/^#/ && NF && index(now[$1], $0 " ") != 1 { print "store.c: the table " $1 " does not begin with its released columns"; f = 1 } END { exit f }' - "$here/store.tables"; }
here=$(dirname "$0")
kept "$c" || fail=1

# self-test: each is found
t=$(mktemp) || exit 1
for l in "snprintf(sql, n, \"... WHERE name = '%s'\", name);" 'snprintf(sql, n, "... WHERE id = %s", id);' 'sql = sqlite3_mprintf("%Q", name);' 'sqlite3_str_appendf(s, "\"%w\"", key);'; do
	printf '%s\n' "$l" >"$t"
	bad "$t" >/dev/null || { echo "self-test: not found: $l"; fail=1; }
done
for e in 's/{ "ms", T_REAL, false },//' 's/{ "ms", T_REAL/{ "ms", T_INT/' 's/{ "wan", T_TEXT, false }, { "ms"/{ "x", T_INT, false }, &/'; do
	sed "$e" "$c" >"$t"
	! kept "$t" >/dev/null || { echo "self-test: a changed table was not found: $e"; fail=1; }
done
sed 's/{ "ms", T_REAL, false },/& { "x", T_INT, false },/' "$c" >"$t"
kept "$t" >/dev/null || { echo "self-test: a column at the end is allowed"; fail=1; }
rm -f "$t"

exit $fail
