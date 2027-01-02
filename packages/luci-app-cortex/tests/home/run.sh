#!/bin/sh
# The first page: LuCI's own dispatcher, menu and themes with the packages'
# files, on a free port of 127.0.0.1 (home.mjs). The router's address and the
# sign-in lead to the Cortex dashboard with every theme, LuCI's pages open from
# their links, and who asked for a page before signing in gets that page.
# Then in a browser: a person's clicks, on a computer and on a phone.
#
# A second time with the patches of the other routers (DTTOS_MAIN, a checkout
# of DTTOS-wrt-main), when they fit these packages.
#
# Needs what tests/pages needs: node 22, the host ucode, LuCI's source around
# LUCI_WWW, and Chromium for the second half. Without them it says so and is
# skipped; with PAGES_BROWSER=1 that is a failure.
set -e
here=$(cd "$(dirname "$0")" && pwd)
skip() { echo "skip the first page ($1)"; [ "${PAGES_BROWSER:-}" != 1 ] || exit 1; exit 0; }

top=$(cd "$here/../../../.." && pwd)
H=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}
UCODE=${UCODE:-$H/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode || true)
[ -n "$UCODE" ] || skip "no ucode"
LUCI_WWW=${LUCI_WWW:-$top/openwrt/feeds/luci/modules/luci-base/htdocs}
luci=$(cd "$LUCI_WWW/../../.." 2>/dev/null && pwd) || skip "no LuCI (LUCI_WWW)"
[ -f "$luci/modules/luci-base/ucode/dispatcher.uc" ] || skip "no LuCI source around LUCI_WWW"
node=${NODE:-}
for n in "$(command -v node || true)" "$HOME"/.local/lib/nodejs/*/bin/node; do
	[ -z "$node" ] && [ -x "$n" ] && "$n" -e 'process.exit(typeof WebSocket == "function" ? 0 : 1)' && node=$n
done
[ -n "$node" ] || skip "no node 22"
chromium=${CHROMIUM:-}
for c in chromium chromium-browser google-chrome google-chrome-stable; do
	[ -n "$chromium" ] || chromium=$(command -v "$c" || true)
done
[ -n "$chromium" ] || skip "no Chromium"

work=$(mktemp -d "${TMPDIR:-/tmp}/cortex-home.XXXXXX")
trap 'rm -rf "$work"' EXIT
export UCODE UCODE_SO="$H/lib/ucode" LUCI_WWW

# a router's files below $1, from the packages in $2
root() {
	u=$1/usr/share/ucode/luci
	mkdir -p "$u/template" "$1/www" "$1/tmp" "$1/usr/share/luci" "$1/usr/share/rpcd"
	for p in "$luci/modules/luci-base" "$luci/modules/luci-mod-status" "$luci/modules/luci-mod-system" "$luci/modules/luci-mod-network" \
		"$luci/themes/luci-theme-bootstrap" "$2/luci-theme-cortex" "$2/luci-app-cortex"; do
		[ ! -d "$p/ucode" ] || cp -R "$p/ucode/." "$u/"
		[ ! -d "$p/htdocs" ] || cp -R "$p/htdocs/." "$1/www/"
		[ ! -d "$p/root/www" ] || cp -R "$p/root/www/." "$1/www/"
		for d in luci/menu.d rpcd/acl.d ucode; do
			[ ! -d "$p/root/usr/share/$d" ] || { mkdir -p "$1/usr/share/$d"; cp -R "$p/root/usr/share/$d/." "$1/usr/share/$d/"; }
		done
	done
	# what LuCI looks for on the router is looked for below $1
	grep -rlE "'/(usr/share|usr/lib|tmp)/|\"/(usr/share|tmp)/" "$u" "$1/usr/share/luci/menu.d" | while read -r f; do
		sed -i -E "s#(['\"])/(usr/share|usr/lib|tmp)/#\1$1/\2/#g" "$f"
	done
}

# both at once; each has its own files, ports and browser
run() { HOME_ROOT=$work/$1 CORTEX_PACKAGES=$2 "$node" "$here/home.mjs" "$chromium" > "$work/$1.out" 2>&1; }
fail=0
root "$work/own" "$top/packages"
run own "$top/packages" & own=$!

patches=${DTTOS_MAIN:-/nonexistent}/configs/feed-patches/cortex
why=
if [ -d "$patches" ]; then
	mkdir "$work/src"
	cp -R "$top/packages" "$work/src/packages"
	for p in "$patches"/*.patch; do
		patch -s -f -p1 -d "$work/src" < "$p" > "$work/patch.log" 2>&1 || { why="${p##*/} does not fit: DTTOS-wrt-main has it for another version"; break; }
	done
	if [ -z "$why" ]; then
		root "$work/patched" "$work/src/packages"
		run patched "$work/src/packages" || fail=1
	fi
else
	why=DTTOS_MAIN
fi
wait $own || fail=1
cat "$work/own.out"
if [ -n "$why" ]; then echo "skip the first page with the other routers' patches ($why)"
else echo "with the other routers' patches:"; cat "$work/patched.out"; fi
exit $fail
