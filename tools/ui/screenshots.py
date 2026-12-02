#!/usr/bin/env python3
"""README screenshots of the Cortex web UI, made with synthetic demo data.

The pages, scripts and styles come from a live router running the image
(default http://192.168.1.254). Every request that could carry the
owner's data is answered in the browser from the made-up home network
below (CLIENTS, WIFI, UCI and fixture()). Only a short list of read-only calls with nothing
personal in them goes to the router (PASS). Their answers are scanned
for real identifiers as well. Everything else is refused before it
leaves the browser: writes, apply, unknown ubus calls, unknown
cgi-exec commands, and every host but the router, except image GETs to
static.ui.com / static.ubnt.com: as in the live UI, the browser loads
the device pictures from ui.com. The demo clients carry real ids from
Ubiquiti's public device catalog (DEVICES, found with the router's
read-only search_devices); a few keep the theme's glyphs. Each shot
waits until every image has loaded. The theme writes the browser's own address
into <meta name="cx-remote">; the page gets the demo "Work Laptop"
address there instead.

The demo data uses documentation ranges only:
  MACs 00:00:5E:00:53:xx (RFC 7042) and 02:00:5E:10:00:xx (locally
  administered, shown as "Private"); one LAN, 192.168.1.x, and no
  other IPv4 address on any page; SIP account "home" at
  sip.example.net with no phone number; SSIDs "Cortex", "Cortex Guest"
  and "Cortex IoT". There is no public IP and no ISP name.

Privacy check. Before each screenshot, the page's visible text, every
attribute value and every form value are compared with a list of the
owner's real identifiers: client MACs, names, host names, IPs, SSIDs,
SIP data, serials and so on. If one of them is found, the run stops.
That list is never in this repository. It is a JSON file in a scratch
directory, passed with --real-ids, with these keys: macs, names, ips,
ssids, other and generic. "generic" holds values that are box or
OpenWrt defaults (the G-2425G host name, the "OpenWrt" SSID), and the
check skips them. Independently of that list, a page fails if it holds
any IPv4 address outside 192.168.1.0/24 (127.0.0.1 and netmasks
aside) or shows anything that looks like a phone number. On a failure
the matched text goes to privacy-fail-detail.txt next to the --real-ids
file, never to --out. Pick demo addresses that no real client uses.

Router access is read-only. The script uses tools/ui/unifi-diff/support.py.
That holds the shared .box.lock for the whole batch and creates a
temporary rpcd session over SSH ($SCRATCH/ow). It destroys the session
in a finally block, also on SIGINT. Nothing is saved or applied. The
only things the browser opens are modals and drawers. To keep each lock
hold short, run one batch per size/mode, e.g. under
`flock .box.lock env UI_DIFF_LOCK_HELD=1 timeout -s INT 840 ...`.

Regenerate (SCRATCH holds `ow` and a Python with Playwright + Chromium):

  export SCRATCH=/path/to/scratch
  "$SCRATCH/pw/bin/python" tools/ui/screenshots.py capture \
      --real-ids "$SCRATCH/real-ids.json" --out "$SCRATCH/shots/raw"
  "$SCRATCH/pw/bin/python" tools/ui/screenshots.py export \
      --src "$SCRATCH/shots/raw" --dst docs/screenshots

capture takes --shots NAME,... and --sizes desktop,phone; desktop is
1440x900 and phone is 412x915, both at DPR 2 and in light and dark.
export quantises the README set (EXPORT) with libimagequant
(pip install imagequant), or Pillow without it.
"""
import argparse
import base64
import json
import math
import os
from pathlib import Path
import random
import re
import shlex
import struct
import sys
import time
import urllib.parse

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'unifi-diff'))

ROUTER = os.environ.get('CORTEX_URL', 'http://192.168.1.254')
HOST = urllib.parse.urlsplit(ROUTER).hostname
NOW = int(time.time())
T0 = time.time()
DAY = 86400

# ---------------------------------------------------------------------------
# The demo home network
# ---------------------------------------------------------------------------

ROUTER_MAC = '00:00:5E:00:53:FE'
# The theme writes the browser's own address into <meta name="cx-remote">
# (read only by the VLAN editors' lockout guard, never drawn); the page
# gets the demo "Work Laptop" address there instead.
BROWSER_IP = '192.168.1.21'
GATEWAY = '192.168.1.1'
SELF_IP = '192.168.1.254'

# mac, name, class/icon, vendor, os, how (lanN | 2g/5g + network), ip,
# down/up Mbps while active, signal dBm, connected seconds
CLIENTS = [
    ('00:00:5E:00:53:01', 'Main Router', 'router', 'Example Networks', None, 'lan1', GATEWAY, 0.4, 0.2, None, 12 * DAY),
    ('00:00:5E:00:53:10', 'Home Server', 'server', 'ASRock', 'Linux', 'lan2', '192.168.1.10', 3.1, 18.5, None, 12 * DAY),
    ('00:00:5E:00:53:11', 'NAS', 'server', 'Synology', 'Linux', 'lan2', '192.168.1.11', 0.8, 6.2, None, 12 * DAY),
    ('00:00:5E:00:53:12', 'Desktop PC', 'desktop', 'Intel', 'Windows', 'lan2', '192.168.1.12', 24.0, 2.1, None, 5 * 3600),
    ('00:00:5E:00:53:13', 'Game Console', 'console', 'Sony', None, 'lan4', '192.168.1.13', 41.0, 1.4, None, 2 * 3600),
    ('00:00:5E:00:53:20', 'Lounge TV', 'tv', 'Samsung', 'Tizen', '5g/default', '192.168.1.20', 18.2, 0.6, -52, 3 * 3600),
    ('00:00:5E:00:53:21', 'Work Laptop', 'laptop', 'Lenovo', 'Windows', '5g/default', '192.168.1.21', 6.4, 3.3, -58, 6 * 3600),
    ('02:00:5E:10:00:22', 'Pixel Phone', 'phone', None, 'Android', '5g/default', '192.168.1.22', 2.2, 0.4, -61, 4 * 3600),
    ('02:00:5E:10:00:23', 'iPhone', 'phone', None, 'iOS', '5g/default', '192.168.1.23', 1.1, 0.3, -66, 7 * 3600),
    ('00:00:5E:00:53:24', 'Galaxy Tab', 'tablet', 'Samsung', 'Android', '5g/default', '192.168.1.24', 0.9, 0.1, -63, 1 * 3600),
    ('00:00:5E:00:53:25', 'MacBook Air', 'laptop', 'Apple', 'macOS', '5g/default', '192.168.1.25', 3.6, 1.2, -55, 8 * 3600),
    ('00:00:5E:00:53:26', 'Office Printer', 'printer', 'HP', None, '2g/default', '192.168.1.26', 0.0, 0.0, -67, 9 * DAY),
    ('00:00:5E:00:53:27', 'Smart Watch', 'watch', 'Garmin', None, '2g/default', '192.168.1.27', 0.05, 0.02, -71, 2 * 3600),
    ('00:00:5E:00:53:30', 'Kitchen Speaker', 'speaker', 'Google', None, '2g/iot', '192.168.1.30', 0.3, 0.05, -64, 9 * DAY),
    ('00:00:5E:00:53:31', 'Front Door Camera', 'camera', 'Reolink', None, '2g/iot', '192.168.1.31', 0.1, 2.4, -69, 9 * DAY),
    ('00:00:5E:00:53:32', 'Smart Plug', 'iot', 'TP-Link', None, '2g/iot', '192.168.1.140', 0.01, 0.01, -74, 9 * DAY),
    ('00:00:5E:00:53:33', 'Thermostat', 'iot', 'Honeywell', None, '2g/iot', '192.168.1.33', 0.01, 0.01, -62, 9 * DAY),
    ('02:00:5E:10:00:40', 'Guest Phone', 'phone', None, 'Android', '5g/guest', '192.168.1.141', 1.4, 0.2, -68, 1800),
]
# Device pictures: ids from Ubiquiti's public device catalog, looked up with the
# router's read-only cortex.clientid search_devices. Clients missing here (Main
# Router, Home Server, Guest Phone) keep the theme's glyphs.
DEVICES = {
    'Desktop PC': (2663, 'Windows PC', 'Microsoft Corp.'),
    'NAS': (5241, 'Synology DS 224+', 'Synology Inc.'),
    'Game Console': (4454, 'Sony PlayStation 5', 'Sony Corporation'),
    'Lounge TV': (3263, 'Samsung The Frame TV', 'Samsung Group'),
    'Work Laptop': (5014, 'Lenovo ThinkPad T14', 'Lenovo Group Ltd.'),
    'Pixel Phone': (5677, 'Google Pixel 10 Pro', 'Google Inc.'),
    'iPhone': (4438, 'Apple iPhone 12', 'Apple, Inc.'),
    'Galaxy Tab': (61, 'Samsung Galaxy Tab A 8.0', 'Samsung Group'),
    'MacBook Air': (2139, 'Apple MacBook Air - 2017', 'Apple, Inc.'),
    'Office Printer': (3281, 'HP Color LaserJet Pro M254DW', 'Hewlett-Packard'),
    'Smart Watch': (4762, 'Garmin Fenix 7', 'GARMIN'),
    'Kitchen Speaker': (3419, 'Google Nest Mini (2nd Gen)', 'Google Inc.'),
    'Front Door Camera': (5612, 'Reolink E1', 'Reolink'),
    'Smart Plug': (6145, 'TP-Link Kasa KP 100 Smart Plug', 'TP-Link'),
    'Thermostat': (3229, 'HoneyWell Lyric Thermostat', 'HoneyWell'),
}
IMAGE_HOSTS = {'static.ui.com', 'static.ubnt.com'}

