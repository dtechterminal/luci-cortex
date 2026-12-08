#!/bin/sh
# Single source of truth: lists the router owns must not be copied into the
# web UI. Each rule is a pattern that marks a copy, and where the list lives.
# The UI reads them from the router instead (cortex.voice status: catalog).
# The rules are in rules.tsv and rules.d/*.tsv (one file per topic, so
# branches never touch the same file); rules.d/*.sh are equality checks. A self-test plants copies in a
# scratch directory and expects each to be caught: the samples in this
# script and one per line of every rules.d/*.plant file.
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
top=$(cd "$pkg/../.." && pwd)

# rules.tsv, rules.d/*.tsv, one rule per line, TAB-separated:
#   1 pattern (ERE) that marks a copy
#   2 where the fact lives (shown on a hit)
#   3 the files allowed to hold it: path suffixes separated by , or |
#     (optional)
#   4 scope (optional): empty or ui = the UI's .js/.ut; all = also the rpcd
#     ucode, shell and config files the packages install; or path globs
#     relative to the top of the repo, separated by , : only those files
#     are scanned, of any type (a topic scopes its rules to its own files)
#   5 a sample copy (optional): the self-test plants it in a file whose
#     path matches the scope (outside the owners) and expects this rule
#     to catch it
# Lines starting with # are comments. TAB is whitespace to read, so an
# empty column followed by a filled one is written as - .
TAB=$(printf '\t')

# in_scope PATH GLOBS: the path (relative to the top) matches one of the globs
in_scope() {
	local g r=1 IFS=,

	set -f
	for g in $2; do
		# shellcheck disable=SC2254
		case $1 in $g) r=0; break ;; esac
	done
	set +f

	return $r
}

# files BASE: the files under BASE, relative to it, not tests (a git
# checkout: what git lists, so ignored build trees are never walked)
files() {
	if [ "$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" = "$(cd "$1" && pwd -P)" ]; then
		git -C "$1" ls-files -co --exclude-standard
	else
		(cd "$1" && find . -name .git -prune -o -type f -print | sed 's|^\./||')
	fi | grep -vE '(^|/)tests/' | sort
}

# owned PATH OWNERS: the path ends in one of the owner suffixes
owned() {
	local o r=1

	set -f
	for o in $(printf '%s' "$2" | tr ',|' '  '); do
		case $1 in *"$o") r=0; break ;; esac
	done
	set +f

	return $r
}

