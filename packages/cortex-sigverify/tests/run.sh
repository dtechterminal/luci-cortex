#!/bin/sh
# Host tests for cortex-sigverify: builds it with the host compiler against
# the host OpenSSL (3.5 or later, for ML-DSA), makes throwaway Ed25519 and
# ML-DSA-65 keys, signs with openssl pkeyutl -sign -rawin (what the
# firmware's release signer runs) and checks the release signature format
# v1 rules. Skips (exit 0) without a compiler or an OpenSSL with ML-DSA.
#
# SIGVERIFY_OUT=PATH keeps the built binary there (cortex-update's tests
# use it).
set -ef
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
CC=${CC:-cc}

command -v "$CC" >/dev/null 2>&1 || { echo "skip cortex-sigverify: no C compiler"; exit 0; }
command -v openssl >/dev/null 2>&1 || { echo "skip cortex-sigverify: no openssl"; exit 0; }
openssl list -signature-algorithms 2>/dev/null | grep -q 'ML-DSA-65' ||
	{ echo "skip cortex-sigverify: the host OpenSSL has no ML-DSA-65"; exit 0; }

tmp=$(mktemp -d)
trap '[ -n "$KEEP" ] || rm -rf "$tmp"' EXIT

bin=$tmp/cortex-sigverify
if ! "$CC" -O2 -Wall -Wextra -Werror -std=c99 -o "$bin" "$pkg/src/cortex-sigverify.c" -lcrypto 2>"$tmp/cc.err"; then
	if grep -q 'openssl/' "$tmp/cc.err"; then echo "skip cortex-sigverify: no OpenSSL headers"; exit 0; fi
	cat "$tmp/cc.err"; echo "FAIL cortex-sigverify does not build"; exit 1
fi

pass=0
check() { if eval "$1"; then pass=$((pass + 1)); echo "ok   $2"; else echo "FAIL $2"; exit 1; fi; }

# keys: trusted (in keys/) and a second, untrusted pair of each
mkdir "$tmp/keys" "$tmp/other"
gen() {	# gen ALG NAME DIR
	openssl genpkey -algorithm "$1" -out "$tmp/$2.key" 2>/dev/null
	openssl pkey -in "$tmp/$2.key" -pubout -out "$3/$2.pem"
}
gen ED25519 ed "$tmp/keys"
gen ML-DSA-65 ml "$tmp/keys"
gen ED25519 ed2 "$tmp/other"
gen ML-DSA-65 ml2 "$tmp/other"
kid() { openssl pkey -pubin -in "$1" -outform DER | sha256sum | cut -c1-16; }
sig() { openssl pkeyutl -sign -rawin -inkey "$tmp/$1.key" -in "$2" | base64 -w0; }

printf '%s  install.sh\n%s  firmware.bin\n' "$(printf 1%.0s $(seq 64))" "$(printf a%.0s $(seq 64))" > "$tmp/SUMS"
ED="ed25519 $(kid "$tmp/keys/ed.pem") $(sig ed "$tmp/SUMS")"
ML="ml-dsa-65 $(kid "$tmp/keys/ml.pem") $(sig ml "$tmp/SUMS")"
ED2="ed25519 $(kid "$tmp/other/ed2.pem") $(sig ed2 "$tmp/SUMS")"
ML2="ml-dsa-65 $(kid "$tmp/other/ml2.pem") $(sig ml2 "$tmp/SUMS")"
H='g2425g-signature v1'

v() { "$bin" "$tmp/keys" "$tmp/s" "${1:-$tmp/SUMS}" 2>"$tmp/err"; }
mk() { printf '%s\n' "$@" > "$tmp/s"; }
why() { grep -q "$1" "$tmp/err"; }

mk "$H" "$ED" "$ML"
check 'v' 'valid: ed25519 and ml-dsa-65 both verify'
check '[ ! -s "$tmp/err" ]' 'valid: nothing on stderr'

mk "$H" "$ML" "" "$ED" ""
check 'v' 'valid: any order, empty lines skipped'

cp "$tmp/SUMS" "$tmp/SUMS.bad"; printf 'x' >> "$tmp/SUMS.bad"
mk "$H" "$ED" "$ML"
check '! v "$tmp/SUMS.bad" && why "does not verify"' 'tampered file refused'

# flip one base64 character in the middle of each signature
flip() { printf '%s' "$1" | awk '{ s = $3; i = int(length(s) / 2); c = substr(s, i, 1); r = (c == "A") ? "B" : "A"; print $1, $2, substr(s, 1, i - 1) r substr(s, i + 1) }'; }
mk "$H" "$(flip "$ED")" "$ML"
check '! v && why "ed25519 signature of key"' 'tampered ed25519 signature refused'
mk "$H" "$ED" "$(flip "$ML")"
check '! v && why "ml-dsa-65 signature of key"' 'tampered ml-dsa-65 signature refused'

