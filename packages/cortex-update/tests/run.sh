#!/bin/sh
# Host-side tests: the library (test.uc), the CLI end to end against a fake
# GitHub API and asset server (fake_server.py) with stand-ins for
# sysupgrade and start-stop-daemon, and the web UI's Markdown renderer
# (md-test.js, with gjs or node when one is installed).
# The release signature is checked by the real cortex-sigverify, built by
# its own test (host cc and an OpenSSL with ML-DSA, or OPENSSL_PREFIX) and
# fed throwaway keys; without those, by a stand-in that accepts the fake
# server's stub line, except with REQUIRE_SIGVERIFY=1 (default on when CI
# is set), where that is a failure.
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
top=$(cd "$pkg/../.." && pwd)
UCODE=${UCODE:-$top/openwrt/staging_dir/hostpkg/bin/ucode}
[ -x "$UCODE" ] || UCODE=$(command -v ucode)
FWTOOL=${FWTOOL:-$top/openwrt/staging_dir/host/bin/fwtool}
REQUIRE_SIGVERIFY=${REQUIRE_SIGVERIFY:-${CI:+1}}
if [ -n "$OPENSSL_PREFIX" ]; then PATH=$OPENSSL_PREFIX/bin:$PATH; export PATH; fi
LIBS="-L $pkg/files/lib/*.uc -L $pkg/../cortex-common/files/lib/*.uc -L $top/openwrt/staging_dir/hostpkg/lib/ucode/*.so"

tmp=$(mktemp -d)
srv=
trap 'kill $srv 2>/dev/null; [ -n "$KEEP" ] || rm -rf "$tmp"' EXIT

UI_CASES=$tmp/ui-cases.json "$UCODE" -S $LIBS "$here/test.uc"
"$UCODE" -S $LIBS "$here/bundle.uc" "$top"
# everything Cortex uses of the firmware is in needs.tsv
python3 "$top/tools/needs.py" >/dev/null && echo "ok   needs.tsv is complete"

# a small "image" with fwtool metadata for the board
mkdir -p "$tmp/assets"
head -c 300000 /dev/urandom > "$tmp/assets/firmware.bin"
echo '{ "metadata_version": "1.1", "compat_version": "1.0", "supported_devices": ["nokia,g-2425g"], "version": {} }' > "$tmp/meta.json"
"$FWTOOL" -I "$tmp/meta.json" "$tmp/assets/firmware.bin"

# the release signature checker and the keys the fake server signs with
sv=$tmp/cortex-sigverify
mkdir -p "$tmp/keys"
SIGN_KEYS=
if SIGVERIFY_OUT=$sv sh "$pkg/../cortex-sigverify/tests/run.sh" > "$tmp/sv.log" 2>&1 && [ -x "$sv" ]; then
	for a in ed25519:ED25519 ml-dsa-65:ML-DSA-65; do
		openssl genpkey -algorithm "${a#*:}" -out "$tmp/${a%%:*}.key" 2>/dev/null
		openssl pkey -in "$tmp/${a%%:*}.key" -pubout -out "$tmp/keys/${a%%:*}.pem"
		SIGN_KEYS="$SIGN_KEYS ${a%%:*}:$tmp/${a%%:*}.key:$(openssl pkey -pubin -in "$tmp/keys/${a%%:*}.pem" -outform DER | sha256sum | cut -c1-16)"
	done
	echo "signature: the real cortex-sigverify"
else
	grep -h '^skip\|^FAIL' "$tmp/sv.log" || true
	if [ "$REQUIRE_SIGVERIFY" = 1 ]; then
		cat "$tmp/sv.log"
		echo "FAIL the real cortex-sigverify is needed (REQUIRE_SIGVERIFY=1), not a stand-in"
		exit 1
	fi
	cat > "$sv" <<'EOF2'
#!/bin/sh
grep -qx stub-good "$2" || { echo "cortex-sigverify: stub signature refused" >&2; exit 1; }
EOF2
	chmod +x "$sv"
	echo "signature: a stand-in checker (no host build of cortex-sigverify)"
fi
export SIGN_KEYS

python3 "$here/fake_server.py" "$tmp/assets" > "$tmp/port" &
srv=$!
while [ ! -s "$tmp/port" ]; do sleep 0.1; done
port=$(cat "$tmp/port")
base=http://127.0.0.1:$port
mode() { curl -fsS "$base/mode/$1" >/dev/null; }
sig() { curl -fsS "$base/sig/$1" >/dev/null; }

