# Every other page next to UniFi Network 11.2

Looked at on 2027-01-02 at 2200 x 1307, dark, by eye and by measuring boxes, type
and colours. The dashboard and Insights > Flows are in dashboard.md. Nothing of
UniFi's code, icons, fonts or pictures is in ours, and nothing of the console or
the router that were looked at.

## What all pages share

| Part | UniFi | Ours before | Data |
|---|---|---|---|
| Rail | Icons start 12 px below the bar, every 44 px | The first touches the bar (2 px) | - |
| Filter column | 252 px wide at 12 px; labels and check boxes 8 px in; 28 px a row; text 8 px after the box; the count beside the name: "Online (31)" | 246 px; 4 px in; text 16 px after the box; the count at the far right | - |
| Filters | Only what exists. A choice nobody can make is not there | Rows that can never apply: Pending Adoption, Bulk Update Management, PoE, STP, Install Date | - |
| Long filter (vendors) | A box with a search, "Selected (0)", Select All | A plain list | yes |
| Links under the filters | Follow the last filter | Stand at the bottom of the window | - |
| Table head | 13 px, semibold, white; the sorted one blue, no arrow | Grey, medium weight; arrow | - |
| Table row | 33 px, 13 px | 33 px, 13 px | - |
| Pages of a list | Two 26 px arrows, "1-31 of 31", a box of 74 px; nothing for a short list on most pages | "Previous", "Next" and a box of 345 px, always | - |
| Side panel | 400 px, title 13 px semibold, tabs 32 px, cards without an edge | The same | - |
| Settings | Cards 1330 px wide; type 13 px; columns on a fixed grid | 1120 px; columns by content | - |
| Settings menu | 66 px from the top, the version follows the list | 58 px; the version at the bottom | - |

## Page by page