# listed as seen earlier in this browser session, now offline
OFFLINE = [('00:00:5E:00:53:55', 'Spare Laptop', '192.168.1.55', 'laptop')]

WIFI = [  # section, radio, ifname, ssid, network
    ('default_radio0', 'radio0', 'phy0-ap0', 'Cortex', 'lan'),
    ('iot_radio0', 'radio0', 'phy0-ap1', 'Cortex IoT', 'lan'),
    ('default_radio1', 'radio1', 'phy1-ap0', 'Cortex', 'lan'),
    ('guest_radio1', 'radio1', 'phy1-ap1', 'Cortex Guest', 'lan'),
]
RADIO = {'radio0': {'band': '2g', 'channel': 6, 'freq': 2437, 'htmode': 'HT40', 'name': 'MediaTek MT7603E',
                    'hwmodes': ['b', 'g', 'n'], 'hwtext': 'b/g/n', 'txpower': 20},
         'radio1': {'band': '5g', 'channel': 44, 'freq': 5220, 'htmode': 'VHT80', 'name': 'MediaTek MT7613BE',
                    'hwmodes': ['n', 'ac'], 'hwtext': 'ac/n', 'txpower': 23}}
PORT_NO = {'lan1': 1, 'lan2': 2, 'lan3': 3, 'lan4': 4, 'phy0-ap0': 5, 'phy0-ap1': 6, 'phy1-ap0': 7, 'phy1-ap1': 8}
LINKS = {'lan1': 1000, 'lan2': 1000, 'lan3': None, 'lan4': 1000}
NETS = {'lan': ('br-lan', '192.168.1.254', None)}

RELEASE_INSTALLED = 'v2026.12.2'
RELEASE_LATEST = 'v2026.12.3'
CHANGELOG = """## What's new in v2026.12.3

- cortex-update: Update Available popup and the Firmware › Updates card
- cortex: identify private clients and let users choose device icons
- cortex-update: firmware updates from the GitHub releases
- luci-theme-cortex: 10.6 login composition
- luci-app-cortex: 10.6 System Backups view
- luci-app-cortex: 10.6 firewall editors in the drawer
- luci-app-cortex: 10.6 WiFi page-wide AP settings
- luci-app-cortex: 10.6 Networks page and editor drawer
- luci-app-cortex: 10.6 Dashboard console, widget slots and widget drawer
- mips16: second batch; libmd, uci, rrdtool1 and pjproject go MIPS32

Changes since v2026.12.2.

## About

OpenWrt for the Nokia G-2425G (EcoNet EN7528), installed into the second firmware slot.
"""


def kind_of(c):
    return c[5].split('/')


def wireless(c):
    return '/' in c[5]


def counter(base, mbps):
    """Byte counter that grows at mbps while the page is open."""
    return int(base + (time.time() - T0) * mbps * 125000)


def rnd(seed):
    return random.Random(seed)


def lower(mac):
    return mac.lower()


# ---------------------------------------------------------------------------
# ubus fixtures
# ---------------------------------------------------------------------------

class Deny(Exception):
    pass


def uci_sections(conf, sections):
    """[(name|None, type, {opts})] -> uci get "values" map."""
    out = {}
    for i, (name, typ, opts) in enumerate(sections):
        sid = name or f'cfg{i + 1:02x}{abs(hash((conf, typ))) % 0xffff:04x}'
        out[sid] = {'.anonymous': name is None, '.type': typ, '.name': sid, '.index': i, **opts}
    return out


UCI = {
    'network': uci_sections('network', [
        ('loopback', 'interface', {'device': 'lo', 'proto': 'static', 'ipaddr': ['127.0.0.1/8']}),
        ('globals', 'globals', {'ula_prefix': 'fd00:db8:53::/48'}),
        (None, 'device', {'name': 'br-lan', 'type': 'bridge', 'ports': ['lan1', 'lan2', 'lan3', 'lan4'], 'stp': '1'}),
        ('lan', 'interface', {'device': 'br-lan', 'proto': 'static', 'ipaddr': SELF_IP, 'netmask': '255.255.255.0',
                              'gateway': GATEWAY, 'dns': [GATEWAY]}),
    ]),
    'wireless': uci_sections('wireless', [
        ('radio0', 'wifi-device', {'type': 'mac80211', 'path': 'platform/radio0', 'band': '2g', 'channel': '6', 'htmode': 'HT40', 'country': 'US'}),
        ('radio1', 'wifi-device', {'type': 'mac80211', 'path': 'platform/radio1', 'band': '5g', 'channel': '44', 'htmode': 'VHT80', 'country': 'US'}),
    ] + [(s, 'wifi-iface', {'device': r, 'network': n, 'mode': 'ap', 'ssid': ssid,
                             'encryption': 'psk2' if 'IoT' in ssid else 'sae-mixed', 'key': 'demo-not-a-real-key',
                             **({'isolate': '1'} if 'Guest' in ssid else {})})
         for s, r, _, ssid, n in WIFI]),
    'dhcp': uci_sections('dhcp', [
        (None, 'dnsmasq', {'domainneeded': '1', 'localise_queries': '1', 'rebind_protection': '1', 'local': '/lan/',
                           'domain': 'lan', 'expandhosts': '1', 'authoritative': '1', 'readethers': '1',
                           'leasefile': '/tmp/dhcp.leases', 'localservice': '1'}),
        ('lan', 'dhcp', {'interface': 'lan', 'start': '100', 'limit': '150', 'leasetime': '12h', 'dhcpv4': 'server'}),
        ('wan', 'dhcp', {'interface': 'wan', 'ignore': '1'}),
        (None, 'host', {'name': 'Home-Server', 'mac': '00:00:5E:00:53:10', 'ip': '192.168.1.10'}),
        (None, 'host', {'name': 'NAS', 'mac': '00:00:5E:00:53:11', 'ip': '192.168.1.11'}),
    ]),
    'firewall': uci_sections('firewall', [
        (None, 'defaults', {'syn_flood': '1', 'input': 'REJECT', 'output': 'ACCEPT', 'forward': 'REJECT'}),
        (None, 'zone', {'name': 'lan', 'network': ['lan'], 'input': 'ACCEPT', 'output': 'ACCEPT', 'forward': 'ACCEPT'}),
        (None, 'zone', {'name': 'wan', 'network': ['wan', 'wan6'], 'input': 'REJECT', 'output': 'ACCEPT', 'forward': 'DROP',
                        'masq': '1', 'mtu_fix': '1'}),
        (None, 'forwarding', {'src': 'lan', 'dest': 'wan'}),
        (None, 'rule', {'name': 'Allow-DHCP-Renew', 'src': 'wan', 'proto': 'udp', 'dest_port': '68', 'target': 'ACCEPT', 'family': 'ipv4'}),
        (None, 'rule', {'name': 'Allow-Ping', 'src': 'wan', 'proto': 'icmp', 'icmp_type': 'echo-request', 'family': 'ipv4', 'target': 'ACCEPT'}),
        (None, 'rule', {'name': 'Allow-IGMP', 'src': 'wan', 'proto': 'igmp', 'family': 'ipv4', 'target': 'ACCEPT'}),
        (None, 'rule', {'name': 'Block Camera WAN', 'src': 'lan', 'src_ip': '192.168.1.31', 'dest': 'wan', 'proto': 'all', 'target': 'REJECT'}),
        (None, 'redirect', {'name': 'Home Server HTTPS', 'src': 'wan', 'src_dport': '443', 'dest': 'lan',
                            'dest_ip': '192.168.1.10', 'dest_port': '443', 'proto': 'tcp', 'target': 'DNAT'}),
        (None, 'redirect', {'name': 'Game Console', 'src': 'wan', 'src_dport': '3074', 'dest': 'lan',
                            'dest_ip': '192.168.1.13', 'dest_port': '3074', 'proto': 'udp', 'target': 'DNAT'}),
    ]),
    'system': uci_sections('system', [
        (None, 'system', {'hostname': 'G-2425G', 'timezone': 'UTC', 'zonename': 'UTC', 'ttylogin': '0', 'log_size': '128'}),
        ('ntp', 'timeserver', {'enabled': '1', 'server': ['0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org',
                                                          '2.openwrt.pool.ntp.org', '3.openwrt.pool.ntp.org']}),
    ] + [(f'led_lan{i}', 'led', {'name': f'lan{i}', 'sysfs': f'mt7530-0:0{8 + i}:green:lan-{i}', 'trigger': 'netdev',
                                 'mode': 'link tx rx', 'dev': f'lan{i}'}) for i in range(1, 5)]),
    'cortex': {},
    'g2425g-voice': {},
    'nlbwmon': uci_sections('nlbwmon', [
        (None, 'nlbwmon', {'netlink_buffer_size': '524288', 'commit_interval': '24h', 'refresh_interval': '30s',
                           'database_directory': '/var/lib/nlbwmon', 'database_generations': '10',
                           'database_interval': '1', 'database_limit': '10000',
                           'protocol_database': '/usr/share/nlbwmon/protocols', 'local_network': ['lan']}),
    ]),
    'luci_statistics': uci_sections('luci_statistics', [
        ('collectd', 'statistics', {'BaseDir': '/var/run/collectd', 'Interval': '30', 'ReadThreads': '2', 'Hostname': 'G-2425G'}),
        ('collectd_rrdtool', 'statistics', {'enable': '1', 'DataDir': '/tmp/rrd', 'RRARows': '288', 'RRASingle': '1',
                                            'RRATimespans': '1hour 1day 1week 1month 1year'}),
        ('collectd_interface', 'statistics', {'enable': '1', 'Interfaces': ['br-lan', 'lan1', 'lan2', 'lan3', 'lan4']}),
    ]),
}