# stand-ins: sysupgrade -T passes unless $tmp/T-fail exists; sysupgrade -v
# only records its arguments; start-stop-daemon -S -b -x CMD -- ARGS runs it
cat > "$tmp/sysupgrade" <<EOF
#!/bin/sh
if [ "\$1" = -T ]; then [ -e "$tmp/T-fail" ] && { echo "Image check failed."; exit 1; }; exit 0; fi
echo "\$@" >> "$tmp/sysupgrade.log"
EOF
cat > "$tmp/ssd" <<'EOF'
#!/bin/sh
[ "$1" = -S ] && [ "$2" = -b ] && [ "$3" = -x ] && [ "$5" = -- ] || { echo "bad args: $*"; exit 2; }
cmd=$4; shift 5; exec "$cmd" "$@"
EOF
chmod +x "$tmp/sysupgrade" "$tmp/ssd"
printf 'RELEASE=v2026.12.1\nFLAVOUR=release\n' > "$tmp/rel"
printf 'RELEASE=dev-0123456789\nFLAVOUR=dev\n' > "$tmp/rel-dev"
: > "$tmp/nokey"
echo 'ssh-ed25519 AAAA test' > "$tmp/key"
printf 'MemAvailable:   87976 kB\n' > "$tmp/mem"
printf 'MemAvailable:   300 kB\n' > "$tmp/mem-low"

# how the CLI runs itself in the background (no globs through the shell)
cat > "$tmp/self" <<EOF
#!/bin/sh
exec "$UCODE" -S -L '$pkg/files/lib/*.uc' -L '$pkg/../cortex-common/files/lib/*.uc' -L '$top/openwrt/staging_dir/hostpkg/lib/ucode/*.so' "$pkg/files/cortex-update.uc" "\$@"
EOF
chmod +x "$tmp/self"

S=$tmp/run
cli() {
	# the defaults first: a later --option overrides them
	"$UCODE" -S $LIBS "$pkg/files/cortex-update.uc" --state "$S" --api "$base/repos/o/r/releases/latest" \
		--cortex-api "$base/no-cortex-release" --cortex-base "$base" \
		--allow-http --no-log --sysupgrade "$tmp/sysupgrade" --spawn "$tmp/ssd" --fwtool "$FWTOOL" \
		--meminfo "$tmp/mem" --cacert "$tmp/none" --self "$tmp/self" --spawn-log "$tmp/spawn.log" \
		--sigverify "$sv" --keys "$tmp/keys" "$@"
}
# how often the fake server sent asset $1
served() { curl -fsS "$base/stats" | python3 -c 'import json,sys; print(json.load(sys.stdin)["files"].get(sys.argv[1], 0))' "$1"; }
j() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "$@"; }
check() { if eval "$1"; then echo "ok   $2"; else echo "FAIL $2"; exit 1; fi; }
age() { python3 - "$S/state.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d['last_attempt'] -= 120; json.dump(d, open(p, 'w'))
PY
}
REL="--release-file $tmp/rel --rom-key $tmp/nokey"
DEV="--release-file $tmp/rel-dev --rom-key $tmp/key"

# check: the state file
cli check $REL > "$tmp/o"
check '[ "$(j $S/state.json "d[\"release\"][\"tag\"]")" = v2026.12.2 ]' 'check: state.json has the tag'
check '[ "$(j $S/state.json "d[\"error\"]")" = None ] && [ "$(j $S/state.json "d[\"last_check\"] > 0")" = True ]' 'check: last_check set, no error'
check '[ "$(j $S/state.json "d[\"release\"][\"asset\"][\"size\"]")" -gt 300000 ]' 'check: asset size'
check '[ "$(j $S/state.json "\"<script>\" in d[\"release\"][\"body\"]")" = True ]' 'check: changelog body stored raw (the UI escapes it)'
check '[ "$(j $S/state.json "d[\"etag\"] is not None")" = True ]' 'check: ETag kept'
cli status $REL > "$tmp/o"
check '[ "$(j $tmp/o "d[\"installed\"][\"release\"]")" = v2026.12.1 ]' 'status: installed release'

