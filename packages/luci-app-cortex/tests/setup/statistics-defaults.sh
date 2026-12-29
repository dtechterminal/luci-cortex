#!/bin/sh
# Host test for uci-defaults 81_luci-cortex-statistics: what an upgraded
# router's statistics settings become, on fake uci states.
#   sh statistics-defaults.sh SCRIPT FAKE_UCI WORKDIR
set -e
script=$1
fake=$2
work=$3
fail=0
pass=0

mkdir -p "$work/bin"
cp "$fake" "$work/bin/uci"
chmod +x "$work/bin/uci"
# no board.json on the host
printf '#!/bin/sh\nexit 0\n' > "$work/bin/jsonfilter"
chmod +x "$work/bin/jsonfilter"

FIVE='2hour 1day 1week 1month 1year'
FOUR='2hour 1day 1week 1month'

# case_ NAME EXPECTED_TIMESPANS COMMITS [SECTION.OPTION=VALUE...]
# The settings are OpenWrt's own, as an earlier version of the script left
# them, with the given ones on top. Afterwards only the time spans and the
# marker may differ: the graph for each CPU thread stays as it was, too.
case_() {
	r=$work/$1
	name=$1
	spans=$2
	commits=$3
	shift 3
	rm -rf "$r"
	mkdir -p "$r/etc/config"
	: > "$r/etc/config/luci_statistics"
	python3 -I - "$@" > "$r/before.json" <<'PY'
import json, sys
c = {
    "collectd": {"Interval": "60", "cortex_defaults": "1"},
    "rrdtool": {"default_timespan": "2hour"},
    "collectd_rrdtool": {"RRASingle": "0", "cortex_peak": "1", "DataDir": "/tmp/rrd", "RRARows": "288",
                         "RRATimespans": "2hour 1day 1week 1month 1year", "backup": "0"},
    "collectd_cpu": {"enable": "1", "ReportByCpu": "1", "ReportByState": "1"},
    "collectd_interface": {"Interfaces": "lan9"},
}
for arg in sys.argv[1:]:
    key, val = arg.split("=", 1)
    sec, opt = key.split(".")
    c[sec][opt] = val.split(",") if "," in val else val
for sec in c.values():
    sec[".type"] = "statistics"
print(json.dumps({"luci_statistics": c}))
PY
	cp "$r/before.json" "$r/uci.json"
	i=0
	while [ $i -lt 2 ]; do	# the second run must change nothing
		PATH=$work/bin:$PATH FAKE_UCI_STATE=$r/uci.json CORTEX_SETUP_ROOT=$r sh "$script"
		i=$((i + 1))
	done
	if python3 -I - "$r/before.json" "$r/uci.json" "$spans" "$commits" <<'PY'
import json, sys
was, now = (json.load(open(f)) for f in sys.argv[1:3])
commits = now.pop("_commits", {}).get("luci_statistics", 0)
want = was["luci_statistics"]
got = now["luci_statistics"]
spans = got["collectd_rrdtool"]["RRATimespans"]
if isinstance(spans, list):
    got["collectd_rrdtool"]["RRATimespans"] = " ".join(spans)
want["collectd_rrdtool"]["RRATimespans"] = sys.argv[3]
want["collectd"]["cortex_ram"] = "1"
if got != want or commits != int(sys.argv[4]):
    print("got  %s, %d commits\nwant %s, %s commits" % (json.dumps(got), commits, json.dumps(want), sys.argv[4]))
    sys.exit(1)
PY
	then
		pass=$((pass + 1))
	else
		fail=$((fail + 1))
		echo "FAIL $name"
	fi
}

case_ untouched "$FOUR" 1
case_ untouched-as-list "$FOUR" 1 collectd_rrdtool.RRATimespans=2hour,1day,1week,1month,1year
case_ no-storage-directory-set "$FOUR" 1 collectd_rrdtool.DataDir=
case_ one-graph-for-the-whole-cpu "$FOUR" 1 collectd_cpu.ReportByCpu=0
case_ own-timespans '1day 1year' 1 'collectd_rrdtool.RRATimespans=1day 1year'
case_ page-opens-with-the-year "$FIVE" 1 rrdtool.default_timespan=1year
case_ history-kept-on-flash "$FIVE" 1 collectd_rrdtool.backup=1
case_ history-on-a-disk "$FIVE" 1 collectd_rrdtool.DataDir=/mnt/disk/rrd
case_ set-back-by-owner "$FIVE" 0 collectd.cortex_ram=1

echo "statistics defaults: $pass passed, $fail failed"
[ $fail = 0 ]
