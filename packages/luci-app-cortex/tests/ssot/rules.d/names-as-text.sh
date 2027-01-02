#!/bin/sh
# A page of the web UI that uses E(), dom. or ui. asks for the ones that show
# strings as text (cortex/e.js, dom.js, modal.js); without the line it would
# get LuCI's own. $1: the top of the luci-cortex checkout.
res=${1:?usage: names-as-text.sh TOP}/packages/luci-app-cortex/htdocs/luci-static/resources
fail=0

# need FILE USE MODULE NAME: a line with USE (comments left out) needs the require
need() {
	sed 's|^[[:space:]]*/\{0,1\}\*.*||; s|//.*||' "$1" | grep -qE "(^|[^A-Za-z0-9_.\$'])$2" || return 0
	grep -qxF "'require $3 as $4';" "$1" && return 0
	echo "${1#"$res"/}: uses $4 without 'require $3 as $4'"
	return 1
}

check() {
	need "$1" 'E\(' cortex.e E && need "$1" 'dom\.[a-z]' cortex.dom dom && need "$1" 'ui\.(showModal|hideModal|add[A-Z]|changes|menu|await[A-Z]|create[A-Z])' cortex.modal ui
}

[ -f "$res/cortex/dom.js" ] || { echo "cortex/dom.js not found"; exit 1; }
for f in "$res"/cortex/*.js $(find "$res/view" -name '*.js'); do
	case $f in */resources/cortex/dom.js|*/resources/cortex/e.js|*/resources/cortex/modal.js) continue ;; esac
	check "$f" || fail=1
done

# self-test: a page that forgot the line is found
t=$(mktemp) || exit 1
for l in "E('p', {}, name)" "dom.content(node, name)" "ui.showModal(name)"; do
	printf '%s\n' "$l" >"$t"
	if check "$t" >/dev/null; then echo "self-test: not found: $l"; fail=1; fi
done
rm -f "$t"

exit $fail