# the cache: a second check within the minute makes no request; then a 304
n0=$(curl -fsS "$base/stats" | python3 -c 'import json,sys; print(json.load(sys.stdin)["api"])')
cli check --force $REL > "$tmp/o"
n1=$(curl -fsS "$base/stats" | python3 -c 'import json,sys; print(json.load(sys.stdin)["api"])')
check '[ "$n0" = "$n1" ] && [ "$(j $tmp/o "d[\"cached\"]")" = True ]' 'check: cached within a minute, no request'
cli check --max-age 3600 $REL > "$tmp/o"
check '[ "$(j $tmp/o "d.get(\"cached\")")" = True ]' 'check --max-age: served from the cache'
age
lc0=$(j $S/state.json 'd["last_check"]')
sleep 1
cli check $REL > "$tmp/o"
check '[ "$(j $S/state.json "d[\"last_check\"]")" -gt "$lc0" ] && [ "$(j $S/state.json "d[\"release\"][\"tag\"]")" = v2026.12.2 ]' 'check: 304 Not Modified keeps the release'

# rate limit: recorded, and no further request until the reset
age; mode ratelimit
cli check $REL > "$tmp/o" || true
check '[ "$(j $S/state.json "d[\"rate_reset\"]")" = 4102444800 ]' 'check: rate limit recorded'
check '[ "$(j $S/state.json "d[\"release\"][\"tag\"]")" = v2026.12.2 ]' 'check: rate limit keeps the known release'
n0=$(curl -fsS "$base/stats" | python3 -c 'import json,sys; print(json.load(sys.stdin)["api"])')
age; cli check --force $REL > "$tmp/o" || true
n1=$(curl -fsS "$base/stats" | python3 -c 'import json,sys; print(json.load(sys.stdin)["api"])')
check '[ "$n0" = "$n1" ]' 'check: no request while rate-limited'
mode ok
python3 - "$S/state.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d.pop('rate_reset'); d['last_attempt'] -= 120; json.dump(d, open(p, 'w'))
PY

# download: not enough memory
cli download --wait $REL --meminfo "$tmp/mem-low" > "$tmp/o" || true
check '[ "$(j $tmp/o "\"not enough free memory\" in d[\"error\"]")" = True ]' 'download: refused under 2x the image size in RAM'

# download: SHA-256 mismatch
mode badsums
cli download --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "d[\"error\"].startswith(\"SHA-256 mismatch\")")" = True ]' 'download: SHA-256 mismatch refused'
check '[ ! -e $S/firmware.bin ] && [ "$(j $S/progress.json "d[\"phase\"]")" = failed ]' 'download: mismatching image deleted'
cli install --force-flavour --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "d[\"ok\"]")" = False ] && [ ! -e $tmp/sysupgrade.log ]' 'install: refused without a verified image'
mode ok

# download: sysupgrade -T refuses
touch "$tmp/T-fail"
cli download --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "\"sysupgrade -T refused\" in d[\"error\"]")" = True ]' 'download: sysupgrade -T failure refused'
rm -f "$tmp/T-fail"

# download: wrong board
cli download --wait $REL --board other,board > "$tmp/o" || true
check '[ "$(j $tmp/o "\"not for this router\" in d[\"error\"]")" = True ]' 'download: other board refused (fwtool metadata)'

# download in the background, then ready
cli download $REL > "$tmp/o"
check '[ "$(j $tmp/o "d[\"started\"]")" = True ]' 'download: started in the background'
for _ in $(seq 100); do [ "$(j $S/progress.json 'd["phase"]')" = ready ] && break; sleep 0.1; done
check '[ "$(j $S/progress.json "d[\"phase\"]")" = ready ] && [ "$(j $S/progress.json "d[\"percent\"]")" = 100 ]' 'download: verified, 100 %'
check '[ "$(j $S/progress.json "d[\"sha256\"]")" = "$(sha256sum $tmp/assets/firmware.bin | cut -c1-64)" ]' 'download: SHA-256 recorded'

# install: dev flavour refused without --force-flavour
cli install --wait $DEV > "$tmp/o" || true
check '[ "$(j $tmp/o "d[\"error\"]")" = flavour ] && [ ! -e $tmp/sysupgrade.log ]' 'install: dev build refused without --force-flavour'
cli install $DEV > "$tmp/o" || true
check '[ "$(j $tmp/o "d[\"error\"]")" = flavour ]' 'install (background): dev refusal is immediate'

