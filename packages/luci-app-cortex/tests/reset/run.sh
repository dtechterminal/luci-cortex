#!/bin/sh
# Host test of cortex/reset.js: what the factory reset asks, and what it says
# afterwards (needs node; skipped without it).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
if ! command -v node >/dev/null 2>&1; then echo "skip cortex/reset.js (no node)"; exit 0; fi
node "$here/test.js" "$pkg/htdocs/luci-static/resources/cortex/reset.js"