mk "$H" "$ED"
check '! v && why "no ml-dsa-65"' 'missing ml-dsa-65 line refused'
mk "$H" "$ML"
check '! v && why "no ed25519"' 'missing ed25519 line refused'

mk "$H" "$ED2" "$ML2"
check '! v && why "no ed25519"' 'only untrusted key ids: refused'
mk "$H" "$ED2" "$ED" "$ML2" "$ML"
check 'v' 'untrusted key ids next to trusted ones are ignored (rotation)'

mk "$H" "$ED" "$(flip "$ED")" "$ML"
check '! v && why "does not verify"' 'a trusted key id with a bad signature next to a good one: refused'

mk "$H" "slh-dsa-sha2-128s 0123456789abcdef c29tZXRoaW5n" "$ED" "future-alg whatever goes here" "$ML"
check 'v' 'unknown future algorithm lines ignored'

mk 'g2425g-signature v2' "$ED" "$ML"
check '! v && why "first line"' 'bad header refused'
mk "$H " "$ED" "$ML"
check '! v && why "first line"' 'header with a trailing space refused'
mk "$ED" "$ML"
check '! v && why "first line"' 'no header refused'

{ printf '%s\n%s\n%s\n' "$H" "$ED" "$ML"; head -c 70000 /dev/zero | tr '\0' '\n'; } > "$tmp/s"
check '! v && why "too large"' 'oversize signature file refused'

printf '%s\r\n%s\r\n%s\r\n' "$H" "$ED" "$ML" > "$tmp/s"
check '! v && why "LF line ends"' 'CRLF line ends refused'
printf '%s\n%s\r\n%s\n' "$H" "$ED" "$ML" > "$tmp/s"
check '! v && why "LF line ends"' 'one CRLF line refused'

mk "$H" "ed25519 $(kid "$tmp/keys/ed.pem")" "$ML"
check '! v && why "malformed"' 'ed25519 line without a signature refused'
mk "$H" "ed25519 $(kid "$tmp/keys/ed.pem" | tr 'a-f' 'A-F') $(sig ed "$tmp/SUMS")" "$ML"
check '! v && why "lower-case hex"' 'upper-case key id refused'
mk "$H" "ed25519  $(kid "$tmp/keys/ed.pem") $(sig ed "$tmp/SUMS")" "$ML"
check '! v' 'two spaces after the algorithm refused'
mk "$H" "$ED==" "$ML"
check '! v && why "base64 characters"' 'ed25519 signature of the wrong length refused'
mk "$H" "$(printf '%s' "$ED" | sed 's/.\(==\)$/!\1/')" "$ML"
check '! v && why "not base64"' 'a non-base64 character refused'
mk "$H" "ed25519 $(kid "$tmp/keys/ml.pem") $(sig ed "$tmp/SUMS")" "$ML"
check '! v && why "is a ml-dsa-65 key"' 'a line naming a key of the other algorithm refused'

mk "$H" "$ED" "$ML"
check '! "$bin" "$tmp/no-keys" "$tmp/s" "$tmp/SUMS" 2>/dev/null' 'missing key directory refused'
mkdir "$tmp/empty"
check '! "$bin" "$tmp/empty" "$tmp/s" "$tmp/SUMS" 2>"$tmp/err" && why "no ed25519"' 'no trusted keys: refused'
check '! "$bin" "$tmp/keys" "$tmp/s" 2>"$tmp/err" && why "usage"' 'wrong argument count refused'
check '! "$bin" "$tmp/keys" "$tmp/s" "$tmp" 2>"$tmp/err" && why "not a regular file"' 'a directory as the file refused'
echo 'junk' > "$tmp/keys/junk.pem"
check 'v' 'a key file that does not load is skipped'

# the owner's shipped keys load and their file names carry their key ids
kd=$pkg/../cortex-update/files/keys
if [ -d "$kd" ]; then
	set +f
	for f in "$kd"/*.pem; do
		id=$(kid "$f")
		check 'case $(basename "$f") in *"$id".pem) true ;; *) false ;; esac' "shipped key $(basename "$f") is named by its key id"
	done
	set -f
	mk "$H" "$ED" "$ML"
	check '! "$bin" "$kd" "$tmp/s" "$tmp/SUMS" 2>"$tmp/err" && why "no ed25519"' 'the shipped keys do not trust the test keys'
fi

[ -z "$SIGVERIFY_OUT" ] || cp "$bin" "$SIGVERIFY_OUT"
echo "cortex-sigverify: $pass passed"