# check DIR...: every rule of $rules over DIR (scoped rules: over every
# file under $base that the scope names; $noscope: over DIR, any file)
check() {
	local bad=0 pat why own scope sample rc f
	while IFS="$TAB" read -r pat why own scope sample; do
		case $pat in ''|'#'*) continue ;; esac
		[ "$own" != - ] || own=
		case $scope in -|ui) scope= ;; esac
		rc=0
		printf '' | grep -E -e "$pat" >/dev/null 2>&1 || rc=$?
		if [ "$rc" -gt 1 ]; then echo "grep failed on rule: $pat"; bad=1; continue; fi
		rc=0
		case $scope in
		'') grep -rnE --include='*.js' --include='*.ut' -e "$pat" "$@" >"$tmp/all" || rc=$? ;;
		all) grep -rnE --exclude-dir=tests -e "$pat" "$@" >"$tmp/all" || rc=$? ;;
		*)
			if [ -n "$noscope" ]; then
				grep -rnE -e "$pat" "$@" >"$tmp/all" || rc=$?
			else
				files "$base" >"$tmp/files"
				: >"$tmp/all"
				while IFS= read -r f; do
					in_scope "$f" "$scope" && [ -f "$base/$f" ] && grep -nHE -e "$pat" "$base/$f" >>"$tmp/all"
				done <"$tmp/files"
				[ -s "$tmp/all" ] || rc=1
			fi ;;
		esac
		if [ -n "$own" ] && [ "$rc" = 0 ]; then
			: >"$tmp/hits"
			while IFS= read -r f; do
				owned "${f%%:*}" "$own" || printf '%s\n' "$f" >>"$tmp/hits"
			done <"$tmp/all"
			[ -s "$tmp/hits" ] || rc=1
		else
			cp "$tmp/all" "$tmp/hits"
		fi
		case $rc in
		0) echo "copy of a router-owned list ($why):"; sed 's/^/    /' "$tmp/hits"; bad=1 ;;
		1) ;;
		*) echo "grep failed on rule: $pat"; bad=1 ;;
		esac
	done <"$rules"
	return $bad
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
pass=0 fail=0
rules=$tmp/rules base=$top noscope=
cat "$here/rules.tsv" >"$tmp/rules"
for f in "$here"/rules.d/*.tsv; do [ -f "$f" ] && cat "$f" >>"$tmp/rules"; done

# what ships: htdocs and ucode templates of every package (not the tests);
# scope "all" rules also see what the packages install (root/, files/)
ship=$(ls -d "$top"/packages/*/htdocs "$top"/packages/*/ucode "$top"/packages/*/root "$top"/packages/*/files 2>/dev/null)
[ -n "$ship" ] || { echo "FAIL no htdocs found under $top/packages"; exit 1; }
# shellcheck disable=SC2086
if check $ship >"$tmp/out"; then pass=$((pass + 1)); echo "ok   no copies in the shipped UI ($(echo $ship | wc -w) directories)"
else fail=$((fail + 1)); echo "FAIL the shipped UI has copies"; cat "$tmp/out"; fi

# self-test: each planted copy must be caught (a planted x.js is scanned
# by every rule, whatever its scope)
noscope=1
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

noscope=

# column 5: each rule's sample, planted at a path in its scope, is caught
# by that rule; a scoped rule ignores the same line outside its scope
cp "$tmp/rules" "$tmp/all-rules"
# and one of the self-test's own: a copy in a ucode file of a package
printf 'ssot-selftest-[0-9]+\tthe self-test\t-\tpackages/*/files/lib/cortex/*.uc\texport const X = "ssot-selftest-42";\n' >>"$tmp/all-rules"
# and a rule with the old default scope name "ui" (the UI's .js/.ut)
printf 'ssot-selftest-ui-[0-9]+\tthe self-test\t-\tui\tconst X = "ssot-selftest-ui-7";\n' >>"$tmp/all-rules"
rules=$tmp/one base=$tmp/plant
while IFS= read -r line; do
	case $line in ''|'#'*) continue ;; esac
	printf '%s\n' "$line" >"$tmp/one"
	IFS="$TAB" read -r pat why own scope sample <"$tmp/one"
	[ "$own" != - ] || own=
	case $scope in -|ui) scope= ;; esac
	[ -n "$sample" ] || continue
	case $scope in
	'') path=packages/x/htdocs/x.js ;;
	all) path=packages/x/root/x.uc ;;
	*)
		path=
		set -f
		for g in $(printf '%s' "$scope" | tr ',' ' '); do
			p=$(printf '%s' "$g" | sed 's/\*\*/x/g; s/\*/x/g; s/\?/x/g; s/\[[^]]*\]/x/g')
			owned "$p" "$own" || { path=$p; break; }
		done
		set +f ;;
	esac
	n=$((n + 1))
	[ -n "$path" ] || { fail=$((fail + 1)); echo "FAIL self-test $n: no path in the scope of: $pat"; continue; }
	rm -rf "$tmp/plant" && mkdir -p "$tmp/plant/$(dirname "$path")"
	printf '%s\n' "$sample" >"$tmp/plant/$path"
	if check "$tmp/plant" >/dev/null; then fail=$((fail + 1)); echo "FAIL self-test $n (sample at $path) not caught: $sample"
	else pass=$((pass + 1)); echo "ok   self-test $n caught (sample at $path)"; fi
	case $scope in ''|all) continue ;; esac
	n=$((n + 1))
	rm -rf "$tmp/plant" && mkdir -p "$tmp/plant/packages/out-of-scope"
	printf '%s\n' "$sample" >"$tmp/plant/packages/out-of-scope/x.js"
	if check "$tmp/plant" >/dev/null; then pass=$((pass + 1)); echo "ok   self-test $n: out of scope, not caught"
	else fail=$((fail + 1)); echo "FAIL self-test $n: a scoped rule caught a file outside its scope: $pat"; fi
done <"$tmp/all-rules"

# rules.d/<topic>.sh: equality checks of copies that must stay (two
# runtimes that cannot share a file); each gets the top of the repo and
# exits non-zero on drift
for f in "$here"/rules.d/*.sh; do
	[ -f "$f" ] || continue
	if sh "$f" "$top"; then pass=$((pass + 1)); echo "ok   $(basename "$f")"
	else fail=$((fail + 1)); echo "FAIL $(basename "$f")"; fi
done

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