# read-only calls with nothing personal in them, answered by the router
PASS = {('luci', 'getFeatures'), ('luci', 'getTimezones'), ('iwinfo', 'freqlist'), ('iwinfo', 'txpowerlist'),
        ('iwinfo', 'countrylist'), ('cortex.latency', 'icons'), ('session', 'access'),
        ('cortex.clientid', 'search_devices')}
PASS_UCI = {'luci', 'uhttpd', 'rpcd', 'ucitrack'}
PASS_FILES = {'/usr/share/nlbwmon/protocols'}


def stats(seed, down, up, base=8e9):
    r = rnd(seed)
    return {'rx_bytes': counter(base * (0.4 + r.random()), up), 'tx_bytes': counter(base * (1 + r.random()), down),
            'rx_packets': 0, 'tx_packets': 0, 'rx_errors': 0, 'tx_errors': 0, 'rx_dropped': 0, 'tx_dropped': 0,
            'multicast': 0, 'collisions': 0}


def port_rate(p):
    cs = [c for c in CLIENTS if c[5] == p]
    return sum(c[7] for c in cs), sum(c[8] for c in cs)


def net_devices():
    d = {'lo': {'name': 'lo', 'up': True, 'devtype': 'ethernet', 'mtu': 65536, 'ipaddrs': [{'address': '127.0.0.1', 'netmask': '255.0.0.0'}],
                'ip6addrs': [], 'type': 772, 'stats': stats('lo', 0, 0, 1e8), 'flags': {'up': True, 'loopback': True},
                'link': {'carrier': True}},
         'eth0': {'name': 'eth0', 'up': True, 'devtype': 'ethernet', 'mtu': 1504, 'ipaddrs': [], 'ip6addrs': [], 'mac': ROUTER_MAC,
                  'type': 1, 'stats': stats('eth0', 90, 30), 'flags': {'up': True}, 'link': {'carrier': True}}}
    for p, sp in LINKS.items():
        dn, upr = port_rate(p)
        d[p] = {'name': p, 'master': 'br-lan', 'up': sp is not None, 'devtype': 'dsa', 'mtu': 1500, 'ipaddrs': [], 'ip6addrs': [],
                'mac': ROUTER_MAC, 'type': 1, 'parent': 'eth0', 'stats': stats(p, dn, upr, 4e9 if sp else 0),
                'flags': {'up': sp is not None},
                'link': {'speed': sp or -1, 'duplex': 'full' if sp else 'unknown', 'carrier': sp is not None}}
    for n, (dev, ip, vid) in NETS.items():
        d[dev] = {'name': dev, 'up': True, 'devtype': 'vlan' if vid else 'bridge', 'mtu': 1500, 'mac': ROUTER_MAC, 'type': 1,
                  'ipaddrs': [{'address': ip, 'netmask': '255.255.255.0'}], 'ip6addrs': [], 'stats': stats(dev, 60, 20),
                  'flags': {'up': True}, 'link': {'speed': 1000, 'duplex': 'full', 'carrier': True}}
        if not vid:
            d[dev].update({'bridge': True, 'ports': list(LINKS) + [w[2] for w in WIFI], 'stp': True})
    for s, r, ifn, ssid, n in WIFI:
        cs = [c for c in CLIENTS if wireless(c) and c[5] == f"{RADIO[r]['band']}/{wkey(s)}"]
        d[ifn] = {'name': ifn, 'master': 'br-lan', 'wireless': True, 'up': True, 'devtype': 'wlan', 'mtu': 1500, 'mac': ROUTER_MAC,
                  'type': 1, 'ipaddrs': [], 'ip6addrs': [], 'stats': stats(ifn, sum(c[7] for c in cs), sum(c[8] for c in cs), 2e9),
                  'flags': {'up': True}, 'link': {'carrier': True}}
    return d


def iface_dump():
    out = []
    for n, (dev, ip, vid) in NETS.items():
        out.append({'interface': n, 'up': True, 'pending': False, 'available': True, 'autostart': True, 'dynamic': False,
                    'uptime': 12 * DAY + 3600, 'l3_device': dev, 'proto': 'static', 'device': dev, 'metric': 0,
                    'ipv4-address': [{'address': ip, 'mask': 24}], 'ipv6-address': [], 'ipv6-prefix': [],
                    'ipv6-prefix-assignment': [],
                    'route': [{'target': '0.0.0.0', 'mask': 0, 'nexthop': GATEWAY, 'source': '0.0.0.0/0'}] if n == 'lan' else [],
                    'dns-server': [GATEWAY] if n == 'lan' else [], 'dns-search': [], 'neighbors': [],
                    'inactive': {'ipv4-address': [], 'ipv6-address': [], 'route': [], 'dns-server': [], 'dns-search': [], 'neighbors': []},
                    'data': {}})
    out.append({'interface': 'loopback', 'up': True, 'l3_device': 'lo', 'proto': 'static', 'device': 'lo',
                'ipv4-address': [{'address': '127.0.0.1', 'mask': 8}], 'ipv6-address': [], 'route': [], 'dns-server': [], 'data': {}})
    return {'interface': out}


