# Working on luci-cortex

Instructions for anyone, human or AI agent, who changes this repository.
luci-cortex is the Cortex web UI for OpenWrt routers:
- `luci-app-cortex` holds the LuCI JavaScript views, shared JS modules and
  rpcd ucode backends.
- `luci-theme-cortex` is the theme.
- The `cortex-*` service packages (speed test, latency, Channel AI,
  multi-WAN, NAS, client id, Tailscale, AmneziaWG, IKEv2, updates, reports) and
  `cortex-common` (shared ucode helpers) complete the feed.

The firmware's shared source,
[DTTOS-wrt-main](https://github.com/dtechterminal/DTTOS-wrt-main), pins this
feed by commit in `configs/feeds.conf`. The phone, TR-069 and fibre
services live there, and its `AGENTS.md` has the router-side rules.

## 1. Single source of truth

Every fact lives in one place: a list, a default, a limit, a path, a port,
a label, a regex or a helper. Everything else reads it from there. Do not
type it out a second time, in JS, ucode, shell, CSS or UI text.

### Where facts live

| Kind of fact | Its one home |
|---|---|
| Shared UI facts and helpers: band names, IPv4/IPv6/MAC/hostname checks, CIDR maths, tailnet and private ranges, formatters (`fmtBytes`, `fmtRate`, `ago`, `fmtMs`, `fmtCount`, `fmtCallDur`, `fmtDateTime`, `linkSpeed`), signal tiers, the ranges' lengths (`SPAN`), fibre state, `pon0`, network names (`netLabel`) and what a port or device of the kernel is called on a page (`DEVICES`: `portLabel`, `devName`, `wayName`, `plainText`; no page shows `lan1` or `pppoe-wan`), repo URL, `chip`, `store`, `svgEl` | `htdocs/luci-static/resources/cortex/data.js` (import nothing heavier than baseclass/rpc/poll/uci into it) |
| What the lists and side panels share: the address of a client's panel (`clientUrl()`), shares and load averages (`fmtShare()`, `fmtLoad()`): `cortex/data.js`. Online, Offline, Blocked and the filters: `cortex/clientlist.js`. The connections to the Internet, their names and sockets: `cortex/wans.js`; the picture of a socket, the block of them with its legend and who is at the other end: `cortex/sockets.js`. The Download and Upload series and a device's bytes in 24 hours: `cortex/chart.js` (`UPDOWN`, `day()`). A client's 24 hours: the collector adds them up as it samples (`cortex.clientid.history` `day()`), `data.clientDay()` reads them, and `data.usageCell()` shows such a figure in every list. What collectd wrote down: `cortex/rrd.js`, also for a page without a chart. The system log in words: `cortex/logwords.js` (clients), `cortex/logevents.js` (the rest, its categories and levels), and a page's part of it: `cortex/pastlog.js` | those modules; guard rules in `rules.d/pages.tsv` |
| The tables that Settings > Overview shares with the page of their own (WiFi networks, networks with their addresses and DHCP pool, Network Lists): `cortex/settables.js`, that of the VPN servers: `cortex/wg.js` `serverTable()`, the widths of their columns: `set.W`; what a table of Internet connections says about one (provider with logo, addresses, latency, peak use) and the few answers it needs for that (`ask`): `cortex/wancells.js`; the cards at the left of VPN and CyberSecure: `set.cards()`; multicast snooping: `set.putSnooping()`; does a port use pause frames: `data.pausing()`; the filter column beside a table (Policy Table, Routing Table): `cortex/sidefilter.js`; the pages of a long list: `cui.pagerNode()`; several values as chips: `set.few()`; the schedule of a policy: `fw.sched()`; objects, their kinds, members and the policy that keeps one from the Internet: `cortex/netlists.js`; a setting that is only shown: `set.row()`, `set.radio()`, `set.check()` | those modules; guard rules in `rules.d/pages.tsv` |
| How a page shows text: strings are shown as written, links have a known scheme | `cortex/dom.js`; `'require cortex.dom as dom'`, `'require cortex.e as E'`, `'require cortex.modal as ui'` instead of LuCI's own (rule `names-as-text`) |
| Databases: which stores there are, their tables, limits, clean-up and repair, and all SQL | `packages/cortex-store/src/store.c` (module `cortex.store`). Others call `open`, `add`, `find`, `total`, `groups`; no SQL anywhere else (rule `store`). A table only grows, by columns at its end, or every router loses that history: `tests/ssot/rules.d/store.tables` has the released columns. Its tests build it with `packages/cortex-store/tests/build.sh`, and so do those of its users |
| Settings rules: protocol lists (`WAN_PROTO`, `VPN_PROTO`, `EDITABLE_PROTO`, `PROTO_LABEL`), WAN zone, zone name limit, DHCP defaults and options (`dhcpOpt()`, `putDhcpOpt()`), VLAN/MTU bounds, admin password minimum, WiFi security names and sets (`SEC_NAME`, `PERSONAL_SEC`, `OPEN_ENC`), `Form` | `cortex/set.js` |
| A service's choices, defaults and limits | that service's ucode module, e.g. `cortex-multiwan/files/lib/cortex/multiwan.uc` or `cortex-latency/.../latency.uc`, sent to the UI in its rpcd `status` |
| Helpers several ucode packages share: `router_seed`, `spread`, `parse_time`, crontab helpers, `quote` (a text as a word of a shell command), the room left free on the flash (`flash_room`), public resolvers, probe targets | `packages/cortex-common/files/lib/cortex/common.uc` (`import * as common from 'cortex.common'`, plus `+cortex-common` in `DEPENDS`) |
| Facts the router owns: voice codecs, providers, regions, phone number rules, TR-069 modes and limits, fibre status | the firmware (`g2425g-voice` `voice.uc`, `cortex.gpon`), sent in `cortex.voice status` (`catalog`, `cwmp`) and `cortex.gpon status` |
| Where data is kept: settings in uci; what is measured over time in `cortex.store` (long histories on the person's USB drive, a few rows on the flash); what was learned about the devices in one JSON file, written whole once a day; the charts' data only at a planned restart. All of them leave the settings their room (`flash_room`) | `store.c` (`DEFS`), `cortex-clientid/files/lib/cortex/clientid/state.uc` (`PERSIST`). What a service holds back for a day it saves from `/usr/libexec/cortex-keep/<name>`, before a restart or an upgrade |
| Flows: when a connection began (`start`, or `before`: nobody saw it, it was open by then), its direction, the country and name of its far side, the filters and their counts | the recorder, `packages/cortex-flowd/src/cortex-flowd.c`, sent through `cortex.flows`; the page (`cortex/flows.js`) only shows them. Names, networks and zones of both sides: `root/usr/share/ucode/cortex/flows.uc`, for the lists and the news alike |
| Applications: their names, kinds and the key of each icon | `cortex/applications.json`, read by the recorder and by `cortex/apps.js`, which gives every page the icon (`icon()`), or the picture of a protocol (`kind()`). The icons: `cortex/appicons.svg`, made by `tools/gen-appicons.py`; licences in `appicons-licence.txt`. Test: `tests/data/apps.js` |
| How many connections each application had in the last 24 hours, also while only blocked ones are recorded, and in each hour | `cortex-flowd.c` (`app_sums`), `cortex.flows apps` and `app_hours`, drawn by `cortex/apphours.js`. Connections, not bytes: hardware NAT and nlbwmon leave no bytes per connection |
| The charts' data over a planned restart and an update (collectd, latency) | `root/usr/libexec/cortex-keep/charts` writes it once, `/etc/init.d/cortex-charts` brings it back. Never in between. Test: `tests/keepcharts` |
| The history of Flows on a USB drive: who may write to it (the person, in Settings > USB), sizes, how often, what happens when the drive fails | `root/usr/share/ucode/cortex/flowhistory.uc`; the service `cortex-flow-history` runs it, every access to the drive in a child process. Its words for the pages, and the names of what Flows records with the call that changes it (`MODE`, `MODE_NOTE`, `setMode()`): `cortex/flowdrive.js`. Test: `tests/flows/history.uc` |
| What is kept with it for a month: the latency points, each client's hours, the interfaces' hours (collectd), the daily totals of clients and applications (nlbwmon) | `root/usr/share/ucode/cortex/charthistory.uc`, run by the same service once an hour. Which longer ranges a page may offer: `cortex.common` `drive_ranges()`. Test: `tests/charthistory` |
| How much went through each Internet line, by the day (and by the hour for the last two): what counts, the wait for the right time, how often it is written | `root/usr/share/ucode/cortex/lineusage.uc`, read once a minute by `cortex-live`, written by `/usr/libexec/cortex-keep/lines` and every six hours. Pages ask `cortex.wan usage`. Whether the router can count a device at all: `cortex.hwnat` `missed()`. Test: `tests/lines` |
| News of the open pages: the ubus object `cortex.live`, its topics (`TOPICS`) and the event `cortex.changed` that daemons send | `packages/luci-app-cortex/root/usr/sbin/cortex-live`; `tests/ssot/rules.d/live.sh` checks the senders and `cortex/net.js`. A tab has one stream |
| What changes all the time (live rates, totals), sent only to the pages that show it: the feeds | `cortex-live` (`FEEDS`), which opens an object per page (`cortex.live.page.<id>`); a page asks with `net.feed(name, fn)`. What only some may read comes here and never on `cortex.live`, whose news everybody hears: each feed names the right it needs. Flows is one of them: the recorder itself says what is new |
| A service that tells the open pages that something changed | `cortex-common` `cortex.news` (`news('<topic>')`), from a shell script `ubus send cortex.changed`; the topic stands in `cortex-live` `TOPICS` |
| How a page stays new: on news and feeds, with a timer only for a router without the stream | `data.follow()`, `net.next()` for a job's steps, and `cortex/renew.js` `page()` for a settings page (it draws the state again and leaves forms alone); every other timer stands with its reason in `tests/ssot/rules.d/timers.list` |
| The WiFi generations, their names and colours, that of a client and of a radio: `WIFI_GEN`, `genName()`, `wifiGen()`, `radioGen()`; "2x2": `fmtMimo()`. How many streams a radio has: its driver, through `cortex.hw radios` and `hw.mimo()`, never a list of models. Airtime: Channel AI's samples | `cortex/data.js`, `cortex-hw.uc`, `cortex-chanai` |
| A WiFi client's last 24 hours: signal, retries, which radio for how long (slots of 5 minutes, in memory) | `cortex-clientid` `cortex.clientid.air`, sent by `cortex.clientid air`; drawn by `cortex/air.js`. What its log lines say, and when it moved to another radio: `cortex/logwords.js` `tell()` |
| How often a policy matched (the counter fw4 gives each rule, since the firewall was loaded) | `/usr/libexec/cortex-policyhits`, run only when somebody switches View Hits on in the Policy Table. Test: `tests/block` |
| A day in slots of 5 minutes, in memory | `cortex-common` `cortex.day`; those who keep one say only what a slot holds |
| A radio's last 24 hours: airtime, its own and with others | `cortex-chanai` (`day_ring()`, `day_of()`), sent by `cortex.chanai day`, its mean in `status`. Clients, packets, retries: `cortex.clientid.air`, sent by `cortex.clientid radio`. Drawn by `cortex/radiostats.js` |
| A port's last 24 hours: damaged packets (the switch counts them as `rx_crc_errors` only), lost links, and the anomaly score made of them | `cortex-clientid` `cortex.clientid.links`, sent by `cortex.clientid links`; its words: `LEVELS` in `view/cortex/ports.js` |
| Live traffic per device: which counter counts what, and how sure it is | `packages/luci-app-cortex/root/usr/share/ucode/cortex/activity.uc`; what hardware NAT counts per router: `cortex-common` `cortex.hwnat` |
| The first page: the router's address, the sign-in and the logo lead to the dashboard, the first entry of the menu. LuCI's own overview opens from its links only | `root/usr/share/ucode/luci/controller/cortex/home.uc`, for every theme; menu entry `zz-cortex-home.json`. Test: `tests/home` |
| Which open connections end when a rule of the firewall begins to refuse them (Clients > Block, an object's "No Internet", any policy), also by the clock. Each ends by itself, and with it its flow in hardware NAT; the PPE is never reloaded | `root/usr/share/ucode/cortex/refused.uc` says which, `cortex.conntrack` `end()` ends them, `/usr/libexec/cortex-block` and its service say when. Test: `tests/block` |
| Theme colours | the tokens in `luci-theme-cortex/.../cascade.css`; JS and app CSS use `var(--u-...)` |
| The router's country, its default (saved, else the browser's time zone), the one field for it and the tone region's | `cortex/country.js`, `cortex/tones.js` (the firmware: `voice.uc` `COUNTRY_UCI`, `94-g2425g-country`) |
| A radio's transmit power: High, Medium and Low (saved as the choice, `txpower_choice`, worked out from what the radio may use now), what counts as far too weak, how a missing calibration shows. A number in `txpower` is one that a person typed: it wins, and nothing changes it | `root/usr/share/ucode/cortex/wifipower.uc` (`cortex.wifi status`); `cortex-txpower` keeps Medium and Low, and runs only for them; the pages: `cortex/radio.js` |
| WireGuard and IKEv2 IPv6 address plan | `root/usr/share/cortex/ip6plan.sh` (shell), `cortex/wg.js` and `cortex.ikev2`, checked against each other |
| The IKEv2 VPN: paths, ports, ciphers, kinds of devices, what a profile asks for, whether anybody can reach the router (`shared`, `server`) | `packages/cortex-ikev2/files/lib/cortex/ikev2.uc`, sent in `cortex.ikev2 status`. Keys and certificates: `src/ikev2-keys.c`; the router never keeps the key of a device. A removed device's certificate goes at once (`forget()`). The firmware has strongSwan and the kernel's part (`ikev2-charon`, `kmod-ikev2`); without them the page says so. Test: `packages/cortex-ikev2/tests/run.sh`, with `STRONGSWAN=<prefix>` also the whole tunnel, strongSwan to strongSwan |
| Site-to-site tunnels with IPsec: the choices, defaults (AES-128 with SHA-256 for the data: what the crypto chip does fastest) and limits, what is wrong with one, why it does not connect, what strongSwan gets | `packages/cortex-ikev2/files/lib/cortex/ipsec.uc`, sent in `cortex.ikev2 status` (`ipsec`, `sites`); the sentences and what a form stages: `cortex/ipsec.js`. The routes, and this router's own address in them: `ikev2.uc` `routes()`, which follow when a network goes. The pre-shared keys are files (`ikev2.uc` `KEYDIR`), written by `cortex.ikev2 key` and never read back. Test: `packages/cortex-ikev2/tests/sites.sh` |
| Encrypted USB drives: paths, limits of names and passwords, which drives may be erased, when the router opens one by itself, what its own key is | `packages/cortex-crypt/files/lib/cortex/crypt.uc`, sent in `cortex.crypt status`; the sentences: `cortex/cryptdrive.js`. Cipher, sectors and key derivation: the firmware's `packages/cryptdrive/src/cryptdrive.c`; without it the page has nothing of this. A password goes through pipes only. Test: `packages/cortex-crypt/tests/run.sh` (with `CRYPTDRIVE=<program>` also real drives in files), `tests/pages/crypt.mjs` |
| The USB port: which uses there are and the drivers each needs, what a plugged-in device is and offers, its one use, and what is switched off | `packages/cortex-usb/files/lib/cortex/usb.uc`, sent in `cortex.usb status`; the sentences: `cortex/usbport.js`. One device has one use; only a hub with several devices has several. The name of the USB internet device (`usbwan`) is given there too. Test: `packages/cortex-usb/tests/run.sh`, `tests/pages/usb.mjs` |
| Work that a page begins and waits for: one at a time, in the background, what the page sent goes through a pipe | `cortex-common` `cortex.job`; the page's side: `cortex/job.js` |

The guard rules are the complete index:
`packages/luci-app-cortex/tests/ssot/rules.tsv` and `rules.d/*.tsv`.
Column 2 of each rule says where its fact lives. Read them before adding a
constant.

### Fallbacks for older routers and packages

This feed ships separately from the firmware, and packages can be installed
one at a time. When the UI reads a value from a router or service that may
not send it yet:

- Keep one named fallback in the module that reads it, for example
  `FALLBACK` in `cortex/voice.js`, `cortex/latency.js` and
  `cortex/speedtest.js`, or `LIMITS_OLD` in `cortex/multiwan.js`.
- Merge the router's answer over the fallback. Fill in only the fields the
  router did not send.
- Add a host test that checks the fallback against the backend's value
  (see `cortex-latency/tests/test.uc` and `cortex-multiwan/tests/test.uc`),
  and list the file as the rule's allowed owner.

### The guard: `tests/ssot/run.sh`

The guard itself is `ci/ssot.sh` in DTTOS-wrt-main, shared by all DTTOS
repositories. Set `DTTOS_MAIN` to a checkout of it (default: beside this one).

- Each rule is one line, separated by TABs:
  1. the pattern (ERE)
  2. where the fact lives
  3. the files allowed to hold it (path suffixes, `,` or `|`)
  4. the scope: empty or `ui` for the UI's `.js`/`.ut`, `all` for
     everything the packages install, or path globs
  5. a sample copy

  An empty column followed by a filled one is written `-`.
- Put new rules in `rules.d/<topic>.tsv`, so parallel branches never edit
  the same file. Planted copies go in `rules.d/<topic>.plant`, one per line;
  each must be caught.
- Equality checks for copies that must stay go in `rules.d/<topic>.sh`.
- `rules.d/rpcd.sh`: an rpcd plugin never waits for an object that rpcd itself
  serves (`uci`, `luci-rpc`, every `cortex.*` of a plugin): rpcd answers one
  call at a time, so it would wait for itself. `ubus.defer()`, or the file.
- CI runs the guard on every push and pull request.

### Copies that are still duplicated on purpose

- `cortex-hw.uc` reads the `ri` factory record and `/proc/mtd`, and names
  the PPE switch files and FXS driver paths. The firmware owns these facts.
  They are duplicated there too and must be changed together, with a test
  on a router (see the firmware `AGENTS.md`).
- `cortex-isp` (Cloudflare) and the firmware's IMS ISP lookup (Team Cymru)
  are separate lookups, on purpose (owner, 2026-12-08). One case of `cortex-isp`
  asks Team Cymru too (owner, 2027-01-02): a line that is passed on to another
  router, which Cloudflare cannot name, as it names the one who asks. Only the
  first 32 bits of its IPv6 prefix are sent, over DNS, under the same setting,
  and 40 where nobody is known for those, never more (`isp.uc` `PART_BITS`).

Owner decisions of 2026-12-08, now one value each:
- Latency is good up to `latency.js` GOOD (50 ms); the dashboard health bar
  uses it too.
- VPN means `set.VPN_PROTO`. GRE and VXLAN are tunnels, not VPNs.
- Link speeds read "1 GbE", "2.5 GbE", "100 Mbps" (`data.js` linkSpeed()).

## 2. Tests

Run these before every commit, from the top of the repo:

```sh
H=<openwrt>/staging_dir/hostpkg
export UCODE=$H/bin/ucode UCODE_HOST=$H LD_LIBRARY_PATH=$H/lib TMPDIR=<a scratch dir you own>
for t in block brand wifipower checking country reset vlan wan ssot data flows theme net voice vpn health charthistory keepcharts pagereports hw relay live pages home setup; do sh packages/luci-app-cortex/tests/$t/run.sh || echo "FAIL $t"; done
for t in packages/cortex-*/tests/run.sh; do sh "$t" || echo "FAIL $t"; done
```

- `pages` opens the pages in Chromium with made-up routers
  (`tests/pages/routers.mjs`); it needs `LUCI_WWW` (luci-base's `htdocs`) and
  is skipped without a browser. One page by hand:
  `node tests/pages/look.mjs mt41p admin/clients out.png`.
- `home` needs the same and the rest of LuCI's source around `LUCI_WWW`. It runs LuCI's
  own dispatcher, and again with the other routers' patches (`DTTOS_MAIN`).
- `cortex-update` also needs `FWTOOL`. The setup and some data tests need
  `node`.
- `flows` also opens the Flows page in Chromium (`tests/flows/browser.sh` says
  what that needs; without it, it is skipped and says so). With
  `CORTEX_ROOT=<unpacked packages>` it tests the built packages.
- Syntax-check every changed view or module. LuCI JS files are not plain
  modules, so use:

  ```sh
  node -e 'const fs=require("fs");for(const f of process.argv.slice(1))new Function(fs.readFileSync(f,"utf8"))' FILES
  ```

- Browser tests with fake RPC replies must block every host except
  127.0.0.1, so a faked call can never reach a real router.
- Compare the visible text of the views before and after a change. Every
  difference must be intended and listed in the pull request.

## 3. UI conventions

- Plain words: "VoIP", "LAN 1", "WiFi", "Fibre". Network and port names go
  through `data.netLabel()` and `data.portLabel()`; never upper-case an
  interface name by hand.
- Never show a raw RPC error or stack trace. Log it with `console.warn` and
  show a plain sentence, such as "The router did not answer. Reload this
  page to try again."
- Empty states and failures say what happened. A box does not silently
  disappear.
- JS and CSS are not minified (jsmin breaks nested template literals; see
  the Makefile), so comments ship. Keep them short.
- A ucode module used by another package needs that package in `DEPENDS`.
- An update of Cortex runs on older firmware too. Something new of the firmware
  (a ucode module, an rpcd object, a library) goes into
  `packages/cortex-update/needs.tsv` with the firmware's `LEVEL` that has it
  (DTTOS-wrt-main `configs/files/lib/cortex/base`), or the release waits for
  that firmware. Better: do without it when it is missing, and keep level 1.
  A new rpcd method needs its ACL entry in `root/usr/share/rpcd/acl.d`.
- An update of Cortex leaves a start script that the router did not have before
  switched off, and so the service stays away after the next restart. A new one
  switches itself on: in the package's `postinst`, or in `root/etc/uci-defaults`
  for luci-app-cortex (`tests/keepcharts` looks).
- A start script that a new version does not have any more: the updater stops the
  service and removes its start links (`cortex.bundle` `scripts()`, `gone()`).
  It is the updater of the version before that does so, and it cannot run the
  script's own `stop` any more: rules or files that the service left behind are
  for a file in `uci-defaults`.
- ucode notes:
  - Use ES modules.
  - No `\s \d \w` inside `[...]`.
  - musl caps regex repeats at 255.
  - `^` and `$` match only the start and end of the whole text since the ucode
    of 2026-12-13; before, they matched at every line. For a line inside a
    text, split it into lines first, or write `(^|\n)`. That works on both.
  - No NUL (`\0`) in a regex: that ucode refuses it. Use `rtrim(s, '\x00')`.

## 4. Data hygiene (this repo is public)

- No passwords, phone numbers, SIP domains, WAN addresses, serial numbers
  or real ISP account data. That covers code, fixtures, screenshots, tests
  and commit messages.
- Fixtures use documentation values only: `192.0.2.x`, `198.51.100.x`,
  `203.0.113.x`, `2001:db8::/32`, `example.net`.
- Scan the staged diff before every commit:

  ```sh
  git diff --cached | grep '^+' | grep -nE '[0-9]{10,}|192\.168\.56|172\.17\.|10\.255\.|100\.(8|9)[0-9]\.|2402:e280'
  ```

  Then add any provider-specific names or account ids you work with to that
  pattern.

## 5. Commits and pull requests

- Branches are `ssot/<topic>`, `perf/<topic>`, `ui/<topic>`, `fix/<topic>` or
  `feat/<topic>`. Open one pull request per coherent topic. Never push to
  `main`. Merge with rebase.
- `main` is protected: a pull request whose `test` check passes, no force
  pushes, no deletion.
- Commit messages have a short plain-English subject. The body says what
  changed and why.
- Any change to a package's shipped files bumps that package's
  `PKG_RELEASE`. For `luci-app-cortex`, one bump per batch of merged
  features is enough.
- After a merge, the firmware repo bumps its luci-cortex pin
  (`configs/feeds.conf`) in its own pull request.
