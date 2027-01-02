#!/bin/sh
# Host tests of cortex-usb: the service and the rule with made-up lists of devices (a
# folder that looks like the kernel's /sys) and stand-ins for the other programs. Nothing
# here looks at or changes a device of this computer.
here=$(cd "$(dirname "$0")" && pwd); pkg=$(dirname "$here"); top=$(cd "$pkg/../.." && pwd)
H=${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}; UCODE=${UCODE:-$H/bin/ucode}; [ -x "$UCODE" ] || UCODE=$(command -v ucode)
[ -x "$UCODE" ] || { echo "skip cortex-usb (no ucode)"; exit 0; }
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/lib/cortex" "$T/proc" "$T/dev" "$T/var/run"
for f in ip cortex-nas logger tool modprobe; do ln -s "$here/bin/any" "$T/bin/$f"; done
for f in cortex-usb/files/lib/cortex/usb.uc cortex-crypt/files/lib/cortex/crypt.uc cortex-nas/files/lib/cortex/nas.uc cortex-common/files/lib/cortex/common.uc cortex-common/files/lib/cortex/job.uc; do ln -s "$top/packages/$f" "$T/lib/cortex/"; done
echo "export function news(w) { system('echo news ' + w + ' >> $T/calls'); };" > "$T/lib/cortex/news.uc"
export PATH="$T/bin:$PATH" USB_ROOT="$T" USB_UCI="$T/uci.json" USB_NAS=cortex-nas CRYPT_ROOT="$T" CRYPT_UCI="$T/crypt.json" CRYPT_TOOL="$T/bin/tool" CRYPT_NAS=cortex-nas
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=$((fail + 1)); [ -z "${2:-}" ] || echo "     $2"; }
is() { [ "$2" = "$3" ] && ok "$1" || bad "$1" "$2, not $3"; }
uc() { LD_LIBRARY_PATH="$H/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$UCODE" -L "$top/packages/cortex-crypt/tests/stubs/*.uc" -L "$T/lib/*.uc" -L "$H/lib/ucode/*.so" "$@" 2>&1; }
ask() { uc -e "import * as k from 'cortex.usb'; print($1);"; }

S=$T/sys N=0
clear() { rm -rf "$S" "$T/held"; mkdir -p "$S/bus/usb/devices" "$S/bus/usb/drivers/usb-storage" "$S/bus/usb/drivers/rndis_host" "$S/bus/usb/drivers/cdc_ncm" "$S/class/block" "$S/class/net" "$S/hw/usb1"; ln -s "$S/hw/usb1" "$S/bus/usb/devices/usb1"; : > "$T/proc/mounts"; : > "$T/calls"; }
# dev NAME VENDOR PRODUCT SERIAL TEXT [fixed]; where it is plugged in: its name says it
dev() {
	N=$((N + 1)); d=$S/hw/usb1/$1; mkdir -p "$d"; ln -s "$d" "$S/bus/usb/devices/$1"
	echo "$2" > "$d/idVendor"; echo "$3" > "$d/idProduct"; echo "$4" > "$d/serial"; echo "$5" > "$d/product"; echo 00 > "$d/bDeviceClass"; echo $N > "$d/devnum"; echo "${6:-removable}" > "$d/removable"
}
hub() { dev "$1" 1a40 0101 "" "USB2.0 Hub" "${2:-}"; echo 09 > "$S/bus/usb/devices/$1/bDeviceClass"; }
# part DEVICE NUMBER CLASS/SUB/PROTOCOL DRIVER [TEXT]: one of its functions
part() {
	i=$S/hw/usb1/$1/$1:1.$2; mkdir -p "$i"; ln -s "$i" "$S/bus/usb/devices/$1:1.$2"; echo 1 > "$i/authorized"; echo "${5:-}" > "$i/interface"
	echo "$3" | { IFS=/ read -r a b c; echo "$a" > "$i/bInterfaceClass"; echo "$b" > "$i/bInterfaceSubClass"; echo "$c" > "$i/bInterfaceProtocol"; }
	[ -z "$4" ] || { mkdir -p "$S/bus/usb/drivers/$4"; ln -s "$S/bus/usb/drivers/$4" "$i/driver"; }
}
disk() { mkdir -p "$S/hw/usb1/$1/$1:1.$2/host0/$3/${3}1"; echo 2000000 | tee "$S/hw/usb1/$1/$1:1.$2/host0/$3/size" > "$S/hw/usb1/$1/$1:1.$2/host0/$3/${3}1/size"; ln -s "$S/hw/usb1/$1/$1:1.$2/host0/$3" "$S/class/block/$3"; ln -s "$S/hw/usb1/$1/$1:1.$2/host0/$3/${3}1" "$S/class/block/${3}1"; head -c 1000 /dev/zero > "$T/dev/$3"; cp "$T/dev/$3" "$T/dev/${3}1"; echo "/dev/${3}1 /mnt/${3}1 ext4 rw 0 0" >> "$T/proc/mounts"; }
net() { mkdir -p "$S/class/net/$3"; ln -s "$S/hw/usb1/$1/$1:1.$2" "$S/class/net/$3/device"; echo "${4:-1}" > "$S/class/net/$3/carrier"; }
apply() { uc -S "$pkg/files/cortex-usb" apply; }
id() { ask "k.look()[$1].id"; }
use() { printf '{"id":"%s","use":"%s"}' "$1" "$2" | uc -S "$pkg/files/cortex-usb" job; ask 'k.jobs.last().error ?? "done"'; }
see() { ask "join(' ', map(k.look(), (d) => \`\${d.name}:\${d.kind}:\${join('+', d.offers) || '-'}:\${d.use ?? '-'}\${length(d.left) ? '!' : ''}\`))"; }
on() { for p in "$S"/bus/usb/devices/*:*; do [ "$(cat "$p/authorized")" = 0 ] || printf '%s ' "${p##*/}"; done; }
phone() { dev "$1" 18d1 4ee4 "${2:-P1}" "Phone"; part "$1" 0 e0/01/03 rndis_host; part "$1" 1 0a/00/00 rndis_host; net "$1" 0 "${3:-usb0}"; }
stick() { dev "$1" 0781 5567 "${3:-S1}" "${4:-Stick}"; part "$1" 0 08/06/50 usb-storage; disk "$1" 0 "${2:-sda}"; }
both() { phone "$1" B1; part "$1" 2 08/06/50 usb-storage; disk "$1" 2 "${2:-sdb}"; part "$1" 3 ff/42/01 ""; }
echo '{}' > "$T/uci.json"; echo '{}' > "$T/crypt.json"

