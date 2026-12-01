#!/bin/sh
# Host-side tests: helpers, and a short run (library and the CLI "run"
# command) against a local fake speedtest.net server.
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
LIBS="-L $pkg/files/lib/*.uc -L $top/openwrt/staging_dir/hostpkg/lib/ucode/*.so"

tmp=$(mktemp -d)
python3 "$here/fake_server.py" > "$tmp/port" &
srv=$!
trap 'kill $srv 2>/dev/null; rm -rf "$tmp"' EXIT
while [ ! -s "$tmp/port" ]; do sleep 0.1; done
port=$(cat "$tmp/port")

FAKE_PORT=$port "$UCODE" -S $LIBS "$here/test.uc"

# the CLI worker end to end: status file and one history line
"$UCODE" -S $LIBS "$pkg/files/cortex-speedtest.uc" run --job t1 --host "127.0.0.1:$port" \
	--streams 2 --duration 2 --state "$tmp/run" --history "$tmp/h.jsonl"
python3 - "$tmp" <<'PY'
import json, sys
t = sys.argv[1]
s = json.load(open(t + '/run/status.json'))
h = [json.loads(l) for l in open(t + '/h.jsonl')]
assert s['state'] == 'done' and s['progress'] == 1, s
assert s['down'] > 0 and s['up'] > 0 and s['latency'] is not None, s
assert len(s['live']['down']) >= 4 and len(s['live']['up']) >= 4, s['live']
assert len(h) == 1 and h[0]['id'] == 't1' and h[0]['down'] == s['down'], h
print('cli run: down %s up %s Mbit/s, latency %s ms, jitter %s ms' % (s['down'], s['up'], s['latency'], s['jitter']))
PY