# install: a tampered image is refused at install time
cp "$S/firmware.bin" "$tmp/good.bin"
printf 'a changed image' | dd of="$S/firmware.bin" bs=1 seek=1000 conv=notrunc 2>/dev/null
cli install --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "d[\"error\"].startswith(\"SHA-256 mismatch\")")" = True ] && [ ! -e $tmp/sysupgrade.log ]' 'install: image changed since the download refused'

# a fresh download, then install on a dev box with the confirmation
cli download --wait $REL > "$tmp/o"
cli install --force-flavour --wait $DEV > "$tmp/o"
check '[ "$(j $tmp/o "d[\"installing\"]")" = True ]' 'install: dev build with --force-flavour'
check 'grep -qx -- "-v $S/firmware.bin" $tmp/sysupgrade.log' 'install: sysupgrade -v FILE (settings kept), detached'
check '[ "$(j $S/progress.json "d[\"phase\"]")" = installing ]' 'install: phase installing'
rm -f "$tmp/sysupgrade.log"

# two firmware slots: the note for g2425g-slots
ordered() { cat "$tmp/order" 2>/dev/null | tr '\n' ' '; }
again() { rm -f $tmp/sysupgrade.log "$tmp/order"; cli download --wait $REL > "$tmp/o"; }
rm -f $S/firmware.bin $S/progress.json
again; sha=$(j $S/progress.json 'd["sha256"]')
cli install --wait $REL > "$tmp/o"
check '[ ! -e "$tmp/order" ] && [ -e $tmp/sysupgrade.log ]' 'slots: no note on a router without them'
ready() { sed -i 's/"phase": *"[a-z]*"/"phase": "ready"/' $S/progress.json; rm -f $tmp/sysupgrade.log; }
ready; cli install --wait --order "$tmp/order" $REL > "$tmp/o"
check '[ "$(ordered)" = "release=$(j $S/progress.json "d[\"tag\"]") " ]' 'slots: without the yes the stock firmware is not in the note'
ready; cli install --wait --replace-stock --order "$tmp/order" $REL > "$tmp/o"
check '[ "$(ordered)" = "release=$(j $S/progress.json "d[\"tag\"]") replace_stock=$sha " ]' 'slots: the yes names this image by its SHA-256'
ready; cli install --replace-stock --order "$tmp/order" $REL > "$tmp/o"; n=0
while [ ! -e $tmp/sysupgrade.log ] && [ $n -lt 50 ]; do sleep 0.1; n=$((n + 1)); done
check '[ "$(ordered)" = "release=$(j $S/progress.json "d[\"tag\"]") replace_stock=$sha " ]' 'slots: the background run hands the yes on'
ready; cli auto --replace-stock --order "$tmp/order" $REL --settings '{"auto_install":"1"}' > "$tmp/o" || true
check '[ -e $tmp/sysupgrade.log ] && ! grep -q replace_stock "$tmp/order"' 'slots: an automatic update never has the yes, and an old one is gone'
ready; : > "$tmp/T-fail"; cli install --wait --replace-stock --order "$tmp/order" $REL > "$tmp/o" || true; rm -f "$tmp/T-fail"
check '[ ! -e "$tmp/order" ] && [ ! -e $tmp/sysupgrade.log ]' 'slots: no note stays behind a refused image'
again

# the auto-install gate, through "auto" (cron)
mode newtag; age
AUTO_ON='{"auto_install":"1"}'
cli auto $DEV --settings "$AUTO_ON" > "$tmp/o" || true
check '[ ! -e $tmp/sysupgrade.log ] && [ "$(j $tmp/o "d[\"install\"]")" = False ]' 'auto: dev build never installs'
check '[ "$(j $S/state.json "d[\"release\"][\"tag\"]")" = v2026.12.9 ]' 'auto: the check ran'
age
cli auto --release-file "$tmp/rel-dev" --rom-key "$tmp/nokey" --settings "$AUTO_ON" > "$tmp/o" || true
check '[ ! -e $tmp/sysupgrade.log ]' 'auto: dev-* installed version never installs'
age
cli auto $REL --settings '{"auto_install":"0"}' > "$tmp/o" || true
check '[ ! -e $tmp/sysupgrade.log ] && [ "$(j $tmp/o "d[\"reason\"]")" = "automatic installation is off" ]' 'auto: off by default'
age
cli auto $REL --settings '{"enabled":"0","auto_install":"1"}' > "$tmp/o" || true
check '[ ! -e $tmp/sysupgrade.log ] && [ -n "$(j $tmp/o "d[\"skipped\"]")" ]' 'auto: checks off, nothing runs'
age
cli auto $REL --settings "$AUTO_ON" > "$tmp/o"
check 'grep -qx -- "-v $S/firmware.bin" $tmp/sysupgrade.log' 'auto: release build, older v-tag, auto_install=1 installs'
check '[ "$(j $S/progress.json "d[\"tag\"]")" = v2026.12.9 ]' 'auto: installed the new tag'

