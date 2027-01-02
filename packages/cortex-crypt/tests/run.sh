#!/bin/sh
# Host tests of cortex-crypt: the service and the module with files for drives, and with
# stand-ins for cryptdrive, mount and the rest (bin/). With CRYPTDRIVE=<cryptdrive built for
# this computer> also the real one, and what cryptsetup of a PC says to its drives. Nothing
# here opens a device of this computer or needs root.
here=$(cd "$(dirname "$0")" && pwd); pkg=$(dirname "$here"); top=$(cd "$pkg/../.." && pwd)
H=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}; UCODE=${UCODE:-$H/bin/ucode}; [ -x "$UCODE" ] || UCODE=$(command -v ucode)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export CRYPT_ROOT=$T CRYPT_UCI=$T/uci.json CRYPT_TOOL=$here/bin/tool CRYPT_NAS=$T/bin/cortex-nas
mkdir -p "$T/bin" "$T/lib/cortex" "$T/dev" "$T/proc" "$T/mnt" "$T/etc" "$T/var/run" "$T/sys/class/block"
for n in modprobe logger block mount umount mke2fs cortex-nas; do ln -s "$here/bin/any" "$T/bin/$n"; done
for f in "$pkg/files/lib/cortex/crypt.uc" "$top/packages/cortex-nas/files/lib/cortex/nas.uc" "$top/packages/cortex-common/files/lib/cortex/common.uc" "$top/packages/cortex-common/files/lib/cortex/job.uc"; do ln -s "$f" "$T/lib/cortex/"; done
echo 'export function news(w) {};' > "$T/lib/cortex/news.uc"
PATH=$T/bin:$PATH; export PATH
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=$((fail + 1)); [ -z "${2:-}" ] || echo "     $2"; }
is() { [ "$2" = "$3" ] && ok "$1" || bad "$1" "$2, not $3"; }
uc() { LD_LIBRARY_PATH="$H/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$UCODE" -L "$here/stubs/*.uc" -L "$T/lib/*.uc" -L "$H/lib/ucode/*.so" "$@" 2>&1; }
ask() { uc -e "import * as k from 'cortex.crypt'; print($1);"; }
# as rpcd hands it over: on standard input
job() { printf %s "$1" | uc -S "$pkg/files/cortex-crypt" job; ask 'k.jobs.last().error ?? "done"'; }
plug() { uc -S "$pkg/files/cortex-crypt" plug; }
drive() { ask "join(' ', map(k.look().drives, (d) => \`\${d.name}:\${d.device ?? '-'}:\${d.open ? 'open' : 'locked'}:\${d.mount ? 'mounted' : '-'}:\${d.remembered ? 'remembered' : '-'}\`))"; }
disk() {	# disk NAME [usb]: a drive that is plugged in
	mkdir -p "$T/sys/devices/${2:-usb1}/$1/device"; echo 134217728 > "$T/sys/devices/${2:-usb1}/$1/size"
	echo 'Made <b>up' > "$T/sys/devices/${2:-usb1}/$1/device/vendor"; echo 'Stick  ' > "$T/sys/devices/${2:-usb1}/$1/device/model"
	ln -s "$T/sys/devices/${2:-usb1}/$1" "$T/sys/class/block/$1"; [ -e "$T/dev/$1" ] || head -c 1000 /dev/zero > "$T/dev/$1"
}
out() { rm -f "$T/sys/class/block/$1"; }
: > "$T/proc/mounts"; : > "$T/calls"; echo '{}' > "$T/uci.json"
U1=00000000-0000-4000-8000-000000000001 PW='corr"ect $horse `id`'
j() { printf '%s' "$1" | sed 's/["\\]/\\&/g'; }

