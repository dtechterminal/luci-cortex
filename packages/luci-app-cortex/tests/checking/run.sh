#!/bin/sh
# Host test of cortex/slot.js: what the page says in every state of the router's
# firmware slot, and that it follows the router's check of an update by itself
# (needs node; skipped without it).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
if ! command -v node >/dev/null 2>&1; then echo "skip cortex/slot.js (no node)"; exit 0; fi
node "$here/test.js" "$pkg/htdocs/luci-static/resources"
