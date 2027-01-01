#!/bin/sh
# No page asks the router by the clock for what its event stream can bring.
# Every timer of a page's code stands in timers.list with its reason; a new one
# fails here. $1: the top of the luci-cortex checkout.
top=${1:?usage: timers.sh TOP}
list=$(dirname "$0")/timers.list
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT

# timers DIR...: "file<TAB>line of code" of every timer in there
timers() {
	grep -rnE 'poll\.add\(|(data|this)\.poll\([^)]|setTimeout\(|setInterval\(|\.follow\(.*on: null' "$@" --include='*.js' --include='*.ut' |
		awk '{ f = $0; sub(/:.*/, "", f); l = $0; sub(/^[^:]*:[0-9]+:/, "", l)
			sub(/^.*\/(resources|cortex)\/(cortex\/|view\/|menu-|header)/, "&", f)
			if (l ~ /^[ \t]*(\/\/|\*|\/\*)/) next
			# a follower without a topic has a feed
			if (l ~ /\.follow\(/ && l ~ /feed/) next
			revokes = l ~ /revokeObjectURL|saveFile\(/
			if (!revokes) print f "\t" l }'
}

# check: the timers on stdin that nothing in the list stands for
check() {
	awk -F '\t' -v list="$list" '
		BEGIN { while ((getline x < list) > 0) { if (x ~ /^#/ || x == "") continue
			if (split(x, a, "\t") != 3 || a[3] == "") { print "timers.list: needs a file, a piece of the line and a reason: " x; bad = 1; continue }
			n++; file[n] = a[1]; part[n] = a[2] } }
		{ f = $1; l = substr($0, length(f) + 2); ok = 0
			for (i = 1; i <= n; i++)
				if (substr(f, length(f) - length(file[i]) + 1) == file[i] && index(l, part[i])) { ok = 1; used[i] = 1; break }
			if (!ok) { sub(/^[ \t]+/, "", l); print f ": a new timer: " l; bad = 1 } }
		END { for (i = 1; i <= n; i++) if (!used[i]) { print "timers.list: no such timer any more: " file[i] ": " part[i]; bad = 1 }
			exit bad }'
}

app=$top/packages/luci-app-cortex/htdocs theme=$top/packages/luci-theme-cortex
timers "$app" "$theme/htdocs" "$theme/ucode" >"$tmp/all"
check <"$tmp/all" >"$tmp/out" || {
	cat "$tmp/out"
	echo "timers: show it with data.follow(), net.next() or renew.page() (news of cortex-live), or give the reason in timers.list"
	exit 1
}

# this check itself: planted timers are found
mkdir -p "$tmp/p/view/cortex"
while IFS= read -r l; do
	printf '%s\n' "$l" >"$tmp/p/view/cortex/planted.js"
	{ cat "$tmp/all"; timers "$tmp/p"; } | check >/dev/null && { echo "timers.sh: not found: $l"; exit 1; }
done <<-'P'
	data.poll(() => this.status(), 5);
	poll.add(() => callStatus(), 10);
	window.setInterval(() => this.refresh(), 5000);
	return new Promise((ok) => setTimeout(ok, 1000)).then(ask);
	data.follow(() => this.refresh(), 5, { on: null, rest: 5 });
P
exit 0