| Page | UniFi | Ours before | Data |
|---|---|---|---|
| Clients | Sorted by Activity. Online ticked at the start, Blocked, Offline. Connection, Groups, Access Points, WiFi Broadcasts, VLANs, Vendors, Device Type. Columns: picture 25 px, Name, Vendor, Connection (blue), Network, WiFi, Experience, Technology, Channel, IP Address, Activity, Download (blue, arrow), Upload (violet, arrow), Total Usage, Internet Usage, Uptime, Tx Rate | Online and offline mixed, unsorted. Small grey line icon. No Blocked, no Tx Rate; rates without colour; an empty Groups with a dead link; sliders that are off | All but Groups (UniFi's own idea). One usage figure: what nlbwmon counted |
| Client panel | Picture 64 px, model and MAC, channel; Open Observability; Signal, Standard, Live Throughput over a live plot; one list of facts. Insights: experience bar, performance, sessions, flows. Settings: name, note, IP, actions, Block, Remove | A small icon; two columns cut off; facts folded away. Insights shows raw log lines | Signal and rate live; no history of signal per client |
| Clients > Observability | Names, timeline, client/device/site charts | A list and one chart | Traffic per client; no packet counters per client |
| Clients > IP Table | Name, Hostname, Local DNS, Status, IP, MAC, Lease Type, Expiration | No such tab; fixed addresses only in Settings | yes |
| Topology | Pictures, 11 px names, thin lines, dashed for WiFi; filters for clients by band, VLAN, WiFi, vendor; time machine | 13 px type with a second line; labels that do not apply (STP Priority) | yes, but no past states |
| Devices | Name first, Type in words, Status white, 24h Usage, Download, Upload, Experience; only filters that apply | Type is an icon; no traffic; six filters that can never apply; a notice | yes (collectd) |
| Device panel | Ports, clients with their port, facts, WAN, radios | Ports, facts; no clients | yes |
| Ports | In Use ticked. Port block without a number, Connection with picture (blue), connected MAC and IP, Native VLAN, profile; Time Machine | STP, PoE "Unavailable", Anomaly always empty; no MAC and IP | No PoE, no STP state |
| Radios | Table: band, channel, width, power, clients, signal, 24h, interference, airtime, retries, uplink, model, MIMO | The rail opens Settings > WiFi; no such page | Band, channel, width, power, clients, signal, interference and airtime (Channel AI), retries of the clients, streams (nl80211) |
| Channel AI | Channels as a bar per access point | Settings > WiFi > Channel AI | yes |
| Insights > Activity | Plot over the whole width; table with app pictures, "All Traffic" first, blue and violet; ranges act on both | Times as bare hours; grey figures; an accounting period beside the range | Apps without a time range: nlbwmon keeps days |
| Logs | 24 px rows that fill the page, scroll on; events in words; severity; filter by event and client | 25 a page; raw daemon lines and program names ("dispatcher.uc") | yes, needs words for the common lines |
| Settings > Overview | WiFi, Networks, Internet, VPN Server, Content Filter, Network Lists | No Internet card on a router that passes its line on; no Content Filter | yes |
| Settings > WiFi | List, Channel Plan, speeds, more | The same; the plan is smaller, its text is cut | No mesh, no speed limit per WiFi |
| Settings > Networks | List, posture, mDNS, IGMP, lists, switch | The same; rows of fixed "off" settings | No RADIUS, no 802.1X |
| Settings > Internet | List, ports as blocks, assignment, WAN mode, one line each | Passthrough first, list below; long texts; narrow tables | yes |
| Settings > VPN | Cards at the left: server, client, site-to-site | Tabs | yes; also Tailscale and AmneziaWG |
| Settings > CyberSecure | Cards at the left; short rows | One long page with paragraphs | No intrusion prevention, no region blocking |
| Policy Engine > Zones | Picture, zones, matrix, policies over the whole width; Allow Return is blue | The same at half the width; Allow Return is amber | No hit counts |
| Policy Engine > Objects | Object manager | List and a box "Compared with UniFi" | No such layer in OpenWrt |
| Policy Engine > Policy Table, Routing Table | Search, filters, table over the whole width | Half the width; the last column is cut; "unreachable/32" | yes |
| Settings > Updates | Two tables, one line each | The same, with four lines of small text | yes |
| Settings > Management | Memory as two blocks; form 256 px + 336 px | Bars; the same form | yes |

## Done, and where ours stays different

**Clients** (`view/cortex/clients.js`, `cortex/clientlist.js`, `clientpanel.js`,
`clientset.js`, `observe.js`). Same tabs, filters, columns and panel. Ours: a
blocked client that is still on the network counts as Online too, as it is.
- 24h Usage: what the router counted of a client since a day ago, or since its last start (the tooltip says since when, and that it can be too low with hardware NAT). Kept for 64 clients; who is not among them has "-". The total of the accounting period is a column to add.
- WiFi Experience, Performance and Session Time reach back 24 hours, or to the last start: the collector asks the kernel once a minute and keeps slots of 5 minutes in memory, 2.3 KB (4 bytes a slot on the routers: about half) per WiFi client, 64 at most. The signal is drawn from 0 (-100 dBm) to 100 (-50 dBm); the tooltip has the dBm. Session Time counts radios, as there is one access point. A week and a month would go on the USB drive.
- "Moved to" is read from the log: a client that comes to another radio while it is on one, or within 10 s. Why it moved, nobody says.
Left out, with what each would take:
- Groups, and changing several at once: a place for groups on the router.

**Topology** (`view/cortex/topology.js`, `cortex/wans.js`). Same tree, colours,
filters, cards. A client opens its panel here. Ours:
- "Event Timeline" and not "Time Machine": the router keeps the events of a day, not past maps (that takes a record of who was where).
- An hour is 60 px on the timeline, not 600: a day's few events are in view at once.
- Ports and Radios puts them between router and clients, as the map had it before; off at first.
- Infrastructure shows the processor's load, not percent, and no power: the router measures neither.
- Create Group, Add Device and STP are gone: nothing on the router stands behind them.

**Devices** (`view/cortex/devices.js`, `cortex/devicepanel.js`, `deviceset.js`).
This router, and the routers, switches and access points it sees. Its panel
opens here and on Topology; the Settings tab and the charts load when asked
for. Ours:
- Sort by Topology orders by where a device hangs; else the router comes first.
- The history shows ports and clients of the log since the last start, not who changed a setting: the router does not write that down.
- No power, no PoE, no install date, no bulk update: one router, which measures no power.
- Network Override, Flow Control, LED, Set Replacement Device and Locate are gone: they were switched off for good.

**Ports** (`view/cortex/ports.js`, `cortex/portpanel.js`, `pastlog.js`). The
fibre's socket has a line too (`wans.sockets()`). Ours:
- Anomaly: 0 is a link as it should be, 100 the worst. Ours is made of two things the router counts: damaged packets and lost links of the last 24 hours, kept per hour in memory. UniFi adds loops, broadcasts and the path; our switch driver tells nobody apart from `ethtool -S` how many broadcasts came in, and the bridge runs no STP.
- The switch counts damaged packets as `rx_crc_errors` only. LuCI's list of devices has `rx_errors`, which stays 0, so Errors reads the collector's count.
- Left out: STP, PoE, Profile, Client Authentication, Uptime, Clear Last Seen Device and Reset Stats. The router has no PoE; the others take a look at the bridge's STP state (it is off), or a place to keep them.
- The name and state of a port, PoE and link speed are not inputs: nothing on the router can change them from here yet.
- Search stands where UniFi picks a device: there is one.

**Radios** (`view/cortex/radios.js`), UniFi's AirView. Its own entry in the
rail. A radio opens the router's panel on its settings; Channel AI is the
second tab where it is installed. Ours:
- Avg. Interference is Channel AI's measurement; without it there is none.
- Left out: Roaming (one router), the small Channel Plan in the filters (a link to the one on Settings > WiFi) and the filter Wired/Meshed.
- MIMO is the streams the driver names (nl80211, `cortex.hw radios`), no more than the antennas in use. UniFi has the WiFi generation in the panel of an access point only, on the line of each radio; here it is the last column as well. It is the newest standard that the chip has for its band and that is switched on (`data.radioGen()`): a WiFi 6 radio set to VHT80 says WiFi 5.
- Avg. Airtime, Avg. Interference and Avg. TX Retries are means of 24 hours, kept in memory in slots of 5 minutes. A radio opens with Key Metrics: airtime now, and over the day airtime, other networks, retries, packets and devices. The transmit power is that of now: nobody keeps its history.

**Insights > Activity** (`view/cortex/insights.js`; Flows is the dashboard's
branch). Anchor by Clients lists the clients and the table shows their
applications; by Applications the other way round, as in UniFi. Picked clients
have a chart of their own (up to 8 added up). Ours:
- Applications by the Hour is ours: the connections of each application in each of the last 24 hours. UniFi's table has bytes per application; here hardware NAT leaves none per connection, so the table stays with the ports nlbwmon knows.
- The table covers the accounting period, the chart its range: nlbwmon books a month, not each hour. A USB drive adds 7 and 30 days. Sums of any range take a record of each application per hour.
- An application is known by its port here, so most are HTTPS and QUIC.
- Protocol and Vendor filters, the download and the hidden columns are extra.

**Logs** (`view/cortex/logs.js`, `cortex/logevents.js`, `logwords.js`). Each
line of the system log is an event: a category, what happened and to whom.
Filters by event and client, Similarity Grouping. Ours:
- "Technical" stands where UniFi has Audit: lines nobody has words for yet, as the program wrote them. Errors among them show under General too. Audit takes a record of who changed what: rpcd and uci tell nobody who called, so it takes a hook in rpcd's login session and a table in the store.
- Time connected, data used and signal are not in the router's log lines.
- Push Notification Settings and Export to SIEM Server are gone: the first had nothing behind it. "Send to a Log Server" leads to the setting OpenWrt has.
- Links to the plain logs, the ones saved on the flash and a download are extra.

**Settings > Overview, WiFi, Networks** (`view/cortex/set/overview.js`,
`wifi.js`, `networks.js`; their tables `cortex/settables.js`,
`cortex/wancells.js`). One grid of columns from card to card, every area of
UniFi's Overview. Ours:
- The uptime of a connection is the time since it came up, not a share of the month: that takes a record of each interruption in the store.
- "Interface" of a VPN server is "All": WireGuard listens on every connection.
- The one content filter is Ad Blocking, for every network; no Safe Search.
- No mesh and no speed limit per WiFi.
- Default Security Posture, IGMP Snooping and STP (Networks) and Flow Control (Internet) are real switches. They wait for Apply, and say before that who loses what. Not yet tried on a router: STP and Flow Control.
- Gateway mDNS Proxy has Off and Custom; no Auto, so it runs only between networks somebody picked. The firmware's `mdns-repeater` does it (5 KB in the image, one small process while it is on, IPv4 only), and its start script makes the firewall rule. Where the router does not have it, the page does not show it. No Service Scope: the program passes on everything or nothing; choosing services takes `mdns-gate`, which keeps a ucode process in memory. Not yet tried on a router.
- Left out, and what each would take:

| UniFi has | Needs |
|---|---|
| RSTP | `ustp` in the image (22 KB packed), one more process, a test with a loop of cables |
| Jumbo Frames | Not on the Nokia: its Ethernet driver has buffers of 2048 bytes. The size up to what a router can is in the router's own settings (Devices) |
| 802.1X on ports, RADIUS | hostapd for wired ports, a RADIUS server (`freeradius3`, several MB) or one elsewhere |
| Rogue DHCP Detection, DHCP Guarding | A program that asks for other DHCP servers now and then. Blocking them is not possible: the switch passes LAN traffic on by itself |
| DHCP Relay | dnsmasq in the image can do it (`config relay`); a page for it and a test with a second server |
| Static IPv6 of a network | netifd can (`ip6addr`); fields and checks for it |
- On a phone every settings page has a bar with its name and the menu, which used to lie over the page.

**Settings > Internet** (`view/cortex/set/internet.js`, `cortex/sockets.js`).
The connections first, then Gateway Ports as the panel of the router draws
them, WAN Mode, Flow Control and the speed test as rows. Ours:
- Bridge mode, Passthrough and the WiFi repeater have a box of their own; UniFi has none of them.
- Flow Control is one switch for all sockets; beside it stands on how many it is in use.
- No SLA per connection, no dynamic failover by load: cortex-multiwan pings its targets.

**Settings > VPN** (`view/cortex/set/vpn.js`, cards: `set.cards()`). The kinds of
VPN as cards at the left, each with what it is for. Ours:
- Tailscale and AmneziaWG are cards too; UniFi has neither.
- Site Magic and One-Click VPN are gone: they need the maker's cloud.

**Settings > CyberSecure** (`view/cortex/set/cybersecure.js`). Encrypted DNS,
Content Filter and Traffic Logging as cards. Ours:
- The domains to block and to allow are lists on the page; the block lists themselves stay in LuCI's page of adblock-fast.
- Traffic Logging sets what Flows records, at once, as the Flows page does.

**Policy Engine > Zones** (`view/cortex/set/zones.js`, `cortex/fw.js`). The whole
width; Allow Return is blue; a search over the policies. Ours:
- The default policy of a pair can be changed under the matrix.
- No order of the zones and no "Manage" for several at once.

- Where only answers may pass there are two lines, as in UniFi: one that allows them (fw4 does that before any policy) and one that refuses the rest.

**Updates** (`view/cortex/set/updates.js`). Two tables of one line each, the
firmware and Cortex, with the hour beside "Daily". What an update does and keeps
is folded below. Ours: one hour for both, and the daily look for releases.

**Management** (`view/cortex/set/management.js`). One page, in UniFi's order:
memory and flash as two vessels, the form, Backup Files, Advanced, Controls.
TR-069 has a tab. Old links to the other tabs land on their section. Left out:
- Automatic Backups: needs a place that is not the router's own flash (a USB
  drive), a job, and a number of files to keep. A backup holds passwords.