clear
is "no device" "$(see)" ""
is "the port is there" "$(ask 'k.status().port')" true
is "both uses" "$(ask 'join(" ", k.uses())')" "internet storage"
rm -r "$S/bus/usb/drivers/rndis_host" "$S/bus/usb/drivers/cdc_ncm"; is "an image without the network drivers does not offer the internet" "$(ask 'join(" ", k.uses())')" storage
rm "$S/bus/usb/devices/usb1"; is "a router without a port" "$(ask 'k.status().port')" false

clear; stick 1-1
apply; is "a stick: storage" "$(see)" "Stick:drive:storage:storage"
is "it stays as it is" "$(on)$(grep -c . "$T/proc/mounts")" "1-1:1.0 1"
clear; phone 1-1; apply
is "a phone with tethering: internet" "$(see)" "Phone:net:internet:internet"
is "its network device gets the name of the WAN" "$(ls "$S/class/net")$(ask 'k.look()[0].online')" usbwantrue
is "the pages are told" "$(grep news "$T/calls" | tr '\n' ' ')" "news usb news disks "
clear; dev 1-1 18d1 4ee1 P1 Phone; part 1-1 0 ff/ff/00 "" MTP; apply
is "a phone without tethering has no use yet" "$(see)" "Phone:phone:-:-"
clear; dev 1-1 05ac 12a8 A1 iPhone; part 1-1 0 06/01/01 ""; part 1-1 1 ff/fd/01 ipheth; net 1-1 1 eth1 0; apply
is "an iPhone" "$(see) $(ask 'k.look()[0].link')" "iPhone:phone:internet:internet false"
clear; dev 1-1 2c7c 0125 M1 Modem; part 1-1 0 02/0e/00 ""; apply
is "a modem of a kind the router has no driver for" "$(see)" "Modem:modem:-:-"
clear; dev 1-1 04f9 0042 X1 Laser; part 1-1 0 07/01/02 ""; is "a printer" "$(see)" "Laser:printer:-:-"
clear; dev 1-1 04f9 0042 X1 "$(printf '<b>x</b>\033[1m')"; is "a name is plain text" "$(ask 'k.look()[0].name')" '<b>x</b>?[1m'

clear; hub 1-1; stick 1-1.2; apply
is "a hub with one device counts as that device" "$(see)" "Stick:drive:storage:storage"
clear; hub 1-1; stick 1-1.2; phone 1-1.3; apply
is "a hub with two: both side by side" "$(see)" "Stick:drive:storage:storage Phone:net:internet:internet"
is "nothing of them is off" "$(on)" "1-1.2:1.0 1-1.3:1.0 1-1.3:1.1 "
clear; hub 1-1; phone 1-1.1 P1 usb0; phone 1-1.2 P2 usb1; apply
is "two phones: one gives the internet" "$(ask 'join(" ", map(k.look(), (d) => d.online))')" "true false"
rm -rf "$S/class/net/usbwan" "$S/bus/usb/devices/1-1.1" "$S"/bus/usb/devices/1-1.1:*; apply
is "the other one when the first is gone" "$(ask 'join(" ", map(k.look(), (d) => d.online))')" true
clear; hub 1-1; dev 1-1.1 12d1 1506 M1 Modem fixed; part 1-1.1 0 ff/02/16 huawei_cdc_ncm; net 1-1.1 0 wwan0; dev 1-1.2 12d1 1507 M1 Reader fixed; part 1-1.2 0 08/06/50 usb-storage; disk 1-1.2 0 sda; apply
is "a modem with a hub inside and a card reader is one device with one use" "$(see)" "Modem:net:internet+storage:internet"
is "its card reader is off, closed first" "$(on)$(cat "$T/proc/mounts")" "1-1.1:1.0 "
is "other way round" "$(use "$(id 0)" storage) $(see) $(on)" "done Modem:net:internet+storage:storage 1-1.2:1.0 "

