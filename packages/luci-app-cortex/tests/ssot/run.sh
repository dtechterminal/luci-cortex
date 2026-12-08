#!/bin/sh
# Single source of truth: lists the router owns must not be copied into the
# web UI. Each rule is a pattern that marks a copy, and where the list lives.
# The UI reads them from the router instead (cortex.voice status: catalog).
# The rules are in rules.tsv. A self-test plants one copy per rule in a
# scratch directory and expects each to be caught.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)

# rules.tsv: <pattern (ERE)> TAB <where the list lives> [TAB <the one file
# allowed to hold it, a path suffix>]
TAB=$(printf '\t')

# check DIR...: every rule over the UI's JavaScript and templates in DIR
check() {
	local bad=0 pat why own rc
	while IFS="$TAB" read -r pat why own; do
		[ -n "$pat" ] || continue
		rc=0
		grep -rnE --include='*.js' --include='*.ut' -e "$pat" "$@" >"$tmp/all" || rc=$?
		if [ -n "$own" ] && [ "$rc" = 0 ]; then
			grep -vF -- "$own:" "$tmp/all" >"$tmp/hits" || rc=1
		else
			cp "$tmp/all" "$tmp/hits"
		fi
		case $rc in
		0) echo "copy of a router-owned list ($why):"; sed 's/^/    /' "$tmp/hits"; bad=1 ;;
		1) ;;
		*) echo "grep failed on rule: $pat"; bad=1 ;;
		esac
	done <"$here/rules.tsv"
	return $bad
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
pass=0 fail=0

# what ships: htdocs and ucode templates of every package (not the tests)
ship=$(ls -d "$top"/packages/*/htdocs "$top"/packages/*/ucode 2>/dev/null)
[ -n "$ship" ] || { echo "FAIL no htdocs found under $top/packages"; exit 1; }
# shellcheck disable=SC2086
if check $ship >"$tmp/out"; then pass=$((pass + 1)); echo "ok   no copies in the shipped UI ($(echo $ship | wc -w) directories)"
else fail=$((fail + 1)); echo "FAIL the shipped UI has copies"; cat "$tmp/out"; fi

# self-test: each planted copy must be caught
n=0
for line in "const DEFAULT_CODECS = [ 'evs', 'amrwb' ];" \
	"help: _('Jio: EVS, AMR-WB, AMR-NB, then G.711')" \
	"const R = { cz: 'Czechia' };" \
	"const REGIONS = { in: 'India' };" \
	"const lbl = (n) => n.length <= 4 ? n.toUpperCase() : n;" \
	"const m = /^(lan|wan)(\\d+)\$/.exec(d);" \
	"const IFNAMES = { voip: 'VoIP' };" \
	"label: w.interface.toUpperCase()" \
	"iface: (s.interface || '').toUpperCase(),"; do
	n=$((n + 1))
	rm -rf "$tmp/plant" && mkdir -p "$tmp/plant"
	printf '%s\n' "$line" >"$tmp/plant/x.js"
	if check "$tmp/plant" >/dev/null; then fail=$((fail + 1)); echo "FAIL self-test $n not caught: $line"
	else pass=$((pass + 1)); echo "ok   self-test $n caught"; fi
done

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
