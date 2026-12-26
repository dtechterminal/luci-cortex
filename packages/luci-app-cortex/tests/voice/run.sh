#!/bin/sh
# Host test of cortex/voice.js: the Phone settings forms take the router's
# rules from cortex.voice status, and fall back to voice.js FALLBACK on a
# router that does not send them yet. webphone.js: who is calling, on the Web
# Phone page (needs node; skipped without it).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
res=$pkg/htdocs/luci-static/resources/cortex
if ! command -v node >/dev/null 2>&1; then echo "skip cortex/voice.js (no node)"; exit 0; fi
node "$here/test.js" "$res/data.js" "$res/voice.js"
node "$here/webphone.js" "$res/sipua.js" "$pkg/htdocs/luci-static/resources/view/cortex/webphone.js"