clear; both 1-1; apply
is "a phone with files and tethering: internet" "$(see)" "Phone:phone:internet+storage:internet"
is "the files are closed, then off" "$(on)$(cat "$T/proc/mounts") $(grep -c 'nas eject /dev/sdb1' "$T/calls")" "1-1:1.0 1-1:1.1 1-1:1.3  1"
is "a person takes the files" "$(use "$(id 0)" storage)" "done"
is "then the internet is off" "$(on)$(see)" "1-1:1.2 1-1:1.3 Phone:phone:internet+storage:storage"
echo "/dev/sdb1 /mnt/sdb1 ext4 rw 0 0" > "$T/proc/mounts"; touch "$T/held"
is "back while a file is open: refused" "$(use "$(id 0)" internet)" busy
is "and nothing has changed" "$(on)$(see)$(grep -c . "$T/proc/mounts")" "1-1:1.2 1-1:1.3 Phone:phone:internet+storage:storage1"
rm "$T/held"; echo "/dev/sdb1 /overlay ext4 rw 0 0" > "$T/proc/mounts"
is "a drive with the router's own system is refused" "$(use "$(id 0)" internet) $(on)" "system 1-1:1.2 1-1:1.3 "
echo "/dev/sdb1 /mnt/sdb1 ext4 rw 0 0" > "$T/proc/mounts"
U=00000000-0000-4000-8000-000000000001
{ printf 'LUKS\272\276\000\002'; head -c 160 /dev/zero; printf %s $U; head -c 100 /dev/zero; } > "$T/dev/sdb"; cp "$T/dev/sdb" "$T/before"
mkdir -p "$S/hw/dm-0/dm" "$S/hw/dm-0/slaves/sdb"; echo "usb-$U" > "$S/hw/dm-0/dm/name"; ln -s "$S/hw/dm-0" "$S/class/block/dm-0"; echo "/dev/dm-0 /mnt/dm-0 ext4 rw 0 0" > "$T/proc/mounts"; : > "$T/calls"
touch "$T/held"; is "an encrypted drive in use" "$(use "$(id 0)" internet) $(on)" "busy 1-1:1.2 1-1:1.3 "; rm "$T/held"
is "an encrypted drive is locked first" "$(use "$(id 0)" internet) $(grep -E 'eject|^tool' "$T/calls" | tr '\n' ' ')" "done cortex-nas eject /dev/dm-0 cortex-nas eject /dev/dm-0 tool close usb-$U "
cmp -s "$T/before" "$T/dev/sdb" && ok "and nothing on it is changed" || bad "the drive was changed"
is "a use that it does not have" "$(use "$(id 0)" printer)" failed
is "another device in the same place" "$(use 1-1/0 storage)" gone

clear; stick 1-1; apply; is "swapped for a stick" "$(see)" "Stick:drive:storage:storage"
clear; use x storage >/dev/null; both 1-1 sda; use "$(id 0)" storage > /dev/null; clear; phone 1-1 P9; apply; is "swapped for another phone: its own use" "$(see)" "Phone:net:internet:internet"
clear; both 1-1 sda; is "the first one again: what the person chose for it" "$(see)" "Phone:phone:internet+storage:storage!"
apply; is "and it is made so" "$(see) $(on)" "Phone:phone:internet+storage:storage 1-1:1.2 1-1:1.3 "
for n in $(seq 20); do clear; both 1-1 sda; echo "B$n" > "$S/bus/usb/devices/1-1/serial"; use "$(id 0)" storage > /dev/null; done
is "not more than 16 devices are remembered, the last one among them" "$(grep -o '"serial"' "$T/uci.json" | wc -l) $(grep -c B20 "$T/uci.json")" "16 1"

# many events at once: a few runs, not one each
clear; stick 1-1; for n in 1 2 3 4 5 6 7 8; do apply & done; wait
is "eight events, one or two runs" "$(grep -c 'news usb' "$T/calls" | sed 's/^[12]$/few/')" few
[ $fail = 0 ] || { echo "$fail failed"; exit 1; }
