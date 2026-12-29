#!/bin/sh
# Host test of cortex/net.js: how a page's calls go out and what is kept of
# the answers (needs node; skipped without it).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
if ! command -v node >/dev/null 2>&1; then echo "skip cortex/net.js (no node)"; exit 0; fi
node "$here/test.js" "$pkg/htdocs/luci-static/resources/cortex/net.js" "$pkg/htdocs/luci-static/resources"