# the run dir must be a private directory of ours: a symlink or a
# world-writable directory is refused before anything runs
ln -s "$S" "$tmp/run-link"
cli status $REL --state "$tmp/run-link" > "$tmp/o" || true
check '[ "$(j $tmp/o "\"not a directory\" in d[\"error\"]")" = True ]' 'run dir: symlink refused'
mkdir "$tmp/run-open"; chmod 0777 "$tmp/run-open"
cli status $REL --state "$tmp/run-open" > "$tmp/o" || true
check '[ "$(j $tmp/o "\"writable by others\" in d[\"error\"]")" = True ]' 'run dir: world-writable refused'
cli status $REL --state "$tmp/run-new" > "$tmp/o"
check '[ "$(stat -c %a "$tmp/run-new")" = 700 ]' 'run dir: created 0700'

# download: the URLs in state.json are checked again before curl runs
cp "$S/state.json" "$tmp/state.good"
python3 - "$S/state.json" <<'PY2'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d['release']['asset']['url'] = 'file:///etc/passwd'; json.dump(d, open(p, 'w'))
PY2
rm -f "$S/progress.json"
cli download --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "\"download links\" in d[\"error\"]")" = True ]' 'download: a non-release URL in state.json refused'
cp "$tmp/state.good" "$S/state.json"

# a state.json of an older cortex-update (no layout version) is not used
python3 - "$S/state.json" <<'PY3'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d.pop('v', None); json.dump(d, open(p, 'w'))
PY3
cli download --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "\"out of date\" in d[\"error\"]")" = True ]' 'download: a state.json of an older layout is checked again first'
age
cli check --max-age 3600 $REL > "$tmp/o"
check '[ "$(j $tmp/o "d.get(\"cached\")")" = None ] && [ "$(j $S/state.json "d[\"v\"]")" -ge 2 ]' 'check: an older state.json is not served from the cache'

# the release signature over SHA256SUMS
mode ok
fresh() { rm -f "$S/progress.json" "$S/firmware.bin" "$tmp/sysupgrade.log"; age; cli check $REL > /dev/null; }

sig good; fresh
check '[ "$(j $S/state.json "d[\"release\"][\"sig_url\"] is not None")" = True ]' 'check: the signature asset is recorded'
cli download --wait $REL > "$tmp/o"
check '[ "$(j $tmp/o "d[\"ready\"]")" = True ] && [ "$(j $tmp/o "d[\"signed\"]")" = True ]' 'signed: a valid signature, downloaded, signed true'
check '[ "$(j $S/progress.json "d[\"signed\"]")" = True ]' 'signed: progress.json says signed'
check '[ ! -e "$S/SHA256SUMS.sig" ] && [ ! -e "$S/SHA256SUMS" ] && [ ! -e "$S/install.sh" ]' 'signed: the signature, sums and installer files are removed'

# a bad signature: SHA256SUMS and its signature are fetched, then nothing
# else (neither the installer nor the image)
sig bad; fresh
n_sums=$(served SHA256SUMS) n_sig=$(served SHA256SUMS.sig) n_img=$(served firmware.bin) n_inst=$(served install.sh)
cli download --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "\"release signature is not valid\" in d[\"error\"]")" = True ]' 'signed-bad: a signature that does not verify stops the download'
check '[ ! -e $S/firmware.bin ] && [ "$(j $S/progress.json "d[\"phase\"]")" = failed ]' 'signed-bad: no image kept, phase failed'
check '[ "$(served SHA256SUMS)" -eq $((n_sums + 1)) ] && [ "$(served SHA256SUMS.sig)" -eq $((n_sig + 1)) ]' 'signed-bad: SHA256SUMS and its signature were fetched'
check '[ "$(served firmware.bin)" -eq "$n_img" ] && [ "$(served install.sh)" -eq "$n_inst" ]' 'signed-bad: the image was never fetched'
cli install --wait $REL > "$tmp/o" || true
check '[ ! -e $tmp/sysupgrade.log ]' 'signed-bad: nothing installs'