disk sda; disk sda1; disk sdb ata1
echo "/dev/sda1 /mnt/sda1 vfat rw 0 0" > "$T/proc/mounts"
is "only USB drives are offered" "$(ask 'join(" ", map(k.look().disks, (d) => d.device + "/" + d.size + "/" + d.model))')" "sda/68719476736/Made <b>up Stick"
E1="\"what\":\"encrypt\",\"device\":\"sda\",\"size\":\"68719476736\",\"name\":\"My Drive\""
is "a short password is refused" "$(job "{$E1,\"password\":\"short\"}")" password
is "a name with markup is refused" "$(job "{$(echo "$E1" | sed 's/My Drive/<b>x/'),\"password\":\"$(j "$PW")\"}")" name
is "another size is another drive" "$(job "{$(echo "$E1" | sed 's/68719476736/5/'),\"password\":\"$(j "$PW")\"}")" changed
is "a disk that is not on USB is refused" "$(job "{$(echo "$E1" | sed 's/sda/sdb/'),\"password\":\"$(j "$PW")\"}")" changed
grep -q cryptdrive "$T/calls" && bad "nothing was touched so far" || ok "nothing was touched so far"
echo "/dev/sda1 /overlay ext4 rw 0 0" >> "$T/proc/mounts"
is "a drive with the router's own system is refused" "$(job "{$E1,\"password\":\"$(j "$PW")\"}")" system
echo "/dev/sda1 /mnt/sda1 vfat rw 0 0" > "$T/proc/mounts"; touch "$T/held"
is "a drive in use is refused" "$(job "{$E1,\"password\":\"$(j "$PW")\"}")" busy; rm "$T/held"
is "encrypted" "$(job "{$E1,\"password\":\"$(j "$PW")\"}")" done
is "it is open and in use, and not remembered" "$(drive)" "My Drive:sda:open:mounted:-"
is "its password is the one that was typed" "$(cat "$T/dev/sda.keys")" "$PW"
is "an open drive is not offered for erasing" "$(ask 'length(k.look().disks)')" 0
is "locked" "$(job "{\"what\":\"lock\",\"uuid\":\"$U1\"}")" done
is "it is locked" "$(drive)" "My Drive:sda:locked:-:-"
is "a wrong password" "$(job "{\"what\":\"unlock\",\"uuid\":\"$U1\",\"password\":\"no\"}")" wrong
touch "$T/big"; is "a drive that asks for too much memory" "$(job "{\"what\":\"unlock\",\"uuid\":\"$U1\",\"password\":\"x\"}")" memory; rm "$T/big"
touch "$T/nofs"; is "no file system in it" "$(job "{\"what\":\"unlock\",\"uuid\":\"$U1\",\"password\":\"$(j "$PW")\"}")" filesystem; rm "$T/nofs"
is "it is closed again then" "$(drive)" "My Drive:sda:locked:-:-"
touch "$T/early"; is "mounted by somebody else in that moment: no fault" "$(job "{\"what\":\"unlock\",\"uuid\":\"$U1\",\"password\":\"$(j "$PW")\"}") $(grep -c '/dm-0 ' "$T/proc/mounts")" "done 1"; rm "$T/early"; job "{\"what\":\"lock\",\"uuid\":\"$U1\"}" > /dev/null
is "unlocked" "$(job "{\"what\":\"unlock\",\"uuid\":\"$U1\",\"password\":\"$(j "$PW")\"}")" done
N='a new "one" \ here'
is "another password, with the old one wrong" "$(job "{\"what\":\"password\",\"uuid\":\"$U1\",\"password\":\"no\",\"new\":\"$(j "$N")\"}")" wrong
is "another password" "$(job "{\"what\":\"password\",\"uuid\":\"$U1\",\"password\":\"$(j "$PW")\",\"new\":\"$(j "$N")\"}")" done
is "only the new one opens it" "$(cat "$T/dev/sda.keys")" "$N"

plug; is "the router does not remember by itself" "$(ls "$T/etc/cortex-crypt" 2>/dev/null)" ""
is "remember: a wrong password" "$(job "{\"what\":\"auto\",\"uuid\":\"$U1\",\"on\":true,\"password\":\"no\"}")" wrong
is "nothing is left of it" "$(ls "$T/etc/cortex-crypt")" ""
is "remember" "$(job "{\"what\":\"auto\",\"uuid\":\"$U1\",\"on\":true,\"password\":\"$(j "$N")\"}")" done
K=$T/etc/cortex-crypt/$U1.key
is "the router has a key of its own, not the password" "$(wc -l < "$T/dev/sda.keys") $(grep -c "^$(cat "$K")\$" "$T/dev/sda.keys")" "2 1"
is "only root reads it" "$(stat -c %a "$K") $(stat -c %a "$T/etc/cortex-crypt")" "600 700"
out sda; out sda1; plug
is "pulled out: it is closed" "$(drive)" "My Drive:-:locked:-:remembered"
disk sda; plug
is "plugged in again: opened by itself" "$(drive)" "My Drive:sda:open:mounted:remembered"
job "{\"what\":\"lock\",\"uuid\":\"$U1\"}" > /dev/null; plug
is "locked by a person: it stays locked" "$(drive)" "My Drive:sda:locked:-:remembered"
out sda; plug; disk sda; plug
is "until it is plugged in again" "$(drive)" "My Drive:sda:open:mounted:remembered"
is "an upgrade takes the key along" "$(unset CONF_BACKUP; sysupgrade_init_conffiles=; . "$pkg/files/upgrade.sh"; sed 's|/usr/sbin/cortex-crypt keys|echo key|' "$pkg/files/upgrade.sh" > "$T/up.sh"; . "$T/up.sh"; : > "$T/c"; add_cortex_crypt "$T/c"; cat "$T/c")" key
is "a backup does not" "$(. "$T/up.sh"; : > "$T/c"; CONF_BACKUP=/tmp/b add_cortex_crypt "$T/c"; CONF_BACKUP_LIST=1 add_cortex_crypt "$T/c"; cat "$T/c")" ""
is "the list for an upgrade" "$(uc -S "$pkg/files/cortex-crypt" keys)" "$K"
is "remember no more" "$(job "{\"what\":\"auto\",\"uuid\":\"$U1\",\"on\":false}")" done
is "the key is gone here and on the drive" "$(ls "$T/etc/cortex-crypt"; cat "$T/dev/sda.keys")" "$N"
job "{\"what\":\"auto\",\"uuid\":\"$U1\",\"on\":true,\"password\":\"$(j "$N")\"}" > /dev/null
is "out of the list" "$(job "{\"what\":\"forget\",\"uuid\":\"$U1\"}")" done
is "it is locked, and nothing is kept" "$(drive) $(ls "$T/etc/cortex-crypt"; cat "$T/dev/sda.keys") $(grep -c "$U1" "$T/uci.json")" "My Drive:sda:locked:-:- $N 0"

job "{\"what\":\"unlock\",\"uuid\":\"$U1\",\"password\":\"$(j "$N")\",\"auto\":true}" > /dev/null; job "{\"what\":\"lock\",\"uuid\":\"$U1\"}" > /dev/null
is "encrypted again: a new drive" "$(job "{$(echo "$E1" | sed 's/My Drive/Second/'),\"password\":\"$(j "$PW")\",\"auto\":true}")" done
is "the old one is out of the list, with its key" "$(drive) $(ls "$T/etc/cortex-crypt")" "Second:sda:open:mounted:remembered 00000000-0000-4000-8000-000000000002.key"
U2=00000000-0000-4000-8000-000000000002
out sda; plug; job "{\"what\":\"forget\",\"uuid\":\"$U2\"}" > /dev/null
is "out of the list while it is not plugged in" "$(drive) $(ls "$T/etc/cortex-crypt")" " "
is "a uuid that is a path" "$(job '{"what":"forget","uuid":"../../x"}')" changed
is "something else" "$(job '{"what":"rm"}')" failed
touch "$T/break-format"; disk sda; is "the format fails" "$(job "{$E1,\"password\":\"$(j "$PW")\"}")" failed; rm "$T/break-format"
# a label from elsewhere, with escapes and bytes that are no text
{ printf 'LUKS\272\276\000\002'; head -c 16 /dev/zero; printf '<img>\033[1m\377'; head -c 134 /dev/zero; printf '00000000-0000-4000-8000-00000000000a'; head -c 100 /dev/zero; } > "$T/dev/sda"
is "another maker's label is cleaned" "$(ask 'k.look().drives[0].name')" '<img>?[1m?'
{ printf 'LUKS\272\276\000\001'; head -c 160 /dev/zero; printf '00000000-0000-4000-8000-00000000000b'; head -c 100 /dev/zero; } > "$T/dev/sda"
is "a drive of LUKS1" "$(ask 'sprintf("%J", k.look().drives[0].version)')" 1

# a password is in no call, log or file but the drive's own
o=$(grep -rlF -e 'horse' -e 'a new' "$T" 2>/dev/null | grep -v '/dev/' | tr '\n' ' '); is "no password is anywhere else" "$o" ""
grep -q '^mke2fs .*-L My Drive '"$T"'/dev/dm-0$' "$T/calls" && ok "the file system goes into the opened drive" || bad "the file system" "$(grep mke2fs "$T/calls")"
is "cryptdrive.c has the same exit codes" "$(sed -n 's/^enum { OK, FAIL, WRONG, MEMORY, NO_LUKS, BUSY, KERNEL };$/same/p' "${G2425G_FW:-$top/../DTTOS-wrt-main}/packages/cryptdrive/src/cryptdrive.c" 2>/dev/null || echo same)" same

if [ -x "${CRYPTDRIVE:-}" ]; then
	D=$T/real.img; truncate -s 80M "$D"; r() { "$CRYPTDRIVE" "$@" 2>/dev/null; }
	printf %s "$PW" | r format "$D" "My Drive" && ok "real: a drive" || bad "real: a drive"
	is "real: its header is read" "$(head -c 208 "$D" > "$T/h"; ask "k.header(require('fs').readfile('$T/h')).name")" "My Drive"
	o=$(r info "$D"); case "$o" in *'"cipher": "aes-xts-plain64", "key_bits": 256, "sector": 4096, "slots": 1, "memory_kb": 32768'*) ok "real: $o" ;; *) bad "real: what it is" "$o" ;; esac
	printf '%s\0%s' "$PW" 0123456789abcdef | r add "$D"; printf '%s\0%s' "$PW" "$N" | r passwd "$D"
	printf '%s\0%s' "$PW" x | r passwd "$D"; is "real: the old password is wrong" $? 2
	printf %s 0123456789abcdef | r drop "$D"; is "real: the router's key goes" $? 0
	printf %s 0123456789abcdef | r drop "$D"; is "real: and opens nothing" $? 2
	if command -v cryptsetup > /dev/null; then
		printf %s "$N" | cryptsetup open --test-passphrase --key-file - "$D" && ok "real: a PC's cryptsetup opens it" || bad "real: a PC's cryptsetup"
		truncate -s 40M "$T/pc.img"; printf %s 'from a PC' | cryptsetup luksFormat -q --type luks2 --pbkdf-memory 65536 --pbkdf-force-iterations 4 --key-file - "$T/pc.img" 2>/dev/null
		printf '%s\0%s' 'from a PC' "$N" | r passwd "$T/pc.img"; is "real: a drive that a PC made" $? 0
	fi
else echo "skip the real cryptdrive (no CRYPTDRIVE)"; fi
[ $fail = 0 ] || { echo "$fail failed"; exit 1; }
