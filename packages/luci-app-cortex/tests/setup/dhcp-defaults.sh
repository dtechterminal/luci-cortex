#!/bin/sh
# Host test for uci-defaults 85_luci-cortex-dhcp: which DHCP sections get
# "option dhcpv4 server", and that it happens once.
#   sh dhcp-defaults.sh SCRIPT FAKE_UCI WORKDIR
set -e
script=$1
work=$3
mkdir -p "$work/bin"
cp "$2" "$work/bin/uci"
chmod +x "$work/bin/uci"
export PATH="$work/bin:$PATH" FAKE_UCI_STATE="$work/uci.json"

cat > "$FAKE_UCI_STATE" <<'J'
{ "cortex": { "setup": { ".type": "setup" } },
  "network": {
    "lan": { ".type": "interface", "proto": "static" }, "guest": { ".type": "interface", "proto": "static" },
    "iot": { ".type": "interface", "proto": "static" }, "cam": { ".type": "interface", "proto": "static" },
    "v6": { ".type": "interface", "proto": "static" }, "wan": { ".type": "interface", "proto": "dhcp" } },
  "dhcp": {
    "cfg01": { ".type": "dnsmasq" },
    "lan": { ".type": "dhcp", "interface": "lan", "start": "100", "limit": "150", "dhcpv4": "disabled" },
    "guest": { ".type": "dhcp", "interface": "guest", "start": "100", "limit": "150" },
    "iot": { ".type": "dhcp", "interface": "iot", "start": "100", "limit": "150", "ignore": "1" },
    "cam": { ".type": "dhcp", "interface": "cam", "start": "100", "limit": "150", "dhcpv4": "server" },
    "v6": { ".type": "dhcp", "interface": "v6", "ra": "server" },
    "wan": { ".type": "dhcp", "interface": "wan", "start": "100", "limit": "150" } } }
J

now() {
	for s in lan guest iot cam v6 wan; do printf '%s=%s ' "$s" "$(uci -q get "dhcp.$s.dhcpv4" || echo -)"; done
}
want() {
	[ "$(now)" = "$2" ] || { echo "FAIL $1: got $(now), want $2"; exit 1; }
}

sh "$script"
want "older networks" "lan=disabled guest=server iot=- cam=server v6=- wan=- "

# a section written later without the option is left alone
uci set dhcp.late=dhcp
uci set dhcp.late.interface=guest
uci set dhcp.late.start=1
uci set dhcp.late.limit=9
sh "$script"
[ -z "$(uci -q get dhcp.late.dhcpv4)" ] || { echo "FAIL: ran twice"; exit 1; }
echo "dhcp-defaults: ok"
