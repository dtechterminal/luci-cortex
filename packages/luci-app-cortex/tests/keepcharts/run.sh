#!/bin/sh
# The charts' data over a planned restart (root/usr/libexec/cortex-keep/charts,
# root/etc/init.d/cortex-charts), in a folder of its own, with a made-up rrdtool.
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
run=$pkg/root/usr/libexec/cortex-keep/charts
ROOT=$(mktemp -d); export ROOT
trap 'rm -rf "$ROOT"' EXIT
fail=0
want() { [ "$2" = "$3" ] && echo "ok   $1" || { echo "FAIL $1: $2, not $3"; fail=1; }; }
mkdir -p "$ROOT/bin" "$ROOT/etc/cortex" "$ROOT/proc/sys/kernel" "$ROOT/tmp/cortex-latency/day" "$ROOT/tmp/cortex-latency/hist"
cat > "$ROOT/bin/uci" <<'U'
#!/bin/sh
case "$*" in *Interval) echo 60 ;; *backup) echo "${BACKUP:-0}" ;; *DataDir) echo "${DATADIR:-/tmp/rrd}" ;; esac
U
# a file's first line is its step; junk has none
cat > "$ROOT/bin/rrdtool" <<'U'
#!/bin/sh
grep -q '^step = ' "$2" && grep '^step = ' "$2"
U
# the real one, with this checkout's cortex.common; FREE: a small flash with so many KB left
UCODE=${UCODE:-$(command -v ucode)}; COMMON=$pkg/../cortex-common/files/lib; export UCODE COMMON
[ -x "$UCODE" ] || { [ -z "$CI" ] || exit 1; echo "skip keepcharts: no ucode"; exit 0; }
mkdir -p "$ROOT/full/cortex"
sed 's/vfs ?? fs\.statvfs?\.(dir)/{ frsize: 1024, blocks: 7568, bavail: +getenv("FREE") }/' "$COMMON/cortex/common.uc" > "$ROOT/full/cortex/common.uc"
grep -q 'getenv("FREE")' "$ROOT/full/cortex/common.uc" || { echo "FAIL flash_room() of cortex.common is written in another way"; exit 1; }
cat > "$ROOT/bin/ucode" <<'U'
#!/bin/sh
lib=$COMMON; [ -z "$FREE" ] || lib=$ROOT/full
exec "$UCODE" -L "$lib/*.uc" "$@"
U
chmod +x "$ROOT/bin/"*; PATH=$ROOT/bin:$PATH
go() { sh "$run" "$@"; }
rrd() { mkdir -p "$(dirname "$ROOT/tmp/rrd/$1")"; echo "step = ${2:-60}" > "$ROOT/tmp/rrd/$1"; [ -z "$3" ] || head -c "$3" /dev/urandom >> "$ROOT/tmp/rrd/$1"; }
boot() { rm -rf "$ROOT/tmp"; mkdir "$ROOT/tmp"; }
have() { [ -f "$ROOT/tmp/$1" ] && echo yes || echo no; }

