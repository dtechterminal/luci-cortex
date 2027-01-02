#!/bin/sh
# Host test of cortex/dom.js, e.js and modal.js: every string a page shows is
# text (needs node; skipped without it).
set -e
here=$(cd "$(dirname "$0")" && pwd)
res=$(dirname "$(dirname "$here")")/htdocs/luci-static/resources
if ! command -v node >/dev/null 2>&1; then echo "skip cortex/dom.js (no node)"; exit 0; fi
node "$here/test.js" "$res"
