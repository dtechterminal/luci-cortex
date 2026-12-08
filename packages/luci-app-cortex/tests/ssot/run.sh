#!/bin/sh
# Single source of truth: lists the router owns must not be copied into the
# web UI. Each rule is a pattern that marks a copy, and where the list lives.
# The UI reads them from the router instead (cortex.voice status: catalog).
# The rules are in rules.tsv and rules.d/*.tsv (one file per topic, so
# branches never touch the same file). A self-test plants copies in a
# scratch directory and expects each to be caught: the samples in this
# script and one per line of every rules.d/*.plant file.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)

# rules.tsv, rules.d/*.tsv: <pattern (ERE)> TAB <where the list lives>
# [TAB <the one file allowed to hold it, a path suffix, or empty>
# [TAB <scope: ui (default) = the UI's .js/.ut, all = also the rpcd ucode,
# shell and config files the packages install>]]
# Lines starting with # are comments.
TAB=$(printf '\t')

# check DIR...: every rule over the UI's JavaScript and templates in DIR
check() {
	local bad=0 pat why own scope rc
	while IFS="$TAB" read -r pat why own scope; do
		case $pat in ''|'#'*) continue ;; esac
		rc=0
		if [ "$scope" = all ]; then
			grep -rnE --exclude-dir=tests -e "$pat" "$@" >"$tmp/all" || rc=$?
		else
			grep -rnE --include='*.js' --include='*.ut' -e "$pat" "$@" >"$tmp/all" || rc=$?
		fi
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
	done <"$tmp/rules"
	return $bad
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
pass=0 fail=0
cat "$here/rules.tsv" >"$tmp/rules"
for f in "$here"/rules.d/*.tsv; do [ -f "$f" ] && cat "$f" >>"$tmp/rules"; done

# what ships: htdocs and ucode templates of every package (not the tests);
# scope "all" rules also see what the packages install (root/, files/)
ship=$(ls -d "$top"/packages/*/htdocs "$top"/packages/*/ucode "$top"/packages/*/root "$top"/packages/*/files 2>/dev/null)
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

# rules.d/<topic>.plant: one planted copy per line, each must be caught
for f in "$here"/rules.d/*.plant; do
	[ -f "$f" ] || continue
	while IFS= read -r line; do
		[ -n "$line" ] || continue
		n=$((n + 1))
		rm -rf "$tmp/plant" && mkdir -p "$tmp/plant"
		printf '%s\n' "$line" >"$tmp/plant/x.js"
		if check "$tmp/plant" >/dev/null; then fail=$((fail + 1)); echo "FAIL self-test $n ($(basename "$f")) not caught: $line"
		else pass=$((pass + 1)); echo "ok   self-test $n caught ($(basename "$f"))"; fi
	done <"$f"
done

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
