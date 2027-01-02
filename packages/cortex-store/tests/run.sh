#!/bin/sh
# Host tests of cortex.store: built with the host compiler against the host's
# SQLite, then against a model (test.uc, two seeds), and with a writer that is
# killed (cut.uc). Needs a C compiler, sqlite3.h and the host ucode with its
# headers; without them it is skipped, with CI set that is a failure.
#
# SQLITE_PREFIX=DIR: the SQLite there (include, lib), not the system's.
# STORE_OUT=DIR: keeps the built module there, for the tests of its users
# (-L "DIR/*.so", CORTEX_STORE_ROOT=a scratch folder).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
sh "$here/upgrade.sh" "$pkg/files/cortex-store.upgrade"
. "$here/build.sh"
UCODE=${UCODE:-$H/bin/ucode}
skip() { if [ -n "$CI" ]; then echo "FAIL cortex.store cannot be tested: $1"; exit 1; fi; echo "skip cortex.store: $1"; exit 0; }
[ -x "$UCODE" ] || skip "no ucode"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
store_build "$tmp/so" || skip "$STORE_WHY"
if [ -n "$STORE_OUT" ]; then mkdir -p "$STORE_OUT/cortex"; cp "$tmp/so/cortex/store.so" "$STORE_OUT/cortex/"; fi
uc() { CORTEX_STORE_ROOT=$1; export CORTEX_STORE_ROOT; shift; "$UCODE" -S -L "$tmp/so/*.so" -L "$H/lib/ucode/*.so" "$@"; }

# files that look like ours and are not
mkdir -p "$tmp/0/drive" "$tmp/1/strange"
uc "$tmp/0" -e 'import * as s from "cortex.store"; const d = s.open("flows", { mount: getenv("CORTEX_STORE_ROOT") + "/drive" }); d.add([ { id: 1, start: 1, site: "x" } ]); d.flush();'
(unset LD_LIBRARY_PATH; python3 "$here/prepare.py" "$tmp/0/drive/.dttos/flows.db" "$tmp/1/strange")
mkdir "$tmp/2"; cp -r "$tmp/1/strange" "$tmp/2/"

for seed in 1 2; do (uc "$tmp/$seed" "$here/test.uc" $seed >"$tmp/log$seed" 2>&1; echo $? >"$tmp/rc$seed") & done
(	# a power cut is worse than this: what it does to the order of writes is SQLite's part
	mkdir -p "$tmp/3/drive"
	for i in 1 2 3 4 5 6 7 8; do
		rm -f "$tmp/started"
		# exec: the kill is for the writer, not for a shell around it
		(CORTEX_STORE_ROOT=$tmp/3; export CORTEX_STORE_ROOT; exec "$UCODE" -S -L "$tmp/so/*.so" -L "$H/lib/ucode/*.so" "$here/cut.uc" write) >"$tmp/started" 2>&1 & p=$!
		sleep "0.$((i * 7 % 10))$i"; kill -9 $p; wait $p 2>/dev/null || true
		uc "$tmp/3" "$here/cut.uc" check
	done >"$tmp/log3" 2>&1; echo $? >"$tmp/rc3") 2>/dev/null &
wait
fail=0
for i in 1 2 3; do
	[ "$(cat "$tmp/rc$i")" = 0 ] && ! grep -q FAIL "$tmp/log$i" || { fail=1; echo "FAIL part $i"; }
	if [ $i = 3 ] && [ $fail = 0 ]; then echo "cortex.store: killed 8 times, whole each time"; else tail -n 20 "$tmp/log$i"; fi
done
exit $fail
