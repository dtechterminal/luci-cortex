#!/bin/sh
# Host-side tests: helpers, and a short run (library and the CLI "run"
# command) against a local fake speedtest.net server.
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
. "$pkg/../cortex-store/tests/build.sh"
tmp=$(mktemp -d)
store_build "$tmp/so" || { [ -z "$CI" ] || exit 1; echo "skip cortex-speedtest: $STORE_WHY"; rm -rf "$tmp"; exit 0; }
LIBS="-L $pkg/files/lib/*.uc -L $pkg/../cortex-common/files/lib/*.uc -L $top/openwrt/staging_dir/hostpkg/lib/ucode/*.so -L $H/lib/ucode/*.so -L $tmp/so/*.so"

# results DIR OLDFILE: the history of the store in DIR, a line each
results() { CORTEX_STORE_ROOT=$1 "$UCODE" -S $LIBS -e 'import * as history from "cortex.speedhistory"; for (let r in history.read(0, ARGV[0])) print(sprintf("%J\n", r));' -- "$2"; }
python3 "$here/fake_server.py" > "$tmp/port" &
srv=$!
trap 'kill $srv 2>/dev/null; rm -rf "$tmp"' EXIT
while [ ! -s "$tmp/port" ]; do sleep 0.1; done
port=$(cat "$tmp/port")

mkdir "$tmp/s0" "$tmp/s1" "$tmp/s2"
# a full flash: the results of before are shown from their old file, which stays
printf '{"id":"o%s","time":%s,"down":5.5}\n' 1 1 2 2 > "$tmp/old"
(CORTEX_STORE_KEEP=1000000000000000; export CORTEX_STORE_KEEP; results "$tmp/s2" "$tmp/old") > "$tmp/full"
[ "$(grep -c '"down": 5.5' "$tmp/full")" = 2 ] && [ -s "$tmp/old" ] || { echo "FAIL a full flash hides the results of before"; cat "$tmp/full"; exit 1; }
results "$tmp/s2" "$tmp/old" | cmp - "$tmp/full" || { echo "FAIL other results once there is room"; exit 1; }
CORTEX_STORE_ROOT=$tmp/s0 FAKE_PORT=$port "$UCODE" -S $LIBS "$here/test.uc"

# the CLI worker end to end: status file and the history. --kdev
# points the kernel engine at a missing device (no modprobe on the host),
# so "auto" must fall back to the userspace engine and say so.
export CORTEX_STORE_ROOT="$tmp/s1"
"$UCODE" -S $LIBS "$pkg/files/cortex-speedtest.uc" run --job t1 --host "127.0.0.1:$port" \
	--streams 2 --duration 2 --state "$tmp/run" --history "$tmp/none" --kdev "$tmp/no-device"
# --engine kernel without the module: a failed test, not a silent fallback
! "$UCODE" -S $LIBS "$pkg/files/cortex-speedtest.uc" run --job t2 --host "127.0.0.1:$port" \
	--streams 1 --duration 1 --state "$tmp/run2" --history "$tmp/none" --kdev "$tmp/no-device" --engine kernel
results "$tmp/s1" "$tmp/none" > "$tmp/h.jsonl.out"
python3 - "$tmp" <<'PY'
import json, sys
t = sys.argv[1]
s = json.load(open(t + '/run/status.json'))
s2 = json.load(open(t + '/run2/status.json'))
h = [json.loads(l) for l in open(t + '/h.jsonl.out')]
assert s['state'] == 'done' and s['progress'] == 1, s
assert s['down'] > 0 and s['up'] > 0 and s['latency'] is not None, s
assert len(s['live']['down']) >= 4 and len(s['live']['up']) >= 4, s['live']
assert s['engine'] == 'userspace' and s['engines'] == {'down': 'userspace', 'up': 'userspace'}, s
assert s2['state'] == 'failed' and 'kernel engine' in s2['error'], s2
assert len(h) == 2 and h[0]['id'] == 't1' and h[0]['down'] == s['down'] and h[0]['engine'] == 'userspace', h
assert h[0]['engines'] == {'down': 'userspace', 'up': 'userspace'}, h
assert h[1]['id'] == 't2' and h[1]['error'], h
print('cli run: down %s up %s Mbit/s, latency %s ms, jitter %s ms, engine %s' % (s['down'], s['up'], s['latency'], s['jitter'], s['engine']))
print('cli run, kernel engine forced without the module: %s' % s2['error'])
PY

