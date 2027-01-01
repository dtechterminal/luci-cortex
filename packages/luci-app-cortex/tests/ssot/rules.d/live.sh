#!/bin/sh
# The topics of the news stand in cortex-live (TOPICS). Who sends news
# (cortex.changed) and what the pages keep by topic (cortex/net.js COVER) name
# only those. $1: the top of the luci-cortex checkout.
top=${1:?usage: live.sh TOP}
app=$top/packages/luci-app-cortex
net=$app/htdocs/luci-static/resources/cortex/net.js
topics=$(sed -n '/^const TOPICS = {/,/};/p' "$app/root/usr/sbin/cortex-live" | grep -oE '[a-z]+:' | tr -d :)
fail=0

[ -n "$topics" ] || { echo "cortex-live: TOPICS not found"; exit 1; }

# known FILE TOPIC...
known() {
	local file=$1 t; shift

	[ $# -gt 0 ] || { echo "$file: no topics found"; fail=1; }
	for t; do
		echo "$topics" | grep -qx "$t" || { echo "$file: cortex-live has no topic '$t'"; fail=1; }
	done
}

for f in $(grep -rlE "event\('cortex\.changed'" "$top"/packages/*/files "$app/root"); do
	# the helper itself: its callers are next
	case $f in */cortex/news.uc) continue ;; esac
	# shellcheck disable=SC2046
	known "${f#"$top"/}" $(sed -n "s/.*event('cortex\.changed', { what: '\([^']*\)'.*/\1/p" "$f")
done

# cortex.news, and shell scripts
for f in $(grep -rlE "cortex\.news'|ubus send cortex\.changed" "$top"/packages/*/files "$app/root"); do
	case $f in */cortex/news.uc) continue ;; esac
	# shellcheck disable=SC2046
	known "${f#"$top"/}" $(grep -v '^ *//' "$f" | grep -oE "news\('[a-z]+'\)|cortex\.changed '\{\"what\":\"[a-z]+" | sed "s/.*[('\"]\([a-z][a-z]*\).*/\1/")
done

if grep -q 'cortex\.live' "$net"; then
	# shellcheck disable=SC2046
	known cortex/net.js $(sed -n '/^const COVER = {/,/^};/p' "$net" | grep -oE "\[ *'[a-z ]+'" | tr -d "['")
fi

# what the pages ask for all the time (net.feed) are feeds of cortex-live
feeds=$(sed -n '/^const FEEDS = {/,/^};/p' "$app/root/usr/sbin/cortex-live" | sed -nE 's/^\t([a-z]+): (\{|calls\().*/\1/p')
[ -n "$feeds" ] || { echo "cortex-live: FEEDS not found"; fail=1; }
for t in $(grep -rhoE "net\.(feed|fed)\('[a-z]+'" "$app/htdocs" | sed "s/.*'\([a-z]*\)'/\1/" | sort -u); do
	echo "$feeds" | grep -qx "$t" || { echo "a page asks for the feed '$t', which cortex-live has not"; fail=1; }
done

# what a page waits for (data.follow(), renew.page(), net.onNews(), net.next())
waits=$(grep -rhoE "(\{ |, )(on|feed): '[a-z ]+'|net\.(onNews|next)\('[a-z ]+'" "$app/htdocs/luci-static/resources/cortex" "$app/htdocs/luci-static/resources/view" | sed "s/.*'\([a-z ]*\)'/\1/" | tr ' ' '\n' | sort -u)
[ -n "$waits" ] || { echo "no page waits for news"; fail=1; }
for t in $waits; do
	printf '%s\n' "$topics" "$feeds" | grep -qx "$t" || { echo "a page waits for '$t', which cortex-live does not tell"; fail=1; }
done

# the right a feed asks for is one the pages have (an ACL of this feed), or
# that of a question they ask another feed's service
acl=$(ls "$app"/root/usr/share/rpcd/acl.d/*.json "$top"/packages/*/files/*acl*.json 2>/dev/null)
sed -n "s/.*right: \[ '[a-z]*', '\([^']*\)'.*/\1/p; s/^\t[a-z]*: calls([0-9]*, '\([^']*\)'.*/\1/p" "$app/root/usr/sbin/cortex-live" >"${TMPDIR:-/tmp}/rights.$$"
while IFS= read -r t; do
	# shellcheck disable=SC2086
	grep -qF "\"$t\"" $acl || grep -rqF "'$t'" "$app/htdocs" || { echo "cortex-live: no page has the right '$t'"; fail=1; }
done <"${TMPDIR:-/tmp}/rights.$$"
rm -f "${TMPDIR:-/tmp}/rights.$$"

exit $fail