def wireless_devices():
    out = {}
    for r, R in RADIO.items():
        out[r] = {'up': True, 'pending': False, 'autostart': True, 'disabled': False,
                  'config': {'type': 'mac80211', 'band': R['band'], 'channel': str(R['channel']), 'htmode': R['htmode'], 'country': 'US'},
                  'interfaces': [{'section': s, 'ifname': ifn, 'config': {'mode': 'ap', 'ssid': ssid, 'network': [n],
                                                                          'encryption': 'sae-mixed'}}
                                 for s, rr, ifn, ssid, n in WIFI if rr == r],
                  'iwinfo': {'country': 'US', 'phy': r.replace('radio', 'phy'), 'hwmodes': R['hwmodes'], 'hwmodes_text': R['hwtext'],
                             'channel': R['channel'], 'frequency': R['freq'], 'txpower': R['txpower'],
                             'htmodes': ['HT20', 'HT40'] + (['VHT20', 'VHT40', 'VHT80'] if R['band'] == '5g' else []),
                             'hardware': {'name': R['name']}}}
    return out


def wkey(section):
    """wifi section -> the key clients use in their band/key field"""
    return section.split('_')[0]


def wifi_of(ifname):
    for sec, r, ifn, ssid, n in WIFI:
        if ifn == ifname:
            return r, ssid, wkey(sec)
    raise Deny(f'unknown wifi iface {ifname}')


def iwinfo_info(ifname):
    r, ssid, n = wifi_of(ifname)
    R = RADIO[r]
    return {'phy': r.replace('radio', 'phy'), 'ssid': ssid, 'bssid': ROUTER_MAC, 'mode': 'Master', 'channel': R['channel'],
            'frequency': R['freq'], 'txpower': R['txpower'], 'quality': 70, 'quality_max': 70, 'signal': 0, 'noise': -95,
            'bitrate': 866700 if R['band'] == '5g' else 300000, 'hwmodes_text': R['hwtext'], 'htmode': R['htmode'],
            'country': 'US', 'encryption': {'enabled': True, 'wpa': [2, 3], 'authentication': ['psk', 'sae'], 'ciphers': ['ccmp']}}


def assoclist(ifname):
    r, ssid, n = wifi_of(ifname)
    band = RADIO[r]['band']
    out = []
    for c in CLIENTS:
        if c[5] != f'{band}/{n}':
            continue
        rate = (866700 if band == '5g' else 144400) if c[9] > -60 else (585000 if band == '5g' else 72200)
        out.append({'mac': c[0], 'signal': c[9], 'signal_avg': c[9], 'noise': -95, 'inactive': 40, 'connected_time': c[10],
                    'thr': rate // 2, 'authorized': True, 'authenticated': True, 'wme': True, 'mfp': True,
                    'rx': {'rate': rate, 'bytes': counter(2e8, c[8]), 'packets': 0, 'mhz': 80 if band == '5g' else 40,
                           'vht': band == '5g', 'ht': band != '5g', 'mcs': 9 if band == '5g' else 7, 'nss': 2, 'short_gi': True},
                    'tx': {'rate': rate, 'bytes': counter(9e8, c[7]), 'packets': 0, 'mhz': 80 if band == '5g' else 40,
                           'vht': band == '5g', 'ht': band != '5g', 'mcs': 9 if band == '5g' else 7, 'nss': 2, 'short_gi': True}})
    return {'results': out}


def host_hints():
    return {c[0]: {'ipaddrs': [c[6]], 'ip6addrs': [], 'name': c[1].replace(' ', '-')} for c in CLIENTS}


def leases():
    return {'dhcp_leases': [{'macaddr': c[0], 'ipaddr': c[6], 'hostname': c[1].replace(' ', '-'), 'expires': 30000 + i * 731}
                            for i, c in enumerate(CLIENTS) if c[6] not in (GATEWAY,) and not c[6].endswith(('.10', '.11'))],
            'dhcp6_leases': []}


def clientid_list():
    out = {}
    for i, c in enumerate(CLIENTS):
        mac, name, cls, vendor, os_, how, ip = c[:7]
        private = bool(int(mac[1], 16) & 2)
        out[mac] = {'name': name, 'name_source': 'dhcp' if i else 'rdns', 'fqdn': f"{name.replace(' ', '-')}.lan",
                    'vendor': vendor, 'vendor_source': 'private' if private else 'oui', 'private_mac': private, 'brand': None,
                    'class': 'network' if cls == 'router' else cls, 'os': os_, 'model': None, 'icon': cls,
                    'confidence': 80, 'services': [], 'evidence': ['dhcp', 'mdns', 'oui'] if not private else ['dhcp', 'mdns'],
                    'dev_id': None, 'dev_name': None, 'dev_vendor_id': None, 'dev_vendor': None, 'dev_match': None,
                    'ipaddr': ip, 'first_seen': NOW - 30 * DAY + i * 3000, 'last_seen': NOW - 20, 'alias': None, 'note': None}
    for mac, e in out.items():
        d = DEVICES.get(e['name'])
        if d:
            e.update({'dev_id': d[0], 'dev_name': d[1], 'dev_vendor': d[2], 'dev_match': 'family'})
    out['00:00:5E:00:53:13']['model'] = 'Game console'
    out['00:00:5E:00:53:20']['services'] = ['_googlecast._tcp', '_airplay._tcp']
    out['00:00:5E:00:53:30']['services'] = ['_googlecast._tcp']
    for mac, name, ip, cls in OFFLINE:
        out[mac] = {'name': name, 'name_source': 'dhcp', 'vendor': 'Dell', 'vendor_source': 'oui', 'private_mac': False,
                    'class': cls, 'icon': cls, 'os': 'Linux', 'confidence': 60, 'services': [], 'evidence': ['dhcp', 'oui'],
                    'dev_id': None, 'ipaddr': ip, 'first_seen': NOW - 20 * DAY, 'last_seen': NOW - 2 * DAY, 'alias': None, 'note': None}
    return {'clients': out, 'running': True}


def fdb():
    raw = b''
    for c in CLIENTS:
        if wireless(c):
            r = 'radio0' if c[5].startswith('2g') else 'radio1'
            port = next(PORT_NO[ifn] for sec, rr, ifn, ssid, n in WIFI if rr == r and wkey(sec) == c[5].split('/')[1])
        else:
            port = PORT_NO[c[5]]
        mac = bytes(int(x, 16) for x in c[0].split(':'))
        raw += mac + struct.pack('<BBIB3x', port & 0xff, 0, 300, port >> 8)
    return base64.b64encode(raw).decode()


