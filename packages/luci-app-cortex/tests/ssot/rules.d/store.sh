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

# self-test: each is found
t=$(mktemp) || exit 1
for l in "snprintf(sql, n, \"... WHERE name = '%s'\", name);" 'snprintf(sql, n, "... WHERE id = %s", id);' 'sql = sqlite3_mprintf("%Q", name);' 'sqlite3_str_appendf(s, "\"%w\"", key);'; do
	printf '%s\n' "$l" >"$t"
	bad "$t" >/dev/null || { echo "self-test: not found: $l"; fail=1; }
done
rm -f "$t"

exit $fail