# an older signed release published again under a newer tag: its
# signature is valid, but its installer names the older tag
sig good; mode replay; fresh
check '[ "$(j $S/state.json "d[\"release\"][\"tag\"]")" = v2026.12.9 ]' 'replay: the release says v2026.12.9'
n_img=$(served firmware.bin)
cli download --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "\"are release v2026.12.2, not v2026.12.9\" in d[\"error\"]")" = True ]' 'replay: signed files of another release are refused'
check '[ "$(served firmware.bin)" -eq "$n_img" ] && [ ! -e $S/firmware.bin ] && [ ! -e $S/install.sh ]' 'replay: the image was never fetched'
fresh
cli auto $REL --settings "$AUTO_ON" > "$tmp/o" || true
check '[ ! -e $tmp/sysupgrade.log ] && [ "$(j $tmp/o "\"not v2026.12.9\" in d[\"error\"]")" = True ]' 'replay: an automatic update does not install it'
mode noinstaller; fresh
cli download --wait $REL > "$tmp/o" || true
check '[ "$(j $tmp/o "\"does not list install.sh\" in d[\"error\"]")" = True ] && [ ! -e $S/firmware.bin ]' 'signed SHA256SUMS without the installer: refused'
mode ok

sig none; fresh
check '[ "$(j $S/state.json "d[\"release\"][\"sig_url\"]")" = None ]' 'unsigned: no signature asset recorded'
cli download --wait $REL --settings '{"require_signature":"1"}' > "$tmp/o" || true
check '[ "$(j $tmp/o "\"signed releases only\" in d[\"error\"]")" = True ] && [ ! -e $S/firmware.bin ]' 'require_signature=1: an unsigned release is not downloaded'
cli auto $REL --settings "$AUTO_ON" > "$tmp/o" || true
check '[ ! -e $tmp/sysupgrade.log ] && [ "$(j $tmp/o "\"not signed\" in d[\"error\"]")" = True ]' 'unsigned-auto: an automatic install refuses an unsigned release'
check '[ ! -e $S/firmware.bin ]' 'unsigned-auto: nothing was downloaded'
rm -f "$S/progress.json"
cli download --wait $REL > "$tmp/o"
check '[ "$(j $tmp/o "d[\"ready\"]")" = True ] && [ "$(j $tmp/o "d[\"signed\"]")" = False ]' 'unsigned-manual: downloaded by hand, signed false'
check '[ "$(j $S/progress.json "d[\"signed\"]")" = False ]' 'unsigned-manual: progress.json says not signed'
cli install --wait $REL --settings '{"require_signature":"1"}' > "$tmp/o" || true
check '[ "$(j $tmp/o "\"signed releases only\" in d[\"error\"]")" = True ] && [ ! -e $tmp/sysupgrade.log ]' 'require_signature=1: a downloaded unsigned image is not installed'
age
cli auto $REL --settings "$AUTO_ON" > "$tmp/o" || true
check '[ ! -e $tmp/sysupgrade.log ] && [ "$(j $tmp/o "\"not signed\" in d[\"error\"]")" = True ]' 'unsigned-auto: an unsigned image downloaded by hand is not installed automatically'
cli install --wait $REL > "$tmp/o"
check '[ "$(j $tmp/o "d[\"installing\"]")" = True ] && grep -qx -- "-v $S/firmware.bin" $tmp/sysupgrade.log' 'unsigned-manual: installed by hand'

sig good; fresh
cli auto $REL --settings "$AUTO_ON" > "$tmp/o"
check 'grep -qx -- "-v $S/firmware.bin" $tmp/sysupgrade.log' 'signed-auto: a signed release installs automatically'

# the Markdown renderer of the web UI (escaping)
js=$(command -v gjs || command -v node || true)
if [ -n "$js" ]; then
	"$js" "$here/md-test.js" "$top/packages/luci-app-cortex/htdocs/luci-static/resources/cortex/update.js" "$tmp/ui-cases.json"
else
	echo "skip md-test.js (no gjs or node)"
fi

echo "cortex-update: all tests passed"