# several servers (fake_server.py SERVERS), at the same time. The caps are
# bytes/s: 1000000 is 8 Mbit/s, and not lower: this
# PC's own send buffers would hold seconds of a slower server's upload. --cpu 999: a busy build host adds streams too.
# scene NAME SERVERS LINE [options of run]
scene() {
	name=$1; d=$tmp/$1
	mkdir "$d"
	# the last runs of a router from before: one server, no "servers"
	echo '{"id":"old","time":1,"down":94.1,"up":93.2,"latency":4,"server":{"id":"9","name":"N","sponsor":"S"},"streams":4,"bytes":{"down":1,"up":1}}' > "$d/h"
	SERVERS=$2 LINE=$3 python3 "$here/fake_server.py" > "$d/port" &
	pid=$!
	shift 3
	while [ ! -s "$d/port" ]; do sleep 0.1; done
	hosts=$(sed 's/ /,127.0.0.1:/g; s/^/127.0.0.1:/' "$d/port")
	CORTEX_STORE_ROOT=$d "$UCODE" -S $LIBS "$pkg/files/cortex-speedtest.uc" run --job "$name" --host "$hosts" --duration 5 \
		--state "$d/run" --history "$d/h" --kdev "$tmp/no-device" --cpu 999 "$@" || echo "$?" > "$d/rc"
	results "$d" "$d/h" > "$d/results"
	kill $pid 2>/dev/null || :
}
jobs=
free='{"lat":4},{"lat":5},{"lat":6}'
scene slow "[{\"cap\":1000000},$free,{\"lat\":30}]" 4000000 & jobs="$jobs $!"
scene noconnect "[{\"conns\":1},$free]" 4000000 & jobs="$jobs $!"
scene dies "[{\"die\":2.5},$free]" 4000000 & jobs="$jobs $!"
scene stalls "[{\"stall\":1},$free]" 4000000 & jobs="$jobs $!"
scene single '[{}]' 4000000 & jobs="$jobs $!"
scene alldead '[{"conns":0},{"conns":0}]' 0 & jobs="$jobs $!"
# a cancel in the middle of the download
scene cancel "[$free]" 4000000 & jobs="$jobs $!"
( while ! grep -q '"phase": "download"' "$tmp/cancel/run/status.json" 2>/dev/null; do sleep 0.2; done; sleep 1; : > "$tmp/cancel/run/cancel" ) & jobs="$jobs $!"
# by number: "jobs -p" in $( ) is empty in dash
for j in $jobs; do wait "$j" || :; done
python3 - "$tmp" <<'PY'
import json, os, sys
t = sys.argv[1]
S = {}
for n in ('slow', 'noconnect', 'dies', 'stalls', 'single', 'alldead', 'cancel'):
    s = S[n] = json.load(open(f'{t}/{n}/run/status.json'))
    s['h'] = [json.loads(l) for l in open(f'{t}/{n}/results')]
    s['rc'] = int(open(f'{t}/{n}/rc').read()) if os.path.exists(f'{t}/{n}/rc') else 0
    print('%-9s %s: down %s up %s, %s streams; %s' % (n, s['state'], s['down'], s['up'], s.get('streams'),
        ', '.join('%s/%s%s' % (x.get('down'), x.get('up'), ' stalled' if x.get('stalled') else '') for x in s['servers'])))
    assert s['h'][0]['id'] == 'old' and s['h'][0]['server']['name'] == 'N', s['h']
for n in ('slow', 'noconnect', 'dies', 'stalls', 'single'):
    s = S[n]
    assert s['state'] == 'done' and s['rc'] == 0, s
    assert len(s['h']) == 2 and s['h'][1]['servers'] == s['servers'] and s['h'][1]['server'] == s['server'], s['h']
    assert s['server']['name'] == s['servers'][0]['name'], s
    for k in ('down', 'up'):
        assert abs(sum(x[k] for x in s['servers']) - s[k]) < 0.1 * s[k] + 0.5, (n, k, s)
    # the line is 32 Mbit/s
    assert 22 < s['down'] < 36, (n, s['down'])
    assert s['up'] > 16, (n, s['up'])
    assert s['streams'] <= 12
s = S['slow']
assert len(s['servers']) == 4 and s['servers'][0]['down'] < 9 and not s['servers'][0].get('stalled'), s['servers']
assert s['latency'] < 4, 'latency is the nearest server\'s'
s = S['noconnect']['servers']
assert len(s) == 4 and s[0]['down'] == 0 and s[0]['stalled'] and all(x['down'] > 0 for x in s[1:]), s
s = S['dies']['servers']
assert s[0]['down'] > 0 and s[0]['up'] == 0 and s[0]['stalled'], s
assert S['stalls']['servers'][0]['stalled'] and not any(x.get('stalled') for x in S['stalls']['servers'][1:]), S['stalls']['servers']
assert len(S['single']['servers']) == 1
s = S['alldead']
assert s['state'] == 'failed' and s['rc'] == 1 and 'no speedtest.net server answered' in s['error'], s
s = S['cancel']
assert s['state'] == 'cancelled' and s['up'] is None and len(s['h']) == 1 and not os.path.exists(f'{t}/cancel/run/cancel'), s
PY
