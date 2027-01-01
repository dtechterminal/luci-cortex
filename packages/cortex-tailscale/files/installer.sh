#!/bin/sh
# cortex-tailscale installer: the official static build (for this CPU) from
# pkgs.tailscale.com (checked against its published SHA-256).
#
#   install [--background] [--version=X]   install or update to the latest
#   install|remove --detach                 the web page's job: "running" is
#                                           written now, the job runs on
#   remove                                  stop, delete binaries (state kept)
#   check                                   print "installed latest" versions
#   latest [SECONDS]                        print the latest version
#
# Progress for the web page: $TS_JOB (state=..., message=..., time=...),
# written here only (rpcd cortex.tailscale reads it), and the log $TS_LOG.
# "tailscale update" works too: Tailscale is not an apk package here, so
# its updater uses the same tarball and restarts /etc/init.d/tailscale.

. /usr/share/cortex-tailscale/env.sh

WORK=/root/.cache/cortex-tailscale

state() { printf 'state=%s\nmessage=%s\ntime=%s\n' "$1" "$2" "$(date +%s)" > "$TS_JOB"; echo "$(date '+%F %T') $1: $2" >> "$TS_LOG"
	# tells the open pages (cortex-live)
	ubus send cortex.changed '{"what":"tailscale"}' 2>/dev/null || :; }
arch() {
	case "$(uname -m)" in
		aarch64) echo arm64 ;; armv7*|armv8l) echo arm ;; x86_64) echo amd64 ;;
		mips) echo mips ;; mipsel) echo mipsle ;; *) uname -m ;;
	esac
}
installed() { [ -x "$TS_BIN" ] && "$TS_BIN" version 2>/dev/null | head -n1; }
# the latest release's version (curl's time limit: $1, default 30 s)
latest() {
	curl -fsS --max-time "${1:-30}" "$TS_FEED/?mode=json" 2>/dev/null |
		jsonfilter -e '@.TarballsVersion' 2>/dev/null
}

do_install() {
	local ver="$1" a tgz dir free need
	a=$(arch)
	state running "Looking up the latest Tailscale release"
	[ -n "$ver" ] || ver=$(latest)
	[ -n "$ver" ] || { state failed "Cannot reach pkgs.tailscale.com. Check the Internet connection."; return 1; }
	tgz="tailscale_${ver}_${a}.tgz"

	if [ "$(installed)" = "$ver" ] && [ -x "$TS_DAEMON" ]; then
		state done "Tailscale $ver is already installed."
		uci -q set cortex-tailscale.main.installed=1; uci -q commit cortex-tailscale
		return 0
	fi

	free=$(df -k "${TS_BIN%/*}" | awk 'NR==2 {print $4}')
	need=120000
	[ "${free:-0}" -ge "$need" ] || { state failed "Not enough free flash space (${free} KB free, about ${need} KB needed)."; return 1; }

	rm -rf "$WORK"; mkdir -p "$WORK"
	state running "Downloading Tailscale $ver"
	curl -fsSL --max-time 600 -o "$WORK/$tgz" "$TS_FEED/$tgz" &&
		curl -fsSL --max-time 30 -o "$WORK/$tgz.sha256" "$TS_FEED/$tgz.sha256" || {
		rm -rf "$WORK"; state failed "Download of $tgz failed."; return 1; }

	state running "Checking the download"
	[ "$(sha256sum "$WORK/$tgz" | cut -d' ' -f1)" = "$(tr -d ' \n' < "$WORK/$tgz.sha256" | cut -c1-64)" ] || {
		rm -rf "$WORK"; state failed "The download does not match its published SHA-256."; return 1; }

	state running "Unpacking"
	tar -xzf "$WORK/$tgz" -C "$WORK" || { rm -rf "$WORK"; state failed "Unpacking failed."; return 1; }
	dir="$WORK/tailscale_${ver}_${a}"
	[ -x "$dir/tailscale" ] && [ -x "$dir/tailscaled" ] || { rm -rf "$WORK"; state failed "The archive has no tailscale binaries."; return 1; }
	"$dir/tailscale" version >/dev/null 2>&1 || { rm -rf "$WORK"; state failed "The new binary does not run on this router."; return 1; }

	state running "Installing Tailscale $ver"
	cp "$dir/tailscale" "$TS_BIN.new" && cp "$dir/tailscaled" "$TS_DAEMON.new" &&
		chmod 755 "$TS_BIN.new" "$TS_DAEMON.new" || {
		rm -f "$TS_BIN.new" "$TS_DAEMON.new"; rm -rf "$WORK"; state failed "Could not write to ${TS_BIN%/*}."; return 1; }
	rm -rf "$WORK"
	mv -f "$TS_BIN.new" "$TS_BIN"
	mv -f "$TS_DAEMON.new" "$TS_DAEMON"

	uci -q set cortex-tailscale.main.installed=1; uci -q commit cortex-tailscale
	/etc/init.d/tailscale enable
	/etc/init.d/tailscale restart
	state done "Tailscale $ver is installed."
}

do_remove() {
	state running "Removing Tailscale"
	"$TS_BIN" down >/dev/null 2>&1
	/etc/init.d/tailscale stop
	rm -f "$TS_BIN" "$TS_DAEMON"
	uci -q set cortex-tailscale.main.installed=0; uci -q commit cortex-tailscale
	state done "Tailscale was removed. Its login is kept in $TS_STATE_DIR; delete that folder to forget this router's identity."
}

bg=0 detach=0 ver= cmd=$1; shift
for a; do case "$a" in --background) bg=1 ;; --detach) detach=1 ;; --version=*) ver=${a#--version=} ;; esac; done

case "$cmd" in
	check) echo "$(installed) $(latest)" ; exit 0 ;;
	latest) case "$1" in ''|*[!0-9]*) latest ;; *) latest "$1" ;; esac; exit 0 ;;
	install|remove) ;;
	*) echo "usage: $0 install [--background|--detach] [--version=X] | remove [--detach] | check | latest" >&2; exit 2 ;;
esac

if [ "$bg" = 1 ]; then
	# reinstall after a firmware upgrade: wait for the Internet (up to 10 min)
	( n=0; while [ $n -lt 60 ] && ! curl -fsS --max-time 10 -o /dev/null "$TS_FEED/" 2>/dev/null; do n=$((n+1)); sleep 10; done
	  exec "$0" "$cmd" ${ver:+--version=$ver} ) </dev/null >/dev/null 2>&1 &
	exit 0
fi

if [ "$detach" = 1 ]; then
	# the web page's job: "running" is in the job file before this returns,
	# so the page's next status poll sees it, not the last job's result.
	# A job already running keeps its file.
	exec 9>"$TS_LOCK"
	flock -n 9 || { echo "Another Tailscale install or removal is running." >&2; exit 1; }
	exec 9>&-
	state running "Starting"
	( exec "$0" "$cmd" ${ver:+--version=$ver} ) </dev/null >/dev/null 2>&1 &
	exit 0
fi

exec 9>"$TS_LOCK"
flock -n 9 || { echo "Another Tailscale install or removal is running." >&2; exit 1; }
case "$cmd" in install) do_install "$ver" ;; remove) do_remove ;; esac
