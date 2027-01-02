#!/bin/sh
# upgrade.sh HOOK: a backup of sysupgrade packs what is there after the stores
# were written, also when that took an old file away and began a new one
set -e
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/etc"
echo old > "$tmp/etc/old.log"

# as in sysupgrade: the list, then what /lib/upgrade adds, each run in turn
list() { (cd "$tmp" && find etc -type f) > "$1"; }
sysupgrade_init_conffiles=list
. "$1"
cortex_store_save() { rm "$tmp/etc/old.log"; echo new > "$tmp/etc/new.db"; }
for f in $sysupgrade_init_conffiles; do $f "$tmp/list"; done

tar cf "$tmp/all.tar" -C "$tmp" -T "$tmp/list" 2>/dev/null || { echo "FAIL the backup has a file in its list that is gone"; exit 1; }
[ "$(tar tf "$tmp/all.tar")" = etc/new.db ] || { echo "FAIL the backup lacks a file that was just written"; exit 1; }
echo "ok   a backup has the files as they are after the stores were written"