echo Old-Name > "$ROOT/proc/sys/kernel/hostname"
echo day > "$ROOT/tmp/cortex-latency/day/t1"; echo hist > "$ROOT/tmp/cortex-latency/hist/t1"
rrd Old-Name/interface-pon0/if_octets.rrd; rrd Old-Name/interface-br-lan/if_octets.rrd; rrd Old-Name/interface-pon0/if_packets.rrd
rrd Old-Name/iwinfo-phy0-ap0/stations.rrd; rrd Old-Name/interface-lan1/if_octets.rrd 30; rrd Old-Name/memory/memory-free.rrd
want "nothing to say" "$(go 2>&1)" ""
want "only what the charts show" "$(tar tzf "$ROOT/etc/cortex/charts.tgz" | grep -c '\.rrd$')" 4
want "nothing is left in memory" "$(ls "$ROOT/tmp" | tr '\n' ' ')" "cortex-latency rrd "
boot; echo New-Name > "$ROOT/proc/sys/kernel/hostname"
want "restored" "$(go restore 2>&1)" ""
want "the traffic is back, under the router's name of now" "$(have rrd/New-Name/interface-pon0/if_octets.rrd)" yes
want "the WiFi devices too" "$(have rrd/New-Name/iwinfo-phy0-ap0/stations.rrd)" yes
want "and the latency" "$(cat "$ROOT/tmp/cortex-latency/day/t1" "$ROOT/tmp/cortex-latency/hist/t1" | tr '\n' ' ')" "day hist "
want "not one of another interval" "$(have rrd/New-Name/interface-lan1/if_octets.rrd)" no
want "nothing else is left behind" "$(ls "$ROOT/tmp" | tr '\n' ' ')" "cortex-latency rrd "
# what is there is newer
echo "step = 60 now" > "$ROOT/tmp/rrd/New-Name/interface-pon0/if_octets.rrd"; go restore
want "a newer file stays" "$(cat "$ROOT/tmp/rrd/New-Name/interface-pon0/if_octets.rrd")" "step = 60 now"
# full flash, too much data, damaged, LuCI's own way
was=$(cksum < "$ROOT/etc/cortex/charts.tgz")
want "no room: it says so" "$(FREE=300 go 2>&1)" "no room on the flash for the charts' data"
want "the settings keep 512 KB" "$(FREE=512 go 2>&1; FREE=600 go 2>&1)" "no room on the flash for the charts' data"
was=$(cksum < "$ROOT/etc/cortex/charts.tgz"); FREE=300 go >/dev/null
want "and the file of before stays" "$(cksum < "$ROOT/etc/cortex/charts.tgz")" "$was"
i=0; while [ $i -lt 9 ]; do i=$((i + 1)); rrd New-Name/interface-lan$i/if_octets.rrd 60 90000; done
go; want "at most 400 KB" "$([ "$(wc -c < "$ROOT/etc/cortex/charts.tgz")" -le 409600 ] && echo yes)" yes
want "the Internet first" "$(tar tzf "$ROOT/etc/cortex/charts.tgz" | grep -c interface-pon0)" 1
boot; head -c 2000 "$ROOT/etc/cortex/charts.tgz" > "$ROOT/t" && mv "$ROOT/t" "$ROOT/etc/cortex/charts.tgz"
want "a damaged one: it says so" "$(go restore 2>&1)" "the charts' data is damaged: what can be read is used"
# the damage is within one of several files: those before it come back whole, and of that one nothing
boot; for i in pon0 br-lan lan1 lan2; do rrd New-Name/interface-$i/if_octets.rrd; head -c 50000 /dev/urandom | base64 >> "$ROOT/tmp/rrd/New-Name/interface-$i/if_octets.rrd"; done; go
sums() { (cd "$ROOT/tmp/rrd" 2>/dev/null && find . -name '*.rrd' | sort | xargs -r cksum); }
sums > "$ROOT/had"; n=$(wc -c < "$ROOT/etc/cortex/charts.tgz"); head -c $((n * 5 / 8)) "$ROOT/etc/cortex/charts.tgz" > "$ROOT/t" && mv "$ROOT/t" "$ROOT/etc/cortex/charts.tgz"; boot; go restore >/dev/null
want "damaged in the third of four: two come back" "$(sums | wc -l | tr -d ' ')" 2
want "and both are whole" "$(sums | grep -vxFc -f "$ROOT/had")" 0
want "nothing is left of the unpacking" "$(ls "$ROOT/tmp" | tr '\n' ' ')" "rrd "
boot; rrd New-Name/interface-pon0/if_octets.rrd; rm "$ROOT/etc/cortex/charts.tgz"
BACKUP=1 go; want "LuCI keeps collectd's files itself" "$([ -e "$ROOT/etc/cortex/charts.tgz" ] && echo yes || echo no)" no
DATADIR=/mnt/rrd go; want "files outside of the memory need nothing" "$([ -e "$ROOT/etc/cortex/charts.tgz" ] && echo yes || echo no)" no
boot; want "nothing to keep, nothing to bring back" "$(go 2>&1; go restore 2>&1)" ""
# the order at the start and at the stop
n() { sed -n "s/^$1=//p" "$pkg/$2"; }
want "before collectd and the probes" "$([ "$(n START root/etc/init.d/cortex-charts)" -lt 79 ] && echo yes)" yes
# an update of Cortex switches on no start script that is new: each one that came after the first firmware
# that can take this Cortex (level 2: v2027.1.4) has to do it in uci-defaults
for i in "$pkg"/root/etc/init.d/*; do
	n=${i##*/}
	case $n in cortex-block|cortex-doh|cortex-flow-history|cortex-live) continue ;; esac
	want "$n is switched on by an update" "$(cat "$pkg"/root/etc/uci-defaults/* | grep -cx "/etc/init.d/$n enable")" 1
done
grep -qx /etc/cortex/charts.tgz "$pkg/root/lib/upgrade/keep.d/luci-app-cortex" && echo "ok   kept over an update" || { echo "FAIL keep.d"; fail=1; }
for f in root/usr/libexec/cortex-keep/charts root/usr/libexec/cortex-keep/health root/etc/init.d/cortex-charts; do [ -x "$pkg/$f" ] || { echo "FAIL $f: not executable"; fail=1; }; done
exit $fail