- "Recent Peak" of the memory: collectd's history has it, at a request more.

**Policy Table, Routing Table** (`view/cortex/set/policytable.js`,
`routing.js`, `cortex/sidefilter.js`). One filter column for both, with a
search and a list for each facet; the page is new without losing it. Ours:
- View Hits is ours, and off at first: how often each policy matched since the firewall was loaded, read from the kernel only then.
- "Policy Based" are routes in a table of their own (phone, several Internet connections), with the number of the table.
- A route that refuses (the unused part of a provider's IPv6 prefix) is there too, in words.
- On a phone the filters are folded and the drawing is gone.

**Objects** (`view/cortex/set/objects.js`, `cortex/netlists.js`). A list with an
editor in the side panel; UniFi has the editor as a page. "No Internet", always
or at set times, makes a policy of its own. Ours:
- What is running ends when a block begins: switched on, by the clock, or when a
  device joins the object. Only connections that the rule refuses, IPv4 and IPv6.
  The same for Block on a client and for every other policy that refuses. Before,
  only Block ended anything, and then all connections of the device.

Left out of these pages, and what each would take:

| UniFi has | Needs |
|---|---|
| Region Blocking | `banip` with `gawk` and `libreadline` in the image (about 0.4 MB), and the address lists of the countries in memory |
| Intrusion Prevention | Snort 3: about 8 MB of flash and more memory than these routers have; all traffic past hardware NAT |
| Honeypot | A small program that listens on an unused address and writes to the log |
| Block Page | A web server that answers for every blocked name; HTTPS pages would show a certificate error all the same |
| BGP, OSPF | `bird2` or FRR (1 to 5 MB), one or more processes, pages for them |
| Objects: local quarantine | A rule for each pair of zones. Devices on one network reach each other through the switch, past the firewall |
| Objects: apps, domains, regions | Names of apps are known by port and DNS only; domains take dnsmasq's nft sets (`dnsmasq-full`); regions the lists of region blocking |
| Objects: route over a chosen connection or VPN | A rule of cortex-multiwan with the object as its source; it takes addresses, not devices |
| Objects: speed limit and priority for a device | `tc` classes for each device; hardware NAT has to be off for them |
| Hits and Last Hit of a policy | fw4 counts hits already, so an rpcd method can read them. The last hit takes a look at the counters now and then |

## Ours without a counterpart

**USB** (`view/cortex/set/storage.js`): one line for each device and drive, the
actions as links at its end; on a phone each row is a card (`u-fold` in
`set.css`, for every table that needs it). **Phone**: the port's hardware comes
when the phone service has answered, not before, so nothing moves.

The others follow the same pattern: the state is the first row of the form,
what a row means stands behind its "i" (`Form.tips` in `cortex/set.js`), a
coloured strip comes only when something is wrong, and long advice is folded.

- **Phone**: service, accounts and line fit one screen; the calls and the web
  phone's settings have a tab.
- **TR-069** (Management; Phone links to it): all of it on one page, with the
  port for the provider, the identity and "Inform Now". The last session in words. A
  firmware that was answered as done and not done counts as ignored.
- **Web Phone**: in the sidebar below Phone, where a router has a phone port.
  The usual causes open by themselves when the check finds something.
- **Fibre**: registered or not, the power both ways, temperature and laser; the
  rest is under "Fibre hardware details".
- **Tailscale**: its devices come before its settings. **AmneziaWG**: one table.
- **Setup assistant**: already has the look of UniFi's; only names of pages
  that are gone were wrong in it.

## UniFi's without one of ours

High Availability, Matter, UniFi Endpoint, Integrations, Automations, Admins,
Roaming, Groups: nothing on the router stands behind them.