def nlbw_by_mac():
    rows = []
    for i, c in enumerate(CLIENTS):
        r = rnd(c[0])
        rows.append([lower(c[0]), 40 + int(r.random() * 900), counter(c[7] * 4e9 + 1e7, c[7]), 0,
                     counter(c[8] * 4e9 + 1e6, c[8]), 0])
    return {'columns': ['mac', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts'], 'data': rows}


APPS = [('TCP', 443, 0.55), ('UDP', 443, 0.25), ('TCP', 80, 0.05), ('UDP', 53, 0.01), ('TCP', 22, 0.02), ('UDP', 123, 0.001),
        ('UDP', 5353, 0.004), ('TCP', 445, 0.06), ('UDP', 3074, 0.04), ('TCP', 5228, 0.01)]


def nlbw_download():
    rows = []
    for c in CLIENTS:
        r = rnd('app' + c[0])
        tot_rx, tot_tx = c[7] * 4e9 + 1e7, c[8] * 4e9 + 1e6
        for proto, port, share in APPS:
            if port == 3074 and c[2] != 'console' or port == 445 and c[2] not in ('server', 'desktop', 'laptop'):
                continue
            k = share * (0.5 + r.random())
            rows.append([proto, port, lower(c[0]), int(5 + r.random() * 300), int(tot_rx * k), 0, int(tot_tx * k), 0])
    rows.sort(key=lambda x: -x[4])
    return {'columns': ['proto', 'port', 'mac', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts'], 'data': rows}


def traffic_curve(t, seed):
    """Download/upload (bytes/s) at unix time t: a daily shape plus bursts."""
    h = (t % DAY) / 3600
    day = 0.25 + 0.75 * max(0, math.sin((h - 7) / 16 * math.pi)) ** 1.5
    r = rnd(f'{seed}{t // 120}')
    burst = 1 + (6 * r.random() if r.random() > 0.93 else 0)
    down = (8 + 70 * day * (0.6 + 0.8 * r.random())) * burst
    up = (1.5 + 12 * day * (0.5 + r.random())) * (1 + (burst - 1) * 0.3)
    return down * 125000, up * 125000


def rrd_fetch(argv):
    # fetch FILE CF -s START -r RES
    path, cf = argv[1], argv[2]
    if cf != 'AVERAGE':
        return {'code': 1, 'stderr': 'ERROR: the RRD does not contain an RRA matching the chosen CF\n'}
    spans = {'-1h': 3600, '-1d': DAY, '-1w': 7 * DAY, '-30d': 30 * DAY}
    start, res = spans.get(argv[argv.index('-s') + 1], 3600), int(argv[argv.index('-r') + 1])
    dev = re.search(r'interface-([^/]+)/', path)
    dev = dev.group(1) if dev else 'x'
    scale = 1.0
    if dev in LINKS:
        dn, upr = port_rate(dev)
        scale = 0 if LINKS[dev] is None else max(0.02, (dn + upr) / 90)
    elif dev.startswith('phy'):
        scale = 0.25
    t0 = (NOW - start) // res * res
    lines = ['timestamp    rx                tx', '']
    for t in range(t0 + res, NOW // res * res + 1, res):
        d, u = traffic_curve(t, dev)
        # br-lan: rx is what clients upload, tx what they download
        lines.append(f'{t}:  {u * scale:.10e}  {d * scale:.10e}')
    return {'code': 0, 'stdout': '\n'.join(lines) + '\n'}


def latency_target(tid, name, host, base, jit, addr):
    r = rnd(tid)
    spark = [[NOW - (60 - i) * 60, round(base + r.gauss(0, jit) + (6 if r.random() > 0.96 else 0), 1), 0] for i in range(60)]
    vals = [p[1] for p in spark]
    return {'id': tid, 'name': name, 'host': host, 'enabled': True, 'method': 'auto', 'address': addr, 'probe': 'icmp',
            'error': None, 'current': vals[-1], 'avg': round(sum(vals) / len(vals), 1), 'min': min(vals), 'max': max(vals),
            'jitter': round(jit, 1), 'loss': 0, 'samples': 60, 'last': NOW - 10, 'spark': spark,
            'icon': {'state': 'ok', 'mtime': NOW - DAY, 'type': 'ico', 'stale': False}}


LAT = [('google', 'Google', 'google.com', 14.2, 0.8, None),
       ('microsoft', 'Microsoft', 'microsoft.com', 22.5, 1.1, None),
       ('cloudflare', 'Cloudflare', 'cloudflare.com', 6.1, 0.4, None)]


def latency_status():
    return {'running': True, 'enabled': True, 'interval': 60, 'updated': NOW - 10, 'max': 6,
            'defaults': [{'id': t[0], 'name': t[1], 'host': t[2], 'enabled': True, 'method': 'auto'} for t in LAT],
            'targets': [latency_target(*t) for t in LAT]}


def latency_history(args):
    t = next((x for x in LAT if x[0] == args.get('target')), LAT[0])
    r = rnd('h' + t[0])
    return {'target': t[0], 'range': '24h', 'step': 300,
            'points': [[NOW - (288 - i) * 300, round(t[3] + r.gauss(0, t[4]) + 2 * math.sin(i / 40), 1), 0] for i in range(288)]}


SPEED_SERVER = {'id': '1', 'name': 'Frankfurt', 'sponsor': 'Example Networks', 'country': 'Germany', 'cc': 'DE', 'distance': 12}


def speed_history(args):
    r = rnd('st')
    out = []
    for i in range(int(args.get('limit') or 20) or 20):
        out.append({'id': f'demo-{i}', 'time': NOW - 5400 - i * DAY // 2, 'trigger': 'schedule' if i % 2 else 'manual',
                    'down': round(470 + r.random() * 40, 1), 'up': round(300 + r.random() * 30, 1), 'latency': 4 + i % 3,
                    'jitter': 0.6, 'server': SPEED_SERVER, 'iface': 'br-lan', 'gateway': GATEWAY, 'src': SELF_IP, 'streams': 4,
                    'bytes': {'down': 6e8, 'up': 4e8}, 'error': None})
    return {'results': out[:int(args.get('limit') or 20) or 20]}


def speed_status():
    """A test in its upload phase: drawn without pressing anything."""
    el = time.time() - T0
    r = rnd('live')
    down = [round(380 + 110 * (1 - math.exp(-i / 5)) + r.gauss(0, 12), 1) for i in range(40)]
    up = [round(250 + 60 * (1 - math.exp(-i / 4)) + r.gauss(0, 8), 1) for i in range(min(28, 14 + int(el)))]
    return {'state': 'running', 'phase': 'upload', 'progress': 0.78, 'mbps': up[-1], 'down': 487.3, 'up': None,
            'latency': 4, 'jitter': 0.6, 'server': SPEED_SERVER, 'iface': 'br-lan', 'gateway': GATEWAY,
            'live': {'down': down, 'up': up}, 'started': NOW - 12}


def update_status():
    return {'installed': {'release': RELEASE_INSTALLED, 'flavour': 'release', 'revision': 'r38665+32'},
            'latest': {'tag': RELEASE_LATEST, 'name': f'OpenWrt for the Nokia G-2425G {RELEASE_LATEST}',
                       'published': '2026-12-02T06:00:00Z',
                       'html_url': f'https://github.com/dtechterminal/g2425g-openwrt-port/releases/tag/{RELEASE_LATEST}',
                       'size': 10905600, 'body': CHANGELOG},
            'compare': 'upgrade', 'available': True, 'dismissed': None, 'last_check': NOW - 1800, 'last_attempt': NOW - 1800,
            'error': None, 'checking': False, 'progress': None,
            'settings': {'enabled': True, 'auto_install': False, 'time': '03:00'}, 'cron': {'minute': 6, 'hour': 3},
            'auto_allowed': True}


def voice_status():
    acc = {'id': 'sip0', 'enabled': '1', 'registrar': 'sip.example.net', 'registrar_port': '5060', 'proxy': '', 'proxy_port': '',
           'outbound_proxy': '', 'outbound_proxy_port': '', 'domain': 'sip.example.net', 'user': 'home',
           'auth_user': 'home', 'display_name': 'Home', 'transport': 'udp', 'expiry': '3600', 'codec': ['alaw', 'ulaw'],
           'dtmf_mode': 'rfc4733', 'line': 'line0', 'source': 'manual', 'instance': '1', 'password_set': True, 'sources': {},
           'errors': [], 'registration': {'state': 'registered', 'server': 'sip.example.net', 'expires': 3100}}
    return {'voice': {'installed': True, 'enabled': True, 'config_source': 'generated', 'region': 'us', 'sip_port': '5060',
                      'rtp_start': '10000', 'rtp_end': '10200', 'generated': True,
                      'asterisk': {'installed': True, 'enabled': True, 'running': True, 'uses_generated': True}},
            'cwmp': {'installed': True, 'mode': 'off', 'allow_firmware_download': False, 'voice_only_mgmt': False,
                     'datamodel': 'igd', 'interface': 'wan',
                     'acs': {'discovery': 'manual', 'host': None, 'scheme': None, 'username_set': False, 'password_set': False,
                             'periodic_enable': True, 'periodic_interval': 3600, 'verify_tls': True, 'dhcp_host': None},
                     'connreq': {'port': 7547, 'username_set': False, 'password_set': False, 'lan_source': ''},
                     'identity': {'source': 'ri'}, 'running': False, 'firewall': False, 'last_inform': None,
                     'last_provisioning': None, 'rejected': 0, 'last_rejected': None},
            'accounts': [acc],
            'lines': [{'enabled': '1', 'callerid_name': 'Home', 'callerid_number': '', 'outgoing_account': 'sip0',
                       'hardware_dtmf': '0', 'hotline': '', 'id': 'line0', 'device': 'EN75XX/0', 'hook': 'on-hook', 'state': 'idle'}],
            'service': {'installed': True, 'enabled': True, 'running': True, 'state': 'running', 'detail': None,
                        'since': NOW - 3 * DAY, 'firmware_missing': [], 'line_device': True, 'lan_ip': SELF_IP, 'wan_ip': None,
                        'warnings': []},
            'softphone': {'configured': False, 'enabled': False}}


def fxs_status():
    return {'installed': True, 'enabled': True, 'boot': True, 'mode': 'voice', 'dt': {'pcm': 'okay', 'csi': 'okay', 'dxs': 'okay'},
            'reset_gpios': False, 'firmware': ['DXS_BBD_IBB12.bin', 'DXS_FW.bin'], 'firmware_missing': [],
            'modules': {m: True for m in ('en75xx-lec', 'en75xx-pcm', 'en75xx-voice', 'en75xx-isi-spi', 'drv_tapi_dxs', 'en75xx-slic-dxs')},
            'devices': ['en75xx-fxs0'], 'bound': {'pcm': True, 'csi': True, 'slic': True, 'dxs': True},
            'last': {'mode': 'voice', 'result': 'passed', 'time': NOW - 3 * DAY, 'rom': 'HW 0xc FW 0x2000000', 'fw': 'HW 0xc FW 0x2010100',
                     'line': 'en75xx-dxs-fxs dxs-fxs: registered PEF32001 as /dev/en75xx-fxs0 on PCM channel 0'},
            'asterisk': True, 'asterisk_running': True}


def client_history(args):
    c = next((x for x in CLIENTS if x[0] == str(args.get('mac', '')).upper()), CLIENTS[5])
    step, n = (60, 60) if args.get('range') == '1h' else (300, 288)
    r = rnd('ch' + c[0])
    rx = [int(c[7] * 125000 * step * max(0.05, 0.6 + r.gauss(0, 0.5))) for _ in range(n)]
    tx = [int(c[8] * 125000 * step * max(0.05, 0.6 + r.gauss(0, 0.5))) for _ in range(n)]
    return {'mac': c[0], 'range': args.get('range'), 'step': step, 'start': NOW - n * step, 'rx': rx, 'tx': tx, 'span': step}


def board():
    return {'kernel': '6.18.66', 'hostname': 'G-2425G', 'system': 'EcoNet-EN75xx', 'model': 'Nokia G-2425G',
            'board_name': 'nokia,g-2425g', 'rootfs_type': 'squashfs',
            'release': {'distribution': 'OpenWrt', 'version': 'SNAPSHOT', 'revision': 'r38665+32', 'target': 'econet/en7528',
                        'description': f'OpenWrt {RELEASE_INSTALLED}', 'builddate': str(NOW - 2 * DAY)}}


def sysinfo():
    return {'localtime': int(time.time()), 'unixtime': int(time.time()), 'uptime': 12 * DAY + 3600 + int(time.time() - T0),
            'load': [9830, 7208, 6553], 'memory': {'total': 237084672, 'free': 92274688, 'shared': 8396800, 'buffered': 0,
                                                   'available': 118489088, 'cached': 61865984},
            'root': {'total': 8372, 'free': 7400, 'used': 972, 'avail': 6900}, 'tmp': {'total': 115764, 'free': 104000, 'used': 11764},
            'swap': {'total': 0, 'free': 0}}


def file_read(args):
    p = args.get('path', '')
    if p == '/sys/class/net/br-lan/brforward':
        return {'data': fdb()}
    m = re.fullmatch(r'/sys/class/net/br-lan/brif/([^/]+)/port_no', p)
    if m and m.group(1) in PORT_NO:
        return {'data': f'0x{PORT_NO[m.group(1)]:x}\n'}
    raise Deny('file read ' + p)


def file_list(args):
    p = args.get('path', '')
    if p == '/sys/class/net/br-lan/brif':
        return {'entries': [{'name': n, 'type': 'directory'} for n in PORT_NO]}
    if p.startswith('/sys/class/net/br-lan.'):
        return {'entries': []}
    raise Deny('file list ' + p)


def log_lines():
    out = []
    t = NOW - 23 * 3600
    for i, (dev, up) in enumerate([('lan3', True), ('lan3', False), ('lan4', False), ('lan4', True), ('lan2', False), ('lan2', True)]):
        tt = t + i * 9000
        out.append((tt, f"daemon.notice netifd: Network device '{dev}' link is {'up' if up else 'down'}"))
    for c in CLIENTS:
        if wireless(c):
            r = 'phy0-ap0' if c[5].startswith('2g') else 'phy1-ap0'
            tt = NOW - c[10]
            out.append((tt, f'daemon.info hostapd: {r}: STA {lower(c[0])} IEEE 802.11: associated'))
            out.append((tt + 1, f'daemon.notice hostapd: {r}: AP-STA-CONNECTED {lower(c[0])} auth_alg=sae'))
            out.append((tt + 2, f"daemon.info dnsmasq-dhcp[1]: DHCPACK(br-lan) {c[6]} {lower(c[0])} {c[1].replace(' ', '-')}"))
    out.sort()
    return '\n'.join(time.strftime('%a %b %e %H:%M:%S %Y ', time.localtime(tt)) + s for tt, s in out) + '\n'


def exec_cmd(cmd, argv):
    if cmd.endswith('/nlbw') and argv[:1] == ['-c']:
        return {'code': 0, 'stdout': json.dumps(nlbw_by_mac())}
    if cmd.endswith('/rrdtool') and argv[:1] == ['fetch']:
        return rrd_fetch(argv)
    raise Deny('exec ' + cmd)


def cgi_exec(argv):
    """fs.exec_direct: (body, content-type) or Deny."""
    cmd, args = argv[0], argv[1:]
    if cmd == '/usr/libexec/nlbwmon-action' and args[:1] == ['periods']:
        return json.dumps({'periods': []}), 'application/json'
    if cmd == '/usr/libexec/nlbwmon-action' and args[:1] == ['download']:
        return json.dumps(nlbw_download()), 'application/json'
    if cmd in ('/sbin/logread', '/usr/sbin/logread') and not args:
        return log_lines(), 'text/plain'
    raise Deny('cgi-exec ' + cmd)


def fixture(obj, method, args):
    """Synthetic answer, PASS to send to the router, or Deny."""
    key = (obj, method)
    if key in PASS:
        return PASS
    if obj == 'uci' and method == 'get':
        c = args.get('config')
        if c in PASS_UCI:
            return PASS
        if c in UCI:
            return {'values': UCI[c]}
        raise Deny('uci get ' + str(c))
    if obj == 'uci' and method == 'changes':
        return {'changes': {}}
    if obj == 'file' and method == 'read':
        if args.get('path') in PASS_FILES:
            return PASS
        return file_read(args)
    if obj == 'file' and method == 'list':
        return file_list(args)
    if obj == 'file' and method == 'exec':
        return exec_cmd(args.get('command', ''), args.get('params') or [])
    table = {
        ('system', 'board'): board, ('system', 'info'): sysinfo,
        ('network.interface', 'dump'): iface_dump,
        ('network.device', 'status'): lambda: {'type': 'bridge', 'up': True, 'carrier': True, 'speed': '1000F',
                                               'macaddr': lower(ROUTER_MAC), 'statistics': stats(args.get('name', 'x'), 92, 31)},
        ('luci-rpc', 'getNetworkDevices'): net_devices, ('luci-rpc', 'getWirelessDevices'): wireless_devices,
        ('luci-rpc', 'getHostHints'): host_hints, ('luci-rpc', 'getDHCPLeases'): leases,
        ('luci', 'getBuiltinEthernetPorts'): lambda: {'result': [{'role': 'lan', 'device': f'lan{i}'} for i in range(1, 5)]},
        ('iwinfo', 'info'): lambda: iwinfo_info(args.get('device')),
        ('iwinfo', 'assoclist'): lambda: assoclist(args.get('device')),
        ('cortex.clientid', 'list'): clientid_list,
        ('cortex.clientid', 'get_settings'): lambda: {'device_icons': True},
        ('cortex.clientid', 'history'): lambda: client_history(args),
        ('cortex.clientid', 'refresh'): lambda: {'ok': True},
        ('g2425g.slot', 'status'): lambda: {'available': True, 'state': 'committed',
                                            'record': {'commit': 1, 'next_active': 1, 'image0_is_valid': 1, 'image1_is_valid': 1,
                                                       'boot_fail_num': 0, 'active': 1, 'records_match': True},
                                            'deadman': {'armed': False, 'now': NOW, 'window': 600, 'remaining': None}},
        ('cortex.speedtest', 'status'): speed_status, ('cortex.speedtest', 'history'): lambda: speed_history(args),
        ('cortex.speedtest', 'get_schedule'): lambda: {'enabled': True, 'day': -1, 'time': '04:30', 'hour': 4, 'minute': 30},
        ('cortex.latency', 'status'): latency_status, ('cortex.latency', 'history'): lambda: latency_history(args),
        ('cortex.update', 'status'): update_status, ('cortex.update', 'check'): update_status,
        ('cortex.voice', 'status'): voice_status, ('cortex.hw', 'fxs'): fxs_status,
        ('cortex.hw', 'offload'): lambda: {'software': True, 'hardware': False, 'flows': {'total': 412, 'software': 398, 'hardware': 0}},
        ('cortex.hw', 'gpon'): lambda: {'installed': False}, ('cortex.gpon', 'status'): lambda: {'available': False},
        ('cortex.brand', 'logo'): lambda: {'file': None},
    }
    if key in table:
        return table[key]()
    raise Deny(f'{obj}.{method}')


# ---------------------------------------------------------------------------
# Privacy check
# ---------------------------------------------------------------------------

COLLECT_JS = """() => {
    const shown = [document.title, document.body.innerText];
    const attrs = [];
    for (const e of document.querySelectorAll('*')) {
        for (const a of e.attributes) attrs.push(a.value);
        if ('value' in e && typeof e.value === 'string') shown.push(e.value);
    }
    return [shown.join('\\n'), attrs.join('\\n')];
}"""


PUBLIC_REPO = 'dtechterminal/g2425g-openwrt-port'
IP4 = re.compile(r'(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])')
IP_OK = {'127.0.0.1', '0.0.0.0', '255.255.255.0', '255.255.255.255', '255.0.0.0'}
# 8+ digits with optional + and separators, checked on visible text only
# (asset URLs carry ?v= timestamps); dates are allowed
PHONE = re.compile(r'(?<![\w.:/=-])\+?\(?\d[\d ()-]{5,}\d(?![\w.:])')
DATE = re.compile(r'\d{4}-\d\d-\d\d')
PORTS = re.compile(r'\d{4,5}-\d{4,5}')


class Privacy:
    def __init__(self, path):
        d = json.loads(Path(path).read_text())
        generic = {g.lower() for g in d.get('generic', [])}
        self.pats = []
        for mac in d.get('macs', []):
            hexes = mac.replace(':', '').replace('-', '')
            self.pats.append(re.compile('[:-]?'.join(hexes[i:i + 2] for i in range(0, 12, 2)), re.I))
        for ip in d.get('ips', []):
            self.pats.append(re.compile(r'(?<![\w.:])' + re.escape(ip) + r'(?![\w:]|\.\d)', re.I))
        for s in d.get('names', []) + d.get('ssids', []) + d.get('other', []) + [d.get('hostname', ''), d.get('domain', '')]:
            if s and s.lower() not in generic and len(s) >= 3:
                self.pats.append(re.compile(r'(?<![\w-])' + re.escape(s) + r'(?![\w-])', re.I))
        self.count = len(self.pats)

    def hits(self, text, shown=None):
        """text: everything on the page; shown: visible text and form values."""
        # links to this project's public repository name its GitHub owner
        text = text.replace(PUBLIC_REPO, '')
        found = {p.pattern for p in self.pats if p.search(text)}
        for ip in IP4.findall(text):
            if not ip.startswith('192.168.1.') and ip not in IP_OK:
                found.add('ipv4 outside 192.168.1.0/24')
        for run in PHONE.findall(text if shown is None else shown):
            if len(re.sub(r'\D', '', run)) >= 8 and not DATE.match(run) and not PORTS.fullmatch(run.strip()):
                found.add('phone-number-like digits')
        return sorted(found)


# ---------------------------------------------------------------------------
# Browser
# ---------------------------------------------------------------------------

SIZES = {'desktop': {'width': 1440, 'height': 900}, 'phone': {'width': 412, 'height': 915}}
FIRST = CLIENTS[5][0]  # the client whose drawer is opened

# name: (path, phone too, setup steps)
SHOTS = {
    'login': ('', True),
    'dashboard': ('admin/dashboard', True),
    'clients': ('admin/clients', True),
    'client-drawer': (f'admin/clients#client={FIRST}', True),
    'icon-picker': (f'admin/clients#client={FIRST}', False),
    'devices': ('admin/devices', False),
    'ports': ('admin/ports', False),
    'topology': ('admin/topology', True),
    'insights': ('admin/insights', False),
    'overview': ('admin/settings/overview', False),
    'wifi': ('admin/settings/wifi', False),
    'networks': ('admin/settings/networks', False),
    'security': ('admin/settings/security', False),
    'zones': ('admin/settings/policy/zones', False),
    'policies': ('admin/settings/policy/policies', False),
    'phone': ('admin/settings/phone', False),
    'firmware': ('admin/settings/system#firmware', True),
    'update-popup': ('admin/dashboard', True),
}

INIT_JS = """(() => {
  const fix = () => document.querySelectorAll('meta[name="cx-remote"]').forEach((m) => m.setAttribute('content', %(ip)s));
  document.addEventListener('DOMContentLoaded', fix);
  new MutationObserver(fix).observe(document, { childList: true, subtree: true });
  try {
    if (!%(popup)s) {
      sessionStorage.setItem('cortex.update.popup', %(tag)s);
      sessionStorage.setItem('cortex.update.popup.checked', '1');
    }
    sessionStorage.setItem('cortex.seen', JSON.stringify(%(seen)s));
    localStorage.removeItem('cortex.mode');
  } catch (e) {}
})();"""


def capture(a):
    import support
    from playwright.sync_api import sync_playwright

    priv = Privacy(a.real_ids)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    shots = [s for s in (a.shots.split(',') if a.shots else SHOTS)]
    log = {'denied': [], 'passed': 0, 'blocked_hosts': set(), 'checks': {}, 'images': 0, 'broken': {}}
    seen = {mac: {'name': name, 'ip': ip, 'kind': kind} for mac, name, ip, kind in OFFLINE}
    print(f'privacy patterns: {priv.count}', flush=True)

    def guard_passthrough(text, what):
        h = priv.hits(text)
        if h:
            raise SystemExit(f'real identifier in router response {what}: {len(h)} pattern(s); fix PASS')

    def ubus_route(route):
        req = route.request
        if req.method != 'POST':
            return route.continue_()
        body = json.loads(req.post_data or 'null')
        calls = body if isinstance(body, list) else [body]
        answers, passthrough = [], []
        for c in calls:
            if c.get('method') == 'list':
                passthrough.append(c); answers.append(None); continue
            p = c.get('params') or []
            if c.get('method') != 'call' or len(p) != 4:
                log['denied'].append(str(c.get('method'))); answers.append({'jsonrpc': '2.0', 'id': c.get('id'), 'result': [6]}); continue
            try:
                r = fixture(p[1], p[2], p[3] or {})
            except Deny as e:
                log['denied'].append(str(e)); answers.append({'jsonrpc': '2.0', 'id': c.get('id'), 'result': [6]}); continue
            if r is PASS:
                passthrough.append(c); answers.append(None)
            else:
                answers.append({'jsonrpc': '2.0', 'id': c.get('id'), 'result': [0, r]})
        if passthrough:
            resp = route.fetch(post_data=json.dumps(passthrough))
            text = resp.text()
            guard_passthrough(text, [str((c.get('params') or [None, c.get('method')])[1:3]) for c in passthrough])
            got = json.loads(text)
            got = got if isinstance(got, list) else [got]
            byid = {g.get('id'): g for g in got}
            log['passed'] += len(passthrough)
            answers = [x if x is not None else byid.get(c.get('id'), {'jsonrpc': '2.0', 'id': c.get('id'), 'result': [6]})
                       for x, c in zip(answers, calls)]
        payload = answers if isinstance(body, list) else answers[0]
        route.fulfill(status=200, content_type='application/json', body=json.dumps(payload))

    def cgi_route(route):
        req = route.request
        if req.method != 'POST':
            return route.abort()
        form = urllib.parse.parse_qs(req.post_data or '')
        try:
            body, ctype = cgi_exec(shlex.split(form.get('command', [''])[0]))
        except (Deny, IndexError) as e:
            log['denied'].append(str(e))
            return route.fulfill(status=403, body='denied')
        route.fulfill(status=200, content_type=ctype, body=body)

    def other_route(route):
        req = route.request
        u = urllib.parse.urlsplit(req.url)
        if u.hostname in IMAGE_HOSTS and req.method == 'GET' and req.resource_type == 'image':
            log['images'] += 1
            return route.continue_()
        if u.hostname != HOST:
            log['blocked_hosts'].add(u.hostname)
            return route.abort()
        if req.method not in ('GET', 'HEAD'):
            log['denied'].append(f'{req.method} {u.path}')
            return route.abort()
        return route.continue_()

    def settle(pg, ms):
        try:
            pg.wait_for_load_state('networkidle', timeout=15000)
        except Exception:
            pass
        pg.wait_for_timeout(ms)

    def images_ready(pg, name):
        try:
            pg.wait_for_function('[...document.images].every((i) => i.complete)', timeout=30000)
        except Exception:
            pass
        pg.wait_for_timeout(600)
        broken = pg.evaluate("[...document.images].filter((i) => i.isConnected && i.offsetParent && "
                             "(!i.complete || !i.naturalWidth)).map((i) => i.src.split('/').pop())")
        if broken:
            log['broken'][name] = broken
            print(f'   {name}: {len(broken)} image(s) not loaded', flush=True)

    def check(pg, name):
        pg.evaluate("ip => document.querySelectorAll('meta[name=\"cx-remote\"]').forEach((m) => m.setAttribute('content', ip))", BROWSER_IP)
        shown, attrs = pg.evaluate(COLLECT_JS)
        h = priv.hits(shown + '\n' + attrs, shown)
        log['checks'][name] = len(h)
        if h:
            # details (with the matched text) go next to the private list, never to --out
            detail = Path(a.real_ids).with_name('privacy-fail-detail.txt')
            with detail.open('a') as f:
                for label, text in (('shown', shown), ('attr', attrs)):
                    for pat in priv.pats:
                        for m in pat.finditer(text.replace(PUBLIC_REPO, '')):
                            f.write(f'{name} {label} listed: ...{text[max(0, m.start() - 80):m.end() + 40]!r}\n')
                    for ip in IP4.findall(text):
                        if not ip.startswith('192.168.1.') and ip not in IP_OK:
                            f.write(f'{name} {label} ipv4: {ip}\n')
            os.chmod(detail, 0o600)
            kinds = sorted({'listed identifier' if '(' in x or '\\' in x else x for x in h})
            (out / 'privacy-fail.txt').write_text(f'{name}: {len(h)} pattern(s) matched: {kinds}\n')
            raise SystemExit(f'PRIVACY CHECK FAILED on {name}: {kinds}')

    with support.router_batch(), support.router_session() as sid, sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for size in a.sizes.split(','):
                for mode in a.modes.split(','):
                    for name in shots:
                        path, phone_too = SHOTS[name]
                        if size == 'phone' and not phone_too:
                            continue
                        ctx = browser.new_context(viewport=SIZES[size], device_scale_factor=2, color_scheme=mode,
                                                  is_mobile=size == 'phone', has_touch=size == 'phone')
                        if name != 'login':
                            ctx.add_cookies([{'name': 'sysauth_http', 'value': sid, 'domain': HOST, 'path': '/'}])
                        ctx.add_init_script(INIT_JS % {'popup': 'true' if name == 'update-popup' else 'false',
                                                       'tag': json.dumps(RELEASE_LATEST), 'seen': json.dumps(seen),
                                                       'ip': json.dumps(BROWSER_IP)})
                        ctx.route('**/*', other_route)
                        ctx.route('**/ubus/**', ubus_route)
                        ctx.route(re.compile(r'/cgi-bin/cgi-[a-z]+'), cgi_route)
                        pg = ctx.new_page()
                        errors = []
                        pg.on('pageerror', lambda e: errors.append(str(e)))
                        pg.goto(f'{ROUTER}/cgi-bin/luci/{path}', wait_until='domcontentloaded', timeout=60000)
                        settle(pg, 3500)
                        if name in ('clients', 'client-drawer', 'icon-picker', 'devices', 'ports'):
                            pg.wait_for_timeout(13000)  # second nlbwmon reading -> per-client rates
                        if name == 'icon-picker':
                            pg.locator('.u-icon-edit').first.click()
                            pg.wait_for_function("(() => { const g = document.querySelector('.u-icon-picker .u-icon-grid');"
                                                 " return g && g.children.length && !g.closest('[inert]'); })()", timeout=20000)
                            pg.locator('.u-icon-picker input[type=search]').fill('macbook')
                            pg.wait_for_timeout(3000)
                        if name == 'update-popup':
                            try:
                                pg.wait_for_selector('.u-upd-modal', timeout=15000)
                            except Exception:
                                print('update-popup: no popup, skipped', flush=True)
                                ctx.close()
                                continue
                            pg.wait_for_timeout(800)
                        if name == 'login':
                            pg.mouse.move(0, 0)
                        images_ready(pg, f'{name}-{size}-{mode}')
                        check(pg, f'{name}-{size}-{mode}')
                        f = out / f"{name}{'-phone' if size == 'phone' else ''}-{mode}.png"
                        pg.screenshot(path=str(f))
                        print(f'{f.name}: ok, page errors {len(errors)}', flush=True)
                        for e in errors[:3]:
                            print('   ', e[:200])
                        ctx.close()
        finally:
            browser.close()
    log['blocked_hosts'] = sorted(log['blocked_hosts'])
    log['denied'] = sorted(set(log['denied']))
    (out / 'run.json').write_text(json.dumps(log, indent=1))
    print('denied:', log['denied'])
    print('blocked hosts:', log['blocked_hosts'])
    print('passed to router:', log['passed'], 'checks:', len(log['checks']), 'all clean')
    print('ui.com images loaded:', log['images'], 'not loaded:', {k: len(v) for k, v in log['broken'].items()})


# README set (the rest of SHOTS stay in the capture for review)
EXPORT = ['dashboard', 'client-drawer', 'icon-picker', 'topology', 'ports', 'insights', 'wifi', 'zones', 'phone',
          'update-popup', 'dashboard-phone', 'client-drawer-phone', 'update-popup-phone']


def export(a):
    from PIL import Image
    try:
        import imagequant
    except ImportError:
        imagequant = None
    src, dst = Path(a.src), Path(a.dst)
    dst.mkdir(parents=True, exist_ok=True)
    names = a.names.split(',') if a.names else EXPORT
    total = 0
    for n in names:
        for mode in ('light', 'dark'):
            f = src / f'{n}-{mode}.png'
            if not f.exists():
                continue
            im = Image.open(f).convert('RGB')
            if a.scale != 1:
                im = im.resize((round(im.width * a.scale), round(im.height * a.scale)), Image.LANCZOS)
            colours = a.colours
            while True:
                if imagequant:
                    q = imagequant.quantize_pil_image(im, dithering_level=0.6, max_quality=95, min_quality=40, max_colors=colours)
                else:
                    q = im.quantize(colors=colours, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
                o = dst / f.name
                q.save(o, optimize=True)
                if o.stat().st_size <= a.max_kb * 1024 or colours <= 32:
                    break
                colours //= 2
            total += o.stat().st_size
            print(f'{o.name}: {o.stat().st_size // 1024} KB ({colours} colours, {q.width}x{q.height})')
    print(f'total {total / 1048576:.2f} MB')


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = ap.add_subparsers(dest='cmd', required=True)
    c = sub.add_parser('capture')
    c.add_argument('--real-ids', required=True, help='scratch JSON with the real identifiers (never in the repo)')
    c.add_argument('--out', required=True)
    c.add_argument('--shots', default='')
    c.add_argument('--sizes', default='desktop,phone')
    c.add_argument('--modes', default='light,dark')
    e = sub.add_parser('export')
    e.add_argument('--src', required=True)
    e.add_argument('--dst', required=True)
    e.add_argument('--names', default='')
    e.add_argument('--scale', type=float, default=1.0)
    e.add_argument('--colours', type=int, default=256)
    e.add_argument('--max-kb', type=int, default=400)
    a = ap.parse_args()
    (capture if a.cmd == 'capture' else export)(a)


if __name__ == '__main__':
    main()
