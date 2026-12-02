# Cortex → UniFi-style LuCI: research and implementation plan

Date: 2026-12-01. Status: plan only, nothing built or installed on the box.

Owner verdict on the current `luci-theme-cortex` / `luci-app-cortex`: "the ui looks nothing like unifi".
This note records what the real UniFi Network UI looks like (measured, not guessed), where the current
Cortex UI differs, what the G-2425G can actually feed into each UniFi screen, and an ordered,
screenshot-verifiable build plan.

---

## 0. How the reference was obtained (read this first)

- **demo.ui.com is gone.** Every path (`/`, `/network/...`, `/manage/...`) answers `301 → https://ui.com/...`
  at the HTTP level (curl, and Chromium following the redirect), so it is not bot-blocking that another
  browser could get around. `unifi.ui.com/demo` needs a UI account login.
- Instead the **official UniFi Network Application 10.6.109** (self-hosted Linux zip, from Ubiquiti's public
  firmware API `fw-update.ui.com/api/firmware-latest?...product~~unifi-controller`) was run **locally in its
  built-in simulation mode**, which is what demo.ui.com used to run:
  `data/system.properties`: `is_simulation=true`, `demo.mode=true`, `demo.num_ugw=1`, `demo.num_usw=3`,
  `demo.num_uap=6`, `demo.num_sta_per_ap=8` (portable Temurin JRE 25 + MongoDB 7.0 tarball, no sudo; mongod
  wrapped to drop the over-long unix-socket path). This gives the real React UI with 10 simulated devices
  (USG 3P gateway, 3 switches, 6 APs) and 78 simulated (wired) clients.
- Screens were driven with Playwright headless Chromium at **1440×900** (DPR 1) and **412×915** (DPR 2,
  mobile+touch), with the app's own Theme setting switched to "System" so `prefers-color-scheme` picks
  **light/dark**. Design tokens were read from the live DOM with `getComputedStyle` (custom properties
  resolved on the themed root element, plus per-element measurements). Nothing was sent anywhere; the
  router was not involved.
- Everything copyrighted stays outside the repo, in the session scratchpad:
  - screenshots: `$SCRATCH/unifi-ref/*.png` (67 files)
  - raw measurements: `$SCRATCH/unifi-ref/m-<screen>-<size>-<mode>.json`, token dumps
    `$SCRATCH/unifi-ref/vars-light.json`, `vars-dark.json` (1288 custom properties each)
  - side-by-side reference vs current: `$SCRATCH/compare/*.png`
  - repro scripts: `$SCRATCH/uiscripts/` (`u.py` harness, `full.py` per-route capture+measure,
    `inter.py` panels/tooltips, `measure.js`, `vars.py`, `unifi-run.sh`)
  - `$SCRATCH` = `$SCRATCH`
    (tmpfs; it disappears on reboot. Re-running `uiscripts/unifi-run.sh` + `u.py full.py` recreates it in
    about 10 minutes.)

### Caveats of this reference
1. It is the **self-hosted "classic" chrome**: a 50 px app header and a 50 px nav rail. On UniFi OS consoles
   (UDM/UCG/UX, the thing most people picture) the same Network React app sits under the UniFi OS header.
   The token set carries both variants: `--sizing-appheader-classic: 50px` vs `--sizing-appheader-standard: 56px`,
   and `--sizing-width-mainnav-classic: 50px` vs `--sizing-width-mainnav-regular: 44px`. Everything *inside*
   the frame (tables, panels, filters, forms, tokens) is the same component library.
2. Network 11 / 11.1 for consoles shipped on 2026-10-12 / 2026-11-24. The self-hosted line is still 10.6, so
   small Network 11 changes may be missing. The design tokens (UI component library) are shared.
3. The simulator makes **wired clients only**, and it has no internet history. So the Wi-Fi columns
   (signal, channel) are "-", and the dashboard's internet chart shows its "Needs More Data" empty state.
   That is still useful, because our router has the same limits today (radios off, no WAN).
4. Font: the app renders in **Inter** (`--font-family: Inter, Lato, Arial, sans-serif`). We already bundle
   Inter (OFL), so the type matches exactly without touching Ubiquiti's own font files.
   **Changed 2026-12-03 (owner):** Cortex now uses Google Sans (OFL), served as "Cortex Sans".
   This is a deliberate departure from UniFi's Inter; metrics differ slightly.

---

## 1. Reference inventory: what makes each screen recognisably UniFi

Reference screenshots referred to below are under `$SCRATCH/unifi-ref/`.

### 1.1 Global frame (every screen)
`dashboard-desktop-{light,dark}.png`, `rail-hover2-desktop-light.png`

- **App header, 50 px**, full width, flat `neutral-02` (#f4f5f6 light / #282b2f dark), no bottom border.
  - Left: a **50×50 brand tile** in solid blue (sampled #0059d5→#003c9e), holding the white app mark.
  - Then the app name ("Network") at **19 px / 28 px, weight 400, text-3 colour** (#808893). It is a quiet
    label, not a bold title.
  - Right: one 24 px outline **avatar icon** (user menu). There is no breadcrumb, no page title and no
    status pills.
- **Nav rail, 50 px** (51 px with its 1 px right divider `rgba(33,35,39,.07)`), same background as the page
  (white / #131416). It is **not** a dark slab in light mode.
  - Items are **40×40 hit areas at a 44 px pitch** starting at y=50, holding **24 px thin-stroke outline
    icons**.
  - Idle icon colour neutral-09 (#676f79 light / #cbced2 dark). **Active = the icon turns blue**
    (#006eff / #4797ff). There is no pill, no background and no indicator bar.
  - Top group, in order: Dashboard, Topology, UniFi Devices, Client Devices, Ports, AirView, Insights,
    Admins.
  - Bottom group, after a short 1 px divider line: **Settings (gear)**, then **Logs** (list icon).
  - **Hover tooltip** to the right of the rail at x=61: dark bubble #2b2b2b, text #e0e0e0, **11/16 px**,
    padding 8 × 16, radius 4, shadow-low. Labels: Dashboard, Topology, UniFi Devices, Client Devices,
    Ports, AirView, Insights, Admins, Settings, Logs.
- **Second-level "side panel", 277 px** (x 51→328, 1 px right divider), used by Topology, UniFi Devices,
  Client Devices, Ports, Insights and Logs. Contents have 12 px gutters (inner width 248) and hold:
  - an optional **capsule tab switch** at the top (e.g. "Main | 👁 | 🌐", "Topology | Infrastructure",
    "Flows | Activity"). Capsule: bg neutral-02, radius 8, padding 2, height 32. Segments are 28 px high
    with radius 6. Active segment: white (dark #34383d), blue label, icon + text.
  - a **search box**: 32 px, background is a 4 % ink tint (`color-mix(#212327 4%)`), no border, radius 4,
    16 px magnifier, placeholder "Search".
  - **collapsible filter groups**: header 30 px at 11/16 w600 text-1 with a chevron on the right; items
    28 px, each a 16 px checkbox + 13 px label in text-2 + "(count)". Toggles (e.g. "WiFi Usage Diagram").
    Range sliders with tick labels. Groups are separated by 1 px dividers.
  - a footer of **plain blue text links**: "Clear Filters" (disabled tint until a filter is set),
    "Customize Columns", "Add Client", and so on.
  - a **collapse button "←|"** (16×32, bordered) hanging on the panel's right edge at y≈62. It folds the
    panel so the table can use the full width.
- **Main content** sits on the same flat page colour (white / #131416). **There are no grey canvas or
  floating cards in list views.** The table starts right at the panel edge with 16 px padding.
- **Typography**: body 13/20 w400; captions 11/16; header cells 13/20 w600. The type scale is
  9 / 11 / 13 / 15 / 19 / 23 / 27 / 35 px. Numerals use `font-variant-numeric: slashed-zero` (the
  slashed 0 everywhere is very characteristic). `-webkit-font-smoothing: antialiased`.
- Overall feel: dense, quiet, almost monochrome grey text with **blue used only for links, the active
  nav, selected states and primary buttons**. Status is shown with small coloured dots and coloured
  words, not with filled badges.

### 1.2 Dashboard
`dashboard-desktop-{light,dark}.png`, `dashboard-phone-dark.png`

- A **left column 280 px wide** (x 63→343) of stacked info blocks:
  - a notice bar (4 % tint, radius 8, warning icon, text with a blue "Learn more");
  - a **console card**: product image + name, a **device-count chain** "⛀ 1 — ▤ 3 ⋯ ◎ 6 ⋯ ▭ 78"
    (gateway, switches, APs, clients, with solid/dotted connectors), then key/value rows (Gateway IP,
    System Uptime, Network version, Monthly Data Usage, Throughput ↓ 0 bps ↑ 0 bps);
  - "Default WiFi Speeds" with chip rows of channel widths;
  - a "Dashboard Widgets" link.
- **Main area**: widgets in **bordered boxes** (1 px divider colour, radius 8, no shadow, same background
  as the page):
  - a big time-series chart with a toolbar: capsule "Internet | WiFi", select "All ISPs",
    "Internet Activity" select, checkbox legend chips (Avg. Latency, Packet Loss, Connections) and a
    range capsule "1h · 1D · 1W · 1M";
  - "Top APs" / "Top Clients" rows of **40 px rounded-square device tiles** with a blue 2 px ring and
    9 px labels under them;
  - "AP Radio TX Retries" and "WiFi Connectivity" stacked bars;
  - a signal histogram strip running red → green from -90 to -30.
- Chart styling: fine grid lines in the divider colour, 9 px axis labels, area fill as a soft green/teal
  gradient. **Download is aqua #44c6fd and upload is purple #a354e3** (`--color-data-down/up`); these two
  colours are a UniFi signature.
- **Empty state**: centred bar-chart pictogram, bold 13 px "Needs More Data" plus a one-line explanation.
- At phone width the layout collapses to one column (the left column first, then widgets).

### 1.3 Client Devices
`clients_main-desktop-{light,dark}.png`, `client-panel-desktop-{light,dark}.png`, `clients_main-phone-dark.png`, `client-panel-phone-dark.png`

- Side panel: capsule tabs **Main / (eye) / (globe-list)**, Search, then filter groups Status (Online n),
  Connection (Wired n / WiFi n), WiFi Usage Diagram toggle, Groups (+Create New), VLANs, Vendors,
  Link Speeds (FE/GbE), Signal range slider (-90…-30 dBm), 24h Usage slider, then the links Clear Filters,
  Add Client, Customize Columns.
- **Table columns in this order**: (status dot) · **Name** (device icon + name) · Vendor · Connection
  (e.g. "USW-16-PoE Port 11" or "SSID · AP") · Network · WiFi · Experience · Technology · Channel ·
  IP Address · Activity · Download · Upload (more off-screen; "Customize Columns" chooses them).
- Table metrics: header row 28 px, 13/20 **w600 text-1**, no background, no rule under it; the sorted
  column header is blue. **Rows are 33 px** (32 + 1 px divider), 13/20 w400 text-2, cell padding 4 px.
  The first cell is a 20 px column holding a **6 px status dot** (green #38cc65 online, grey offline).
  - Hover background: 2 % ink. **Selected row: blue at 20 % alpha** (`rgba(0,111,255,.2)` / dark
    `rgba(71,151,255,.2)`).
  - Coloured text values: Experience "Excellent" in green; Technology "FE" green, "GbE" green; Activity
    in text-2; Download in aqua with ↓, Upload in purple with ↑.
- Footer: a pager "‹ ›" bordered button pair, "1-78 of 78 Client Devices", "Rows Per Page: [100 ▾]".
- **Properties panel** (clicking a row):
  - slides in from the right, **400 px wide**, full height under the header. Background is depth-bg-0
    (#f9fafa light / #131416 dark) with shadow-high-left (`-4px 0 48px rgba(33,35,39,.12)`). The table
    stays visible and interactive on the left.
  - Header 52 px: centred name at 13 px w600, close "×" at the right.
  - Then an **icon tab bar** in a capsule (bg white / #1c1e21, radius 8, 40 px): binoculars (Overview),
    bar chart (Insights), gear (Settings); the active tab icon is blue on a neutral-02 segment.
  - Content is a stack of **white cards (radius 8, padding 16)**:
    - an identity block: device image, name, MAC, blue uplink link "USW-16-PoE Port 11", green "FE";
    - a full-width outlined blue button "Open Observability";
    - **key/value rows 32 px**: label in text-2 on the left, value in text-3 right-aligned (IP Address,
      Network, 24H Internet Activity, Manufacturer…).
  - At phone width the panel covers the whole viewport below the header.

### 1.4 UniFi Devices
`devices-desktop-{light,dark}.png`, `device-panel-desktop-{light,dark}.png`, `gateway-panel-desktop-{light,dark}.png`

- Side panel: Search, an update notice ("7 devices have updates. Update All"), toggles (Sort by Topology,
  Bulk Update Management), filter groups (Status, UniFi Devices: Gateway/Switch/Access Point, Models,
  Uptime), then the links Clear Filters, Device Updates & Settings, Customize Columns.
- Columns: (dot) · Type (product thumbnail) · Name · Application · Status (blue link "Update Available ⎘",
  or grey "Offline") · IP Address · Uplink (GbE/FE) · Parent Device · Ch. 2.4 GHz · Ch. 5 GHz ·
  Ch. 6 GHz · Connected….
  - Offline rows are drawn entirely in text-4 (greyed out).
- Device panel, same 400 px shell and the same 3 icon tabs:
  - identity card: thumbnail, name, "Connected To <blue link>";
  - for switches, a **port map**: a grid of small squares coloured by link speed (FE yellow-green,
    GbE green, 10 GbE blue, disconnected grey, disabled outline) with a legend (FE/GbE/10 GbE,
    Disconnected/Disabled, PoE+/24V Passive, Uplink/Aggregating, Mirror);
  - a filled blue **Update** button and an outlined **Port Manager** button (32 px, radius 4);
  - a key/value card (Device Version, IP, Network, MAC, Uptime);
  - collapsible sections ("WAN": Down/Up Activity) and a connected-clients table with a "Show All" link.

### 1.5 Topology
`topology-desktop-{light,dark}.png`, `topology-phone-dark.png`

- Side panel: capsule **Topology | Infrastructure**, a "Show Internet Traffic" toggle, Device Status
  filter, Client Devices toggle + Wired/WiFi filters, Labels checkboxes (SSID, Signal, Channel, WiFi,
  Wired, STP Priority), Navigation Mode (pointer/hand segmented), Clear Filters.
- Canvas: a plain page background (no dot grid, no boxes around nodes).
  - A **vertical, top-down tree**: internet/gateway at the top, switches below, APs/clients at the leaves.
  - Each node is a **product image with an 11 px label underneath**; no card.
  - Links are **2 px light-blue lines** (sampled #c0dbff in light) with orthogonal elbows.
  - Every fan-out point has a **solid blue junction dot ~20 px** (#006eff) with a "−" glyph to
    collapse/expand that branch.
  - Warning triangles (orange) appear under nodes that have issues.
  - Unconnected/offline devices float in a row at the top.
- A floating **vertical zoom toolbar** at bottom-left (reset/recenter/+/−) on a white chip with
  shadow-low.

### 1.6 Ports
`ports-desktop-{light,dark}.png`

- Side panel: "All Ports" selector, Time Machine toggle, Stats toggle, 24h Anomaly Score slider, filter
  groups (Native VLAN, Status: In Use / Not Connected / Warning, PoE, Link Speed…), then Reset Stats,
  Clear Last Seen Device, Clear Filters, Customize Columns.
- A narrow **timeline column** ("Last 24h (n Events)", LIVE marker, vertical time ticks), then the table:
  checkbox · **port state icon** (a green square with a ⚡/link glyph, amber ⚠, or grey) · Port # ·
  device · Name · Anomaly (coloured number) · STP · Connection (client icon + name) · Operation ·
  PoE Mode….
- This screen maps almost 1:1 onto our 4 LAN ports.

### 1.7 Insights
`insights_flows-desktop-{light,dark}.png`, `insights_activity-desktop-light.png`

- Side panel: capsule **Flows | Activity**, Search + refresh button, Risk segmented (3 coloured mini-bars),
  a time range capsule (1h/1D/1W/1M + calendar), Flows radio (Blocked/Threats), a Direction segmented
  (↓ ↑ ↔), then many collapsible filter groups (Source/Destination Zone/Network/MAC/IP/Port/Region),
  then Clear Filters, Download, Customize Columns.
- **Empty state** in the content area: top-left, bold 13 px title "No Blocked Flows" plus one text-2 line.
  There is no illustration.

### 1.8 Settings
`settings_settings_overview-desktop-{light,dark}.png`, `settings_wifi-…`, `settings_networks-…`, `settings_internet-…`, `probe-general.png` (System › General)

- Instead of the filter panel there is a **settings nav column 220 px** (x 51→270, 1 px divider):
  - "Search Settings" input at the top (32 px);
  - list items 36 px: a 16 px icon + 13 px label (Overview; WiFi, Networks, Internet, VPN, CyberSecure,
    High Availability; a "Policy Engine" caption with 3 icon-only shortcuts; System);
  - **active item: neutral-02 rounded background (radius 4) with a blue icon and blue label**;
  - small groups separated by 1 px dividers;
  - a footer link "Submit Support Ticket" (11 px blue) and the version in 11 px.
- Content: sections are **bordered boxes** (1 px divider, radius 4, padding 16) for tables. Forms use a
  **two-column layout**:
  - the label column is 256 px wide (x 303→559): 13 px text-2 label + a blue ⓘ info icon;
  - the control column holds inputs 345 px wide and 32 px high (4 % tint background, no border, radius 4;
    focus shows a 1 px blue border);
  - the row pitch is 40 px.
  - Radios, checkboxes and segmented chip groups (20/40/80/160) are used heavily.
  - Section headings are 13 px w600 ("Global Switch Settings").
  - Info strips: bg #f9fafa, radius 4, padding 8, with a blue ⓘ icon.
  - Actions are blue text links ("Create New", "IP Table", "Manage") separated by thin vertical dividers.
- Capsule tabs at the top of a page (System: **General | Backups**).
- Overview page: one bordered box per area (Networks table, VPN Server table) with chevron collapse.
- Saving: an "Apply Changes" bar appears only when the form is dirty.

### 1.9 Logs
`syslog_main-desktop-light.png`

- Side panel: Search + refresh, an info strip, a time capsule (1D 3D 1W 2W 1M + calendar), a severity
  segmented control (4 bar glyphs), General/Audit radios, filter groups with counts, then the links Push
  Notification Settings and Export to SIEM Server.
- Table: Category · Event · Description · **Severity (4-segment mini bar: green/yellow/orange/red)** ·
  Date / Time ("Today at 8:45:54 AM").
- **Dense rows, 24 px.**

### 1.10 Phone (412 px)
`*-phone-{dark,light}.png`

- Same 50 px header (brand tile 50 px, "Network", avatar).
- The rail turns into a **horizontal icon strip under the header** (y 50→95, 32 px icon boxes at a 40 px
  pitch, the Settings/Logs group after a vertical divider). It scrolls horizontally.
- Side panels keep their 264 px width and push the table to the right (poor on phones, but that is what
  the web app does).
- The properties panel becomes a full-screen sheet.
- UniFi's real phone experience is the native app, so for phones we follow the web pattern (icon strip)
  but default the side panel to collapsed (see 5.6).

### 1.11 Login (from the first-run screenshots; not re-measured)
- Full-bleed vertical gradient from navy (top) to near-black (bottom).
- Centred light-grey wordmark, then a version number in 11 px grey.
- A 340 px form with labels above **bordered** inputs (34 px), a "Remember me" checkbox with an ⓘ icon,
  and a full-width blue **"SIGN IN"** button (uppercase 11 px).

---

## 2. Measured design tokens

All values were read from the running app (light = Theme "Light/System-light", dark = "System-dark").
The names below are ours (`--u-*`); the values are measurements. Component colours in UniFi's library
mix the "ink" colour (#212327 light / #f9fafa dark) at a percentage. We do the same with `color-mix()`,
which Chromium 111+, Firefox 113+ and Safari 16.2+ all support.

### 2.1 Colour roles

| Role | Light | Dark | Notes / where measured |
|---|---|---|---|
| Page / main body | `#ffffff` | `#131416` | body of every list view, rail background |
| Header bar | `#f4f5f6` (neutral-02) | `#282b2f` | 50 px app header |
| Side-panel surface | `#ffffff` | `#131416` | same as page, separated by divider |
| Properties panel | `#f9fafa` (depth-bg-0) | `#131416` | 400 px right panel |
| Panel card | `#ffffff` (depth-bg-1) | `#1c1e21` | cards inside the panel |
| Elevated / menu | `#ffffff` | `#282b2f` | dropdowns, menus |
| Capsule background | `#f4f5f6` | `#1c1e21` (tabcapsule) / `#282b2f` | segmented control track |
| Capsule active segment | `#ffffff` | `#34383d` | measured on the "Main" tab |
| Text 1 (strong) | `#212327` | `#f9fafa` | table headers, titles |
| Text 2 (body) | `#50565e` | `#dee0e3` | cells, labels |
| Text 3 (muted) | `#808893` | `#b7bcc2` | header title, values in k/v rows |
| Text 4 (disabled) | `#c2c6cb` | `#737c87` | offline rows, placeholders |
| Icon neutral (rail idle) | `#676f79` | `#cbced2` | |
| Divider | `rgba(33,35,39,.07)` | `rgba(249,250,250,.07)` | every 1 px rule and box border |
| Input background | ink 4 % | ink 4 % | hover 7 %, disabled 2 % |
| Input border (focus) | `#006eff` | `#4797ff` | |
| Checkbox border idle | `#c2c6cb` | `#737c87` | 16 px box |
| Table row hover | ink 2 % | ink 2 % | |
| Table row selected | `#006eff` @ 10–20 % | `#4797ff` @ 10–20 % | 20 % measured on click |
| Chip neutral | ink 6 % | ink 6 % | |
| Primary blue (ublue-06) | `#006eff` | `#4797ff` | links, active nav, primary buttons |
| Blue hover / active | `#0058cc` / `#0049a8` | `#80b7ff` | |
| Blue tint (ublue-01) | `#e5f1ff` | `#05254d` | icon subtone, selected chips |
| Focus ring | `#66a8ff` | — | |
| Green (online / excellent) | `#38cc65` | `#37be5f` | dots, "Excellent", FE/GbE |
| Good (lime) | `#afd322` | `#a0bd28` | experience "Good" |
| Orange (warning) | `#f5a524` | `#e79913` | |
| Red (error / poor) | `#f0383b` | `#ee6368` | |
| Notice yellow | `#ffdd1a` | `#dfbd16` | |
| Data download | `#44c6fd` | `#63bde3` | ↓ values, chart series |
| Data upload | `#a354e3` | `#b47cde` | ↑ values, chart series |
| Tooltip | `#2b2b2b` bg, `#e0e0e0` text | same | rail tooltip |
| Toast / inline modal | `#383838` | — | |
| Dimmer (modal backdrop) | `rgba(0,0,0,.4)` | — | |
| Brand tile | blue gradient ≈ `#0059d5 → #003c9e` | same | we use our own mark in it |

The full neutral ramps are also in the dump.
- Light neutral-00…12: `#fff #f9fafa #f4f5f6 #eeeff1 #dee0e3 #cdd1d5 #c2c6cb #9fa5ad #808893 #676f79 #50565e #3b3f45 #212327`
- Dark neutral-00…12: `#131416 #1c1e21 #282b2f #34383d #42474d #50565e #737c87 #99a0a8 #b7bcc2 #cbced2 #dee0e3 #ecedef #f9fafa`

### 2.2 Typography

| Token | Value |
|---|---|
| Family | Google Sans as "Cortex Sans" since 2026-12-03 (was InterVariable; OFL; keeps `zero`, `tnum`, `case`; wght 400–700 axis) |
| Body | 13 px / 20 px, w400 |
| Caption | 11 px / 16 px (w400, w600 for filter group titles) |
| Micro | 9 px / 14 px (chart axes, tile labels) |
| Large | 15 px; xlarge 19 / 23 / 27 / 35 px |
| Header app title | 19 px / 28 px w400, text-3 |
| Table header | 13 px / 20 px w600, text-1 (settings tables 13/16 w600) |
| Weights | 400 regular, 600 semibold, 700 bold |
| Line heights | 16 tight, 20 snug, 24 normal, 28 relaxed, 32 loose |
| Numerals | `font-variant-numeric: slashed-zero`, `font-feature-settings: "kern"` |
| Smoothing | `-webkit-font-smoothing: antialiased` |

### 2.3 Size, spacing, radius, elevation, motion

| Token | Value |
|---|---|
| App header height | 50 px (console "standard" variant 56 px) |
| Nav rail width | 50 px + 1 px divider (console "regular" variant 44 px) |
| Rail item | 40×40 box, 44 px pitch, 24 px icon |
| Side (filter) panel | 277 px incl. divider; 12 px gutters; 248 px inner |
| Settings nav column | 220 px incl. divider; items 36 px |
| Properties panel | 400 px; header 52 px; tab capsule 40 px; card padding 16 |
| Phone icon strip | 45 px high under the header; 32 px icon boxes at 40 px pitch |
| Table header / row | 28 px / 33 px (32 + 1 divider); log tables 24 px; settings tables 32 px |
| Cell padding | 4 px (first status column 20 px wide, 6 px dot) |
| Controls | input 32 px (small 24, large 40); button 32 px (small 24, large 40); checkbox 16 px; icon 16/20/24 |
| Spacing scale | 2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 56, 64 |
| Settings form | label column 256 px, control 345 px, 40 px row pitch, section gap 24 |
| Radius | 4 px default (inputs, buttons, chips, boxes); 8 px cards/modals/toasts/capsules; 6 px capsule segments; 50 % dots/avatars |
| Shadows (light) | superlow `0 4px 12px rgba(33,35,39,.08), 0 0 1px rgba(33,35,39,.08)`; low `0 8px 24px …08`; high `0 12px 48px rgba(33,35,39,.12), 0 0 1px …08`; panel = high-left `-4px 0 48px …12` |
| Shadows (dark) | same geometry, colour `rgba(0,0,0,.4)` (low/high use solid black) + `0 0 1px rgba(249,250,250,.08)` |
| Motion | durations 100 / 200 / 400 ms; ease-in-out `cubic-bezier(.4,0,.2,1)`, ease-out `(0,0,.2,1)`, ease-in `(.4,0,1,1)`; measured opacity fades 0.1–0.25 s ease; collapsible height 0.15 s ease-in-out; chevron rotate 0.15 s `cubic-bezier(.4,0,0,1.4)` |
| z-index | panel 5000, local nav 6000, global nav 6500, dimmer 7000, modal 7500, toast 9000 |

---

## 3. Gap analysis vs the current Cortex theme/app

Side-by-sides: `$SCRATCH/compare/{clients-desktop-dark,clients-desktop-light,dashboard-desktop-dark,topology-desktop-light,settings-vs-network-desktop-dark,clients-phone-dark,dashboard-phone-dark,panel-desktop-dark}.png`.

### 3.1 Frame (theme)

| Aspect | UniFi | Cortex today | Action |
|---|---|---|---|
| Header | 50 px grey bar; brand tile flush top-left; quiet 19 px app name; avatar right | 52 px white bar, breadcrumbs "host › Page", "Refreshing" pill, device pill | **Rewrite**: drop breadcrumbs and pills; tile + hostname/app label + user menu |
| Rail | 50 px, page-coloured (white in light), thin grey icons, blue icon when active, dark tooltip labels; Settings + Logs pinned at the bottom | 60 px dark slab in both modes, filled blue square for active, left indicator bar | **Rewrite** CSS + markup |
| Section nav | per-screen 277 px filter panel / 220 px settings list | 228 px "section sub-nav" listing LuCI children with a title | Keep the mechanism, restyle it as the Settings nav (icons, active neutral pill + blue text) |
| Page background | flat white / #131416; no page titles; boxes only where grouping is needed | grey canvas (#f3f4f6 / #101113), big H2 page titles, rounded white cards (r = 10) everywhere | **Rewrite**: flat surfaces, divider-bordered boxes r4/r8, no H2 on app screens |
| Type | Inter 13/20, captions 11/16, slashed zero | Inter, ~14 px, bigger headings, monospace for IP/MAC | Re-tune to 13/20; **drop monospace** (UniFi uses Inter with slashed zero for IP/MAC) |
| Colour | text-1/2/3 greys, blue only for interaction, green dots | similar blue but more tinted chips/pills, amber banner block | Replace token set with §2 values |
| Alerts | slim 4 % tint bar, radius 8, small icon | tall amber block with a left border and a heavy button | Restyle `.alert-message` |
| Mobile | horizontal icon strip under the header | burger drawer | Replace the drawer with the icon strip (§5.6) |

### 3.2 Dashboard (`view/cortex/dashboard.js`)

| UniFi | Cortex today | Action |
|---|---|---|
| left 280 px console column (image, device-count chain, k/v rows) + bordered widgets | full-width hero card with big numbers, donut gauges, coloured icon tiles | **Rewrite the layout**. Keep the data calls |
| main time-series chart with range capsule, aqua/purple series, grid | small throughput sparkline with ↓/↑ pills | Rewrite the chart: an SVG area chart, axis labels at 9 px, 1h live buffer, 1D/1W from collectd rrd (M5) |
| "Top Clients" tile row | "Clients: 2 connected" with a progress bar | Rewrite as a top-clients tile row (nlbwmon bytes) |
| Wi-Fi radios widget | 2.4/5 GHz rows with "Disabled" chip | Keep the content; restyle as a UniFi widget with an honest empty state |

### 3.3 Clients (`view/cortex/clients.js`)

| UniFi | Cortex today | Action |
|---|---|---|
| filter side panel (capsule tabs, search, checkbox groups with counts, links) | segmented "All/Wired/Wi-Fi/Offline" + search in a toolbar above the table | **Rewrite** into the side panel; the filters become checkbox groups with counts |
| table flush on the page, 28 px header w600, 33 px rows, status dot column, ~12 columns, blue sorted header | table inside a rounded card, 49 px rows, avatar tiles, monospace IP/MAC, "—" placeholders | **Rewrite** the table renderer (shared component); 33 px rows; columns §4.2 |
| 400 px right properties panel, icon tabs, white k/v cards | right drawer exists (`.cx-drawer`), different look | **Keep the drawer logic** (open/close, kick action); rewrite markup/CSS to the panel spec |
| pager footer "1–n of n Client Devices" | none | Add (client-side paging; tiny lists in practice) |
| "-" for missing values (hyphen) | "—" | Use a hyphen |

### 3.4 Topology (`view/cortex/topology.js`)

| UniFi | Cortex today | Action |
|---|---|---|
| vertical top-down tree, product glyph + label, 2 px light-blue elbows, blue junction dots, zoom toolbar, side panel with Topology/Infrastructure + label toggles | horizontal left-to-right row of boxed cards on a dotted canvas | **Rewrite**: SVG tree, top-down; glyph nodes, no boxes; junction dots; zoom/pan |

### 3.5 Standard LuCI pages (cascade.css)
Today: cards, a grey canvas, underline tabs, chunky filled buttons (Restart/Stop/Edit/Delete as filled
chips), labels left of controls in the bootstrap style. UniFi Settings needs:
- the settings nav column;
- capsule tabs instead of underlines;
- the two-column 256/345 form grid with 32 px tinted inputs;
- divider-bordered section boxes;
- text-link actions instead of a row of filled buttons;
- a single blue primary button;
- a sticky apply bar.

This is a **near-full rewrite of cascade.css**. We keep the structural widget rules (dropdown,
dynlist, table-to-card collapse) because LuCI depends on them.

### 3.6 Keep as-is (logic)
- `cortex/data.js`:
  - the whole `load()` / `build()` pipeline;
  - one device per MAC; link-local-only neighbours hidden (`llonly`);
  - FDB → port mapping (`loadFdb`, `parseFdb`);
  - gateway detection, uplink/WAN detection, `portLabel`, `bandOf`, `guessKind`, formatters, `kick()`.
  - It only needs additions (§4): nlbw counters, port stats deltas, offline history, a vendor hint.
- `header.ut`: the dark-mode bootstrap script (`cortex.mode` localStorage, `data-darkmode`) and the
  password/initramfs banners (restyled).
- `menu-cortex.js`: menu loading, light/dark/auto switch, drawer scrim (repurposed). The rail/sub-nav
  rendering is rewritten.
- `uci-defaults`, Makefiles, ACL structure, `tools/mksprite.py` (re-run with a new icon list).
- Remove the **duplicate `icons.svg`** in luci-app-cortex (19.7 KB). The app should reference the theme's
  sprite, with a fallback when another theme is active (see risks).

---

## 4. What this router can actually provide

Box facts (read-only checks, 2026-12-01):
- **LAN**: 4 ports `lan1..lan4` in `br-lan`.
- **Internet**: no WAN yet. The upstream is the LAN gateway 192.168.1.1; GPON comes later.
- **Wi-Fi**: radio0 (2.4 GHz, ch 1) and radio1 (5 GHz, ch 36) are both `disabled=1`.
- **Memory**: 231 MB total, ~122 MB available. `/tmp` 113 MB.
- **Installed**:
  - nlbwmon (per-MAC byte/conn counters; verified with `nlbw -c json -g mac`);
  - collectd with rrdtool (cpu, interface br-lan, load, memory, iwinfo) in `/tmp/rrd`;
  - luci-app-statistics, sqm, upnp, ddns, adblock-fast, wireguard, firewall, package-manager.
- **ubus**: luci-rpc, network.*, iwinfo, hostapd (no instances while radios are off), dnsmasq,
  system, file, uci.

### 4.1 Screen → data mapping

| UniFi screen / element | Source on this box | Status |
|---|---|---|
| Header app name | `system board` hostname/model | ✅ |
| Dashboard console card | `system board/info` (model, release, kernel, uptime, mem, load), `network.interface dump` (LAN IP, gateway, DNS) | ✅ (show the router render as our own line drawing, not a photo) |
| Device-count chain (gw/sw/ap/clients) | gateway = 1 (this router); switch = 0; AP = number of *enabled* radios; clients from data.js | ✅ honest (AP 0 while radios are off) |
| Throughput ↓/↑ live | `network.device status` stats on the uplink (today the LAN bridge; later the WAN/PON netdev), delta per poll | ✅ |
| Internet chart 1h | client-side ring buffer while the page is open (as today) | ✅ |
| Internet chart 1D / 1W | collectd rrd `interface-br-lan` (later the WAN). Needs `rrdtool fetch` via rpcd file exec, parsed client-side; `/tmp/rrd` resets at reboot | ⚠️ M5; show "Needs More Data" when the rrd is shorter than the range |
| Latency / packet loss | `cortex-latency` (2026-12-01): ICMP or TCP-443 handshake to Google / Microsoft / Cloudflare (editable) every minute; dashboard strip under the throughput chart | ✅ |
| Monthly Data Usage | nlbwmon period totals (`nlbw -c json -g family`) | ✅ (nlbwmon accounting period) |
| Top Clients tiles | nlbwmon per-MAC rx+tx | ✅ |
| Top APs, AP TX retries, WiFi connectivity, signal histogram | radios disabled | ❌ empty state "Wi-Fi is off" with a link to Settings › WiFi; show real data when radios are on (iwinfo assoclist: signal, rates, connected_time) |
| Client Devices table | data.js (hints, DHCPv4/v6 leases, neighbours, FDB port, iwinfo assoc) | ✅ |
| · Name / icon | lease hostname / hint name / IP; `guessKind` | ✅ |
| · Vendor | no OUI DB on the box | ⚠️ show "Private" for locally-administered (randomised) MACs; otherwise "-". An optional tiny OUI subset is an open question |
| · Connection | FDB port → "Port 2"; Wi-Fi → "SSID · 5 GHz" | ✅ |
| · Network | the LAN interface name (`lan`); VLAN later | ✅ |
| · WiFi / Channel / Signal / Technology | iwinfo assoc + radio config | ✅ when Wi-Fi is on; "-" for wired. Technology for wired = port link speed (FE/GbE) from `network.device status` |
| · Experience | not computed by OpenWrt | ⚠️ derive: wired = "Excellent" if the port is up at full duplex; Wi-Fi from signal (≥-60 Excellent, ≥-70 Good, ≥-80 Fair, else Poor). Label it clearly in the column tooltip |
| · IP Address | data.js `ip` | ✅ |
| · Activity / Download / Upload | nlbwmon per-MAC bytes, rate = delta / poll interval (nlbw refresh is 30 s by default, so the rate is coarse) | ✅ coarse |
| · Uptime / Last seen | Wi-Fi `connected_time`; wired: none reliable | ⚠️ Wi-Fi only; wired "-" |
| Client panel Overview | all of the above + IPv6 list, lease expiry, hostname | ✅ |
| Client panel Insights | nlbwmon per-MAC history for the period; protocols via `nlbw -g mac,proto` (port-based names from `/usr/share/nlbwmon/protocols`) | ✅ |
| Client panel Settings | static lease (uci dhcp host), block (firewall rule), kick (hostapd del_client, already in the ACL) | ✅ M7 (writes need ACL + confirmation) |
| UniFi Devices list | **one row: this router** (type "Gateway", model G-2425G, IP, uptime, firmware). No switches or APs exist | ✅ honest single row; the "Status" column shows "Online"; no "Update Available" (we cannot tell) |
| Device panel port map | `luci getBuiltinEthernetPorts` + `network.device status` (carrier, speed, duplex) → a 4-square port strip (+ PON/WAN placeholder greyed "not available yet") | ✅ |
| Device panel radios | `luci-rpc getWirelessDevices` | ✅ (shows "Disabled") |
| Topology | Internet (cloud) → gateway 192.168.1.1 (upstream LAN router, a client of ours today) → **G-2425G** → ports → wired clients; radios → Wi-Fi clients | ✅ (today the "internet" path is via the LAN gateway; say so in the node label) |
| Ports page | 4 LAN ports: state, speed/duplex, rx/tx bytes + rates, errors, connected client(s) via FDB | ✅; PoE / STP / anomaly columns omitted |
| AirView | radios disabled; no spectrum data on the MT76 driver here | ❌ omit the nav item (re-add later as "Radios" if useful) |
| Insights › Flows | OpenWrt has no flow log (firewall logging is off) | ❌ omit; Insights = **Activity** only (nlbwmon: per client, per protocol, per period) |
| Insights › Activity | nlbwmon | ✅ |
| Admins | `admin/system/admin` (password, SSH keys) | ✅ as a Settings item, not a rail item |
| Logs | `log read` via luci (`admin/status/logs` syslog + dmesg) | ✅ restyled LuCI page or a small view with severity bars (syslog priority → 4-segment bar) |
| Settings › Internet | LuCI interfaces (WAN later; GPON page later) | ✅ via CBI |
| Settings › WiFi | LuCI wireless | ✅ via CBI |
| Settings › Networks | LuCI interfaces + DHCP | ✅ via CBI |
| Settings › VPN | luci-proto-wireguard | ✅ via CBI |
| Settings › Security / "Policy Engine" | firewall (zones, rules, forwards), adblock-fast | ✅ via CBI |
| Settings › System | system, admin, backup/flash, packages, reboot, LEDs, statistics, SQM, UPnP, DDNS | ✅ via CBI |
| Notifications / alarms | none | ❌ omit |

### 4.2 Client table columns (our order)
(dot) · Name · Vendor · Connection · Network · WiFi · Experience · Technology · IP Address · Activity ·
Download · Upload · Uptime (hidden by default).

"Customize Columns" stores the visible set in localStorage. On phone only Name, Connection and IP show.

---

## 5. Implementation plan

### 5.1 Principles
- **Tokens first.** Every colour and size in §2 becomes a CSS custom property in `cascade.css`. The app
  CSS uses only these tokens, so light and dark come for free.
- **One frame for everything.** The theme owns the header, rail, side-panel slot and properties-panel
  slot. App views and LuCI pages both render into it.
- **No build step.**
  - Plain ES modules in LuCI's `L.require` style.
  - The icon sprite is generated on the PC by `tools/mksprite.py` from Lucide (ISC), committed to git.
  - CSS is hand-written; `LUCI_MINIFY_CSS:=0` stays, and LuCI's JS minifier is optional.
- **No Ubiquiti assets.**
  - Icons: Lucide at `stroke-width: 1.25` on a 24 px grid, which reads like UniFi's thin line icons.
  - The device "images" are our own simple line drawings (router, switch, AP disc, laptop, phone, TV,
    generic), shipped as sprite symbols.
  - The brand tile holds the Cortex mark.
  - No UniFi wordmark; the header text is the hostname (or "Network").

### 5.2 Navigation structure

**Rail, top group** (our own icons; hover labels as in UniFi):

| # | Label | Target | Notes |
|---|---|---|---|
| 1 | Dashboard | `admin/dashboard` | made the default landing page (menu `admin` alias + order) |
| 2 | Topology | `admin/topology` | |
| 3 | Devices | `admin/devices` | new view; single "this router" row (UniFi calls it "UniFi Devices"; we say "Devices") |
| 4 | Client Devices | `admin/clients` | |
| 5 | Ports | `admin/ports` | new view |
| 6 | Insights | `admin/insights` | new view (nlbwmon Activity); hidden if nlbwmon is not installed |

**Rail, bottom group** (after a divider):

| # | Label | Target |
|---|---|---|
| 7 | Settings | `admin/settings` → the settings frame with every LuCI category |
| 8 | Logs | `admin/status/logs` (restyled) |

The user menu (avatar, top-right) holds Appearance (Light / Dark / System), Reboot and Log out.

**Settings nav (220 px column)** is built by `menu-cortex.js` from the live LuCI menu tree, using a
mapping table:

| Settings group | LuCI nodes |
|---|---|
| Overview | `admin/status/overview` (restyled LuCI overview) |
| WiFi | `admin/network/wireless` |
| Networks | `admin/network/network`, `admin/network/dhcp`, `admin/network/dns`, `admin/network/routes` |
| Internet | `admin/network/network` filtered to WAN (later the GPON page) |
| VPN | `admin/network/wireguard` / proto pages, `admin/vpn/*` |
| Security | `admin/network/firewall/*`, `admin/services/adblock-fast` |
| Traffic | `admin/network/sqm`, `admin/services/nlbw`, `admin/statistics/*` |
| Services | `admin/services/*` not mapped above (UPnP, DDNS…) |
| System | `admin/system/*` (System, Administration, Software, Startup, Scheduled Tasks, LED, Backup/Flash, Reboot) |
| Status | `admin/status/*` not mapped elsewhere (routes, processes, realtime graphs, channel analysis) |
| Other | **anything unmapped**, automatically, so third-party apps never disappear |

Third-level LuCI tabs (e.g. Interfaces / Devices / Global options) render as the capsule tab switch at
the top of the content, as UniFi does with System "General | Backups".

### 5.3 Files

**luci-theme-cortex**

| File | Change |
|---|---|
| `ucode/template/themes/cortex/header.ut` | **Rewrite the markup**: `#u-header` (brand tile, app label = hostname, `#indicators`, user-menu button); `#u-rail` (`ul` top + `ul` bottom); `#u-side` slot (settings nav or view filter panel) with a collapse handle; `#u-main` (`#maincontent`); `#u-panel` slot (properties panel); a dimmer for phone sheets. Keep the mode bootstrap script and the banners (restyled to slim alert bars). `has_sub` server logic is kept to reserve the settings column without layout jump |
| `footer.ut` | Keep. Move the LuCI version line into the Settings nav footer (11 px, like "Network 10.6.109") |
| `sysauth.ut` | Restyle to the UniFi login layout (gradient, centred mark, 340 px form, bordered 34 px inputs, full-width blue button). Low priority (there is no root password today, so no prompt) |
| `htdocs/luci-static/cortex/cascade.css` | **Rewrite.** Sections: (1) tokens light/dark from §2; (2) frame (header/rail/side/panel/phone strip); (3) primitives: capsule tabs, segmented, search input, inputs/selects, checkbox/radio/toggle, buttons (primary/secondary/text-link), chips, status dot, tooltip, alert bar, empty state, bordered box, k/v row, table; (4) LuCI/CBI mapping (§5.5); (5) the bootstrap-derived structural widget rules (dropdown, dynlist, table→cards) kept |
| `htdocs/luci-static/resources/menu-cortex.js` | **Rewrite rendering**: rail from the fixed rail map + LuCI menu (hide what is not installed), tooltips, active state from `L.env.requestpath`, the settings nav built from the mapping table + "Other", capsule tabs for level-3, user menu, phone icon strip, side-panel collapse state (localStorage). Keep `ui.menu.load()`, the mode switch and the scrim |
| `htdocs/luci-static/cortex/icons.svg` + `tools/mksprite.py` | Regenerate: Lucide subset with rail/settings icons (gauge/dashboard, git-fork/topology, router/devices, monitor-smartphone/clients, ethernet-port/ports, chart-column/insights, settings, scroll-text/logs, wifi, network, globe, shield, lock, server-cog, user, sun, moon, monitor, x, chevrons, search, info, triangle-alert, binoculars, chart-bar, arrow-down/up, plug, ellipsis…) + **own** device glyphs (`d-router`, `d-switch`, `d-ap`, `d-laptop`, `d-phone`, `d-tv`, `d-generic`, `d-cloud`). Target ≤ 16 KB |
| `logo.svg` | Keep the Cortex mark (it is shown white in the blue tile) |
| `root/etc/uci-defaults/30_luci-theme-cortex` | Unchanged |
| `Makefile` | Update the description; licences unchanged (Apache-2.0, OFL-1.1, ISC) |

**luci-app-cortex**

| File | Change |
|---|---|
| `htdocs/luci-static/resources/cortex/data.js` | **Keep**. Add: `loadNlbw()` (per-MAC rx/tx/conns, totals, per-proto on demand) with rate deltas; per-port stats deltas; a `vendorHint(mac)` (locally-administered bit → "Private"); `experience()`; `seenHistory` in sessionStorage so devices that just went offline stay listed as offline for the session. Drop `useStyles()`/`icon()` duplication (they move to `ui.js`) |
| `cortex/ui.js` (new, ~15 KB) | Shared UniFi components: `Frame.setSide(node)`, `SidePanel` (capsule tabs, search, filter groups with counts, toggles, footer links), `Table` (columns, sort, hover/selection, status dot, pager, customise-columns, phone column set), `PropsPanel` (400 px, icon tabs, cards, k/v rows, close/Esc, focus trap on phone), `EmptyState`, `Chip`, `Dot`, `AreaChart` (SVG, aqua/purple series, grid, 9 px axes, range capsule), `Tooltip`, `fmt` helpers |
| `cortex/app.css` | **Rewrite**: only component styles not in the theme (charts, topology, port map, tiles). Token-only |
| `cortex/icons.svg` | **Delete** (use the theme sprite; ui.js falls back to a tiny inline set if the theme is not Cortex) |
| `view/cortex/dashboard.js` | **Rewrite**: left console column + widgets (Internet chart, Top Clients, Ports summary, Wi-Fi state, System) |
| `view/cortex/clients.js` | **Rewrite** with SidePanel + Table + PropsPanel; keep the filter/sort/kick logic |
| `view/cortex/topology.js` | **Rewrite**: SVG top-down tree, glyph nodes, junction dots, zoom toolbar, side panel (Topology / Ports view, label toggles) |
| `view/cortex/devices.js` (new) | Device list (one row) + device panel (port map, radios, system k/v, Reboot) |
| `view/cortex/ports.js` (new) | Ports table + side filters (status, speed) + per-port panel |
| `view/cortex/insights.js` (new) | nlbwmon Activity: period capsule, top clients / protocols tables, per-client drill-down → client panel Insights tab |
| `root/usr/share/luci/menu.d/luci-app-cortex.json` | Add devices/ports/insights/settings nodes; make `admin` default to `admin/dashboard`; `settings` = alias to the first mapped LuCI page |
| `root/usr/share/rpcd/acl.d/luci-app-cortex.json` | Add read: `file` exec `/usr/sbin/nlbw -c json *` (fixed argument patterns); `/usr/bin/rrdtool fetch /tmp/rrd/* *` (M5); `network.device status` is already there. Write (M7): `uci` set on `dhcp` (static leases), `luci-rpc`/`file` for block rules, existing `hostapd.*` `del_client` |
| `Makefile` | Depends: `+luci-theme-cortex` (soft: `+nlbwmon` optional via a runtime check, not a hard dependency) |

### 5.4 Shared behaviour details
- Polling via `poll.add`: dashboard 5 s, lists 10 s; paused when `document.hidden`; nlbwmon is read at
  most every 30 s (its own refresh).
- The properties panel is URL-addressable (`#client=AA:BB:..`), so back/forward and refresh keep it
  open, like UniFi's `?panel=` behaviour.
- Keyboard: Esc closes the panel; `/` focuses search.
- Tables are not virtualised; at most a few dozen rows on this box.

### 5.5 How standard LuCI (CBI) pages are restyled
All of this lives in `cascade.css`. LuCI markup is not changed; one small exception is in menu-cortex.js
(see the page-actions item).
- **Frame**: every non-app page gets the Settings layout (220 px nav column + content with 16 px padding).
  The `h2` page title becomes 15 px w600 text-1 (UniFi shows no titles; we keep a small one because LuCI
  pages rely on it), and `.cbi-map-descr` becomes 13 px text-3.
- **Tabs** (`.cbi-tabmenu`, `#tabmenu` level-3, `ul.tabs`): capsule switch (bg neutral-02, r8, p2,
  segments 28 px r6, active white + blue text).
- **Sections** (`.cbi-section`, fieldset): bordered box (divider, r4, p16), legend/h3 → 13 px w600 text-1.
  `.cbi-section-descr` → 11–13 px text-3.
- **Values** (`.cbi-value`): CSS grid `256px 345px` with a 40 px min row and a centred label;
  `.cbi-value-title` → 13 px text-2 with optional ⓘ for descriptions (desktop: description below the
  control in 11 px text-3); phone: label stacked above the control.
- **Inputs/selects/textarea** (`.cbi-input-*`, `select`, `.cbi-dropdown`): 32 px, 4 % ink tint, no border,
  r4, 13 px text-1; hover 7 %; focus 1 px blue border; invalid red border.
  - Checkbox: 16 px, border `#c2c6cb`, checked blue fill with a white tick.
  - Radio: same colours, round.
  - `.cbi-dynlist` rows use the same input style with text-link "add".
- **Buttons**:
  - `.cbi-button-apply` / `-save` / `-positive` / `.btn.primary` → filled blue 32 px r4 (white 13 px);
  - `.cbi-button-negative` / `-remove` → text-red link style (filled red only inside confirm dialogs);
  - `.cbi-button-edit` / `-action` / `.btn` → secondary (1 px neutral-04 border, transparent, text-2);
  - `.cbi-button-add` → blue text link "Create New" style.
- **Tables** (`.table`, `.cbi-section-table`): UniFi table (28 px header w600 text-1, 32 px rows, divider
  rules, no zebra, hover 2 %). Row action buttons shrink to compact secondary buttons, or icon buttons
  on phone. The existing table→cards collapse on phone is kept.
- **Page actions** (`.cbi-page-actions`): a sticky bottom bar on the content (bg depth-bg-1, top divider,
  shadow-superlow, right-aligned "Reset" text-link, "Save" secondary, "Save & Apply" primary).
  menu-cortex.js adds a `u-dirty` class when LuCI's `uci.changes` count > 0, so the bar is emphasised,
  mimicking UniFi's "Apply Changes".
- **Modals** (`#modal_overlay .modal`): r8, shadow-high, 600 px (`.cbi-modal` wide 800 px), dimmer 40 %
  black, title 15 px w600, footer right-aligned buttons.
- **Alerts** (`.alert-message`, `.notice`, `.warning`, `.error`): slim bar (4 % ink tint, r8, p 8 × 12,
  16 px status icon via a mask, 13 px text). The no-password banner becomes a single line with a
  "Set password" text link.
- **Status widgets on Overview** (`.cbi-progressbar`, `ifacebox`, `.zonebadge`, legends): progress bars
  become 4 px rounded tracks; ifacebox becomes a bordered box with its title in 11 px w600; zone badges
  become 4 px chips with a tinted background.
- **Spinners/tooltips** (`.spinning`, `[data-tooltip]`): blue ring spinner; tooltip in the UniFi dark
  bubble style.

### 5.6 Phone (≤ 768 px; the exact UniFi breakpoint was not measured)
- Header 50 px. The rail becomes a horizontal, scrollable icon strip (45 px) under it; the active icon
  is blue.
- The side panel is **collapsed by default** on phone. The "←|" handle becomes a "Filters (n)" button in
  a 40 px toolbar row above the table; opening it shows the panel as a left sheet over the content.
- Tables show 2–3 columns (Name with a sub-line "Port 2 · 192.168.1.100", plus a right value). The
  properties panel is a full-screen sheet with a close × (as UniFi's 412 px rendering does).
- Settings: the nav column becomes the first screen (a list); choosing an item opens the page with a
  "‹ Settings" back row.
- Dark mode first-class: `prefers-color-scheme` by default, with the user-menu override (unchanged
  mechanism).

### 5.7 Payload budget (raw bytes; uhttpd serves static files uncompressed)

| Asset | Today | Budget |
|---|---|---|
| `cascade.css` | 68.6 KB | ≤ 60 KB (target 45–50) |
| `icons.svg` (theme) + app copy | 19.7 + 19.7 KB | ≤ 16 KB, single copy |
| Google Sans woff2 (was Inter, 77.6 KB) | see theme LICENSE | has `zero`/`tnum`; cached after first load |
| `menu-cortex.js` | 6.7 KB | ≤ 12 KB |
| `cortex/ui.js` (new) | – | ≤ 18 KB |
| `cortex/data.js` | 14.3 KB | ≤ 20 KB |
| `cortex/app.css` | 23.2 KB | ≤ 15 KB (primitives move into the theme) |
| each view (`dashboard`/`clients`/`topology`/`devices`/`ports`/`insights`) | 4–15 KB | ≤ 15 KB each |
| First load of an app page (theme + app, excluding LuCI core ~208 KB) | ~230 KB | ≤ 210 KB |

Router-side cost: no new daemons. rpcd calls per dashboard poll stay ≈ today's (10 ubus calls + FDB
reads), plus one `nlbw` exec every 30 s. `rrdtool fetch` runs only when a 1D/1W range is selected.

### 5.8 Milestones
Each milestone ends with screenshots from `$SCRATCH/shoot.py --local` (serves theme/app files from the
source tree without installing) at **1440×900** and **412×915** (the reference viewport; update `SIZES`
to add `'phone412': (412, 915)`), in light and dark, laid next to the matching `unifi-ref` shot in
`$SCRATCH/compare/`. Pass criteria are measurable: the same `measure.js` is run on our page and the
numbers are diffed against the reference JSON (fonts, row heights, panel widths, colours) with a small
script (tolerance ±1 px, exact colours).

1. **M1 – Tokens + frame** (theme only).
   - `cascade.css` tokens + header/rail/side/panel slots + tooltip + user menu; `header.ut` +
     `menu-cortex.js` rewrite; new sprite.
   - Verify: on any page, header 50 px, rail 50+1 px, rail icon 24 px at a 44 px pitch, tooltip
     11/16 #2b2b2b, active icon #006eff/#4797ff, page bg #fff/#131416. Phone strip 45 px.
   - Compare against `dashboard-desktop-*.png` (frame only) and `dashboard-phone-dark.png` (header + strip).
2. **M2 – Settings frame + CBI restyle.**
   - Settings nav mapping + capsule tabs + form grid + inputs/buttons/tables/modals/alerts/page-action bar.
   - Verify on `admin/network/network`, `admin/network/wireless`, `admin/system/system`,
     `admin/network/firewall`, `admin/status/overview`, `admin/system/package-manager`, `admin/services/upnp`
     (all exist on the box), against `settings_networks-*`, `settings_wifi-*`, `probe-general.png`.
     Checks: label column 256 px, input 32 px 4 % tint, nav item 36 px active neutral + blue, no
     horizontal scroll at 412 px (`HSCROLL` check already in shoot.py), no console errors.
3. **M3 – Shared components + Clients.**
   - `ui.js` (SidePanel, Table, PropsPanel, EmptyState), `clients.js` rewrite, data.js nlbw + vendor hint
     + experience.
   - Verify against `clients_main-*`, `client-panel-*`: header 28 px w600, rows 33 px, 6 px dot, selected
     row 20 % blue, panel 400 px with shadow-high-left, 3 icon tabs, k/v rows 32 px.
4. **M4 – Devices + Ports.**
   - `devices.js` (single router row + panel with port strip, radios, system), `ports.js`.
   - Verify against `devices-*`, `gateway-panel-*`, `device-panel-*`, `ports-*`.
5. **M5 – Dashboard.**
   - Left console column + widgets + AreaChart (1h live; 1D/1W via rrd) + Top Clients tiles + empty states.
   - Verify against `dashboard-desktop-*`, `dashboard-phone-dark.png`.
6. **M6 – Topology.**
   - SVG tree top-down, glyph nodes, junction dots, zoom toolbar, side panel label toggles.
   - Verify against `topology-desktop-*`, `topology-phone-dark.png`.
7. **M7 – Insights + Logs + client actions.**
   - `insights.js` (nlbwmon Activity); the Logs page restyled with severity bars; client panel Settings
     tab (static lease, block, kick) with confirmations; ACL write rules.
   - Verify against `insights_*`, `syslog_main-*`.
8. **M8 – Login + polish + budget.**
   - `sysauth.ut` restyle; motion (panel slide 200 ms ease-out, fades 100–250 ms); a11y (focus ring
     #66a8ff, aria labels on icon-only buttons); payload check against §5.7; full crawl of every LuCI
     menu page (existing `crawl.py`) at both sizes and both modes for console errors and h-scroll.
   - Only then build packages (in a separate build tree or after the other agent is done; never `make` in
     `openwrt/` while it is busy) and install on the box.

---

## 6. Open questions and risks

1. **Fidelity vs legality.**
   - We copy layout, information architecture, interaction patterns, type scale and colour roles (facts we
     measured). We do **not** copy Ubiquiti's CSS files, icons, product photos, wordmark or the blue "U"
     tile glyph.
   - The blue brand tile is generic, but the mark inside is ours. If the owner wants even less
     resemblance, the tile can use the neutral header colour.
   - Device images are where UniFi's look leans most on proprietary renders. Our line glyphs will look
     simpler. That is accepted.
2. **Reference variant.**
   - The captures are the self-hosted "classic" chrome (50 px header/rail). If the owner pictures the
     console look (UniFi OS 56 px header, 44 px rail, an app switcher), M1 can switch to those two sizes
     with token changes only.
   - Network 11 changes on consoles were not captured.
3. **Phone UX.** UniFi's web app is desktop-first; at 412 px it keeps the 264 px filter panel, which is
   cramped. We deviate (collapsed filters, column reduction). The phone breakpoint (768 px) is our choice.
4. **LuCI coupling.**
   - Third-party LuCI apps with custom markup (e.g. statistics graphs, adblock-fast status, package
     manager) may need targeted CSS fixes. M2 and M8 crawl every installed page to find them.
   - The CBI grid (256/345 px) must not break pages that put wide widgets (tables, dynlists) in
     `.cbi-value-field`: let the field span the remaining width (`minmax(345px, 1fr)` capped at 720 px).
5. **Theme/app coupling.** If the owner switches to Bootstrap, the app views must still work. ui.js
   therefore loads the theme tokens only when present; otherwise it applies a small fallback token block
   + inline icons. Test once with Bootstrap in M8.
6. **nlbwmon accuracy and cost.**
   - Per-client rates are 30 s granular.
   - nlbwmon's conntrack accounting adds CPU on the EN7528 MIPS; it is already installed and
     running, so there is no new cost. If it is disabled later, the Activity/Download/Upload columns show
     "-" and Insights hides.
   - Exec ACLs must use fixed argument patterns (no shell).
7. **rrd history.** `/tmp/rrd` is lost on reboot, so 1D/1W charts start empty after each boot.
   Persisting the rrd to flash (12 MB overlay, UBI) costs writes. Default: keep it in RAM and show
   "Needs More Data" honestly.
8. **No WAN/GPON yet.** The "Internet" widgets describe the LAN-gateway uplink today. Once the GPON driver
   lands, `data.js` `trafficDevice()` must pick the PON/WAN netdev, and the Internet settings group should
   gain the GPON page. The topology's top node should then show the ONT link state.
9. **Vendor column.** No OUI database on the box. Options: (a) "-" and "Private" only (default); (b) ship
   a ~30–60 KB subset of common consumer OUIs; (c) an optional package with the full IEEE list (~1 MB, too
   big for the 12 MB overlay?). Owner to decide; plan assumes (a).
10. **Experience score.** UniFi's is proprietary (latency, retries, signal). Ours is a simple heuristic;
    label it as such in the column header tooltip so it is not mistaken for a measurement.
11. **Build tree contention.** Another agent uses `openwrt/`. Iterate with `shoot.py --local` (no package
    builds) until M8; then package builds need coordination.
12. **Reference refresh.** The scratchpad is tmpfs. To recapture after a reboot, run
    `uiscripts/unifi-run.sh` (needs the downloaded `unifi-dl/`, `jre-dl/`, `mongo-dl/` again: ~450 MB),
    then `u.py full.py` / `inter.py`. Keep `unifi-ref/` out of git (Ubiquiti's copyrighted UI).

---

## 7. Build log and decisions (Phase 2, 2026-12-01)

Decisions taken while building, with the owner unavailable. Each is easy to reverse.

### M1 – tokens and frame
- **CSS is now the source of truth in-tree** (`cascade.css`), hand-written. The old `--cx-*` names are kept
  only as aliases of the new `--u-*` tokens, so the kept widget rules (dropdown, dynlist, ifacebox,
  file browser) and third-party pages keep working. Bootstrap's variable names are still exported.
- **Page kind is decided on the server** in `header.ut` (`u-k-app` dashboard/logs, `u-k-side` Cortex
  views with a 277 px filter panel, `u-k-set` everything else with the 220 px settings navigation), so
  the frame does not jump when `menu-cortex.js` runs.
- **Sprite symbols carry no stroke attributes**; `.cx-icon` sets stroke in CSS, so the rail draws the
  same Lucide icons at 1.25 px (UniFi's thin look) and buttons at 1.5 px. Lucide 1.84.0 subset plus our
  own `d-*` device glyphs (gateway, router, switch, ap, laptop, phone, tablet, tv, server, generic,
  cloud), 14.1 KB.
- **Brand tile** is a generic blue gradient with our own white Cortex glyph (`logo.svg#glyph`). App
  label = hostname, model in its tooltip.
- **Rail icons**: Dashboard `gauge`, Topology `waypoints`, Devices `router`, Client Devices
  `monitor-smartphone`, Ports `ethernet-port`, Insights `chart-column`, Settings `settings`, Logs
  `scroll-text`. A rail item is only drawn when its menu node exists, so the rail grows as milestones
  add views.
- **Settings groups** (menu-cortex.js `GROUPS`): Overview, WiFi, Networks, Internet, VPN, Security,
  Traffic, Services, System, Status, Other. "Internet" holds Diagnostics and Dynamic DNS until a
  WAN/GPON page exists (the plan's "interfaces filtered to WAN" cannot be done without patching LuCI).
  The active group expands to list its pages (a hybrid of UniFi's flat list and LuCI's two levels).
  A search box filters groups and pages. LuCI and OpenWrt versions moved to the nav footer and the
  user menu; the page footer is gone.
- **Phone**: the settings nav is a left sheet opened from a 40 px "☰ Settings › Group › Page" bar,
  instead of a separate list screen (no extra view needed).
- **Forms use UniFi-style square checkboxes**, not the old toggles; toggles (`.u-toggle`) are for
  the views' side panels.
- **Buttons**: secondary (bordered) by default. Filled blue only for `important`, `positive`,
  `.btn.primary` and the page-action Save & Apply; "Add"/create buttons are blue text links like
  "Create New"; destructive buttons are red text.
- **Table and grid sections** (`.cbi-tblsection`) sit in a bordered 8 px box; typed sections are flat
  with a 13 px title, as in UniFi's settings.
- The page-actions bar is pinned to the bottom of the content and gets a blue top rule while LuCI
  reports unsaved changes (`:has()` on the uci-changes indicator, no JS).

### M2 – settings frame and CBI restyle
- Flat (typed) sections are indented 16 px under the page title, like UniFi's settings forms; grid and
  table sections keep the bordered box.
- `.cbi-button-apply`/`-save` are filled blue **only** in the page-actions bar (LuCI uses the same
  classes for things like "Sync with browser"); inside table rows even `important` buttons are drawn as
  secondary buttons with blue text, so a list of wireless radios is not a wall of blue.
- Phone: a flag (checkbox) sits on its label's line instead of under it.
- LuCI's `ui.menu.getChildren()` replaces an alias node's children with its target's, which hid
  "System Log | Kernel Log". The capsule tabs are built from the raw menu tree instead.
- Crawl (49 menu pages, desktop dark and 412 px light): no console errors, no horizontal scroll. The
  only hit was `admin/system/leds` during an rpcd reload caused by the deploy itself (transient).

### M3 – shared components and Client Devices
- `cortex/ui.js` (Table, Panel, side panel, capsule, search, filter groups, checks, toggles, links,
  empty state, cards, key/value rows, area chart) is shared by all views. `data.useStyles()` now
  returns a promise and views wait for `app.css`, so nothing flashes unstyled.
- The app's duplicate `icons.svg` is deleted; `data.icon()` uses the theme sprite at
  `/luci-static/cortex/icons.svg` (derived from `L.env.resource`), so icons also work when another
  theme is selected, as long as luci-theme-cortex is installed. The app now depends on it.
- **Client table** (UniFi order): dot · Name · Vendor · Connection · Network · WiFi · Experience ·
  Technology · IP Address · Activity · Download · Upload; Channel, MAC Address, Data Usage and Uptime
  are available under Customize Columns (stored in localStorage, as are sort and folded groups).
  Phone shows dot · Name (with a "Port 1 · 192.168.1.100" sub-line) · Activity.
- **Filters** are generated from the data (Status, Connection, Networks, Ports, Vendors, Link Speeds);
  a group only appears when it has values. Signal/usage range sliders, Groups and VLANs are omitted (no
  data behind them on this box).
- **Vendor**: "Private" for locally administered MACs, otherwise "-" (no OUI database, plan §6.9 (a)).
- **Experience** is a heuristic and says so in the column's tooltip and in the panel.
- **Activity / Download / Upload** come from nlbwmon (`nlbw -c json -g mac`, exec ACL with the fixed
  argument list). Rates are computed from the last two *different* readings, so they step every 30 s;
  the first load shows "-" until a second reading exists. nlbwmon only counts traffic that leaves
  the local networks.
- Offline devices: a MAC seen earlier in the same browser session stays listed, greyed, as offline
  (sessionStorage), instead of silently disappearing.
- One row per MAC, the link-local-only "Show" note and IPv4-first addressing are unchanged from
  data.js. The panel is addressable as `#client=<MAC>` and closes with Esc.

### M4 – Devices and Ports
- **Devices** lists exactly one row, this router (type glyph "gateway", model, OpenWrt release,
  Online, LAN IP, uplink = the port and speed the upstream gateway is seen on, parent = that gateway,
  2.4/5 GHz channel or "Off", client count, uptime). No "Update Available": we cannot know.
- Device panel: identity + "Port Manager" (→ Ports), a port map (four LAN squares coloured by speed:
  FE lime, GbE green, >1 G blue, outline = disconnected) plus a dashed **P** square for the PON/WAN
  port that does not exist yet, firmware/kernel/IP/MAC/uptime, an Uplink card with live down/up
  activity from the uplink device counters, and radios. Insights tab = memory/storage/tmpfs/load;
  Settings tab = links to the LuCI pages (System, Interfaces, Wireless, Backup/Flash, Reboot). The
  panel never reboots or changes anything by itself.
- **Ports**: Port · Interface · Status · Link Speed · Duplex · Connection (clients behind the port from
  the bridge FDB) · Download/Upload (rate from counter deltas, every 5 s; a switch port's TX is the
  client's download) · totals · Errors (· Drops hidden). PoE, STP and anomaly columns are omitted (no
  such data). Filters: Status (In Use / Not Connected), Link Speed, Role. `#port=lan1` opens a port.
- Menu titles now match the rail: "Client Devices"; new nodes `admin/devices`, `admin/ports`.

### M5 – Dashboard
- Layout as UniFi: a 280 px console column (this router with its device chain: gateway 1 — ports in
  use ⋯ radios on ⋯ clients online; Gateway IP, LAN IP, uptime, release/model; Data Usage and live
  Throughput; a System card with memory/storage bars and load) and a main column with the throughput
  chart and widgets (Top Clients tiles, Ports strip, WiFi). One column below 1000 px.
- **All three chart ranges (1h / 1D / 1W) come from collectd's rrd** (`rrdtool fetch` on
  `/tmp/rrd/<host>/interface-<dev>/if_octets.rrd` at 30 s / 300 s / 2100 s resolution, matching the
  RRAs luci-app-statistics creates), so the 1h view is filled on first load instead of only while the
  page is open. ACL: `/usr/bin/rrdtool fetch /tmp/rrd/*` (read-only subcommand). The rrd stays in RAM
  (plan default): fewer than 5 points shows "Needs More Data" with the reason.
- The traffic source is `trafficDevice()` (today the LAN bridge, labelled "LAN · br-lan"); on the LAN
  bridge the router's TX is what clients download, so the series are swapped there. When a WAN/PON
  netdev exists the chart follows it without code changes.
- Latency/packet-loss and "Connections" chips are omitted (nothing measures them); Top APs, TX
  retries and the signal histogram are replaced by a WiFi widget that says "WiFi is off" with a link
  while both radios are disabled.
- "Data Usage" (UniFi: Monthly Data Usage) is the nlbwmon period total over all clients, with a
  tooltip saying so.

### M6 – Topology
- Top-down SVG tree: Internet → upstream gateway (from data.js `gateway` client, link label = port and
  speed it is seen on) → this router → ports in use and enabled radios → clients behind each. Wired
  clients the bridge FDB has not placed on a port hang directly off the router.
- Tidy layout (equal leaf slots, parent centred over children), orthogonal links, a blue junction dot
  under every parent that folds/unfolds its branch (shows "+N" when folded; remembered in
  localStorage). Pan by dragging, wheel zoom at the cursor, and a Fit / + / − toolbar bottom-left.
  Nodes link to the client, port or device panel.
- Side panel: Client Devices and Unused Ports toggles, Labels (IP address, link speed), Expand All.
  "Infrastructure" view, Show Internet Traffic and STP labels are omitted (single device, no data).
- The canvas height is set from JS so it fills the window below the password banner.
- Theme fix found here: `.u-toggle` switches were being drawn as square checkboxes by the generic
  checkbox rule; the switch rules now come after it.

### M7 – Insights, Events, client actions
- **Insights** (`admin/insights`, shown only when `/usr/sbin/nlbw` exists) = UniFi "Activity" only.
  One query, `nlbwmon-action download -g mac,proto,port` (the same validated wrapper luci-app-nlbwmon
  uses; read-only ACL), aggregated client-side into a **Clients | Applications** capsule. Application
  names come from `/usr/share/nlbwmon/protocols` (proto/port), else "TCP/8443". Period select lists
  committed periods (`nlbwmon-action periods`); the current period refreshes every 30 s. Totals strip
  (Download, Upload, Connections, Period) above a sortable table with a Share bar. The router's own MACs
  are named after the hostname; nlbwmon's 00:00:00:00:00:00 bucket is shown as "Unattributed".
  Flows (blocked/threat flow log) is omitted: OpenWrt has no flow log.
- **Events** is a new first tab `admin/status/logs/events` next to LuCI's System Log and Kernel Log (those
  stay untouched). The Logs rail icon opens Events when it exists. `logread` (exec ACL, no arguments) is
  parsed into Category (facility → System/Services/Security/…) · Event (program) · Description ·
  Severity (4-segment bar: info green 1, notice yellow 2, warning orange 3, error+ red 4) · Date/Time
  ("Today at …"). 24 px rows, newest first, capped at 500 rendered rows; filters for severity, category
  and program, a minimum-severity segmented control, refresh every 15 s. The time-range capsule is
  omitted (the ring buffer only holds a few hours).
- **Client actions** (client panel → Settings tab):
  - *Fixed IP*: reserve / update / remove a `dhcp host` (name, mac, ip; IPv4 validated, duplicate IP
    refused).
  - *Block*: confirmation modal, then a `firewall rule` (src `*`, src_mac, dest `*`, REJECT, name
    "Block <name>"); *Unblock* removes it. It only takes effect for traffic routed by this box (today the
    box is a bridged LAN device; it matters once it is the gateway).
  - *Disconnect*: Wi-Fi clients only (`hostapd.<if> del_client`, immediate, confirmation modal).
  - **Decision:** fixed IP and block are **staged** as UCI changes (`uci.save()` + the header's
    "Unsaved Changes" counter), not applied directly, so they go through LuCI's Save & Apply with its
    rollback. Block/fixed IP are disabled for the upstream gateway.
  - ACL: read `uci` dhcp/firewall; write `uci` add/set/delete/order/rename on dhcp and firewall.
  - Tested only on the synthetic MAC 02:C0:FF:EE:00:01 injected as a session-seen client: invalid IP
    rejected, reservation and block staged (10 changes, indicator shown), unblock/remove staged, then
    everything reverted through LuCI's revert and the session logged out. The box's dhcp and firewall
    config were checked afterwards: unchanged.
- Theme: Logs is a side page when on the Events tab; side-page capsule tabs got a 16 px gutter.

### M8 – Login, budget, verification
- **Login** (`sysauth.ut`): full-bleed navy→black gradient in both modes, centred logo tile, hostname
  in 24 px light grey, "model · OpenWrt version" in 11 px grey, a 340 px form with labels above
  bordered 34 px inputs and a full-width blue uppercase "LOG IN" button. Auth plugin fields, messages
  and assets are rendered as before. No "Remember me" (LuCI has no such option). There is no reference
  capture of the vendor's login page; the layout follows §1.11.
- **Old view CSS removed**: the pre-Cortex dashboard/topology/drawer rules (`.cx-*`, about 23 KB) are
  gone from `app.css`. When another LuCI theme is active, `useStyles()` adds `body.u-fallback`, which
  sets light tokens so the views keep their colours (the theme primitives are not duplicated).
- **CSS minification**: csstidy stays off (it mangles custom properties and `:has()`); instead both
  Makefiles strip comments (keeping the `/*!` licence header) and insignificant whitespace with a perl
  one-liner in `Build/Prepare`. Nothing else is rewritten. JS and ucode use LuCI's standard jsmin and
  utmin.
- **Payload (built packages, bytes on the box)**: see the table in the final report; every file is
  inside its budget.
- **Verification**: the built (minified) payload was copied to the box and every menu page crawled in
  dark/1440 and light/412 (no console errors); Save & Apply was exercised on System → Hostname
  (changed to a temporary name, applied, confirmed with `uci get` and `/proc/sys/kernel/hostname`,
  set back to the original name and applied again); the login page was checked with a wrong user (error
  shown) and with root (lands on the dashboard).
- No "UniFi"/"Ubiquiti" text is left in any shipped file (the two source comments that named the plan
  file were reworded).

### M8b – Phone breakage report (owner, Android Chrome dark)
- **Cause: cache mixing.** Theme and app assets had fixed URLs (LuCI only appends `?v=<luci version>`,
  which does not change when our files do), so the phone combined cached old CSS/JS with new templates.
  **Fix**: `header.ut` computes a stamp at render time, `cxv = <pkgs_update_time>-<hex of the sum of
  mtime+size>` over cascade.css, icons.svg, logo.svg, menu-cortex.js and every file in
  `resources/cortex/` and `resources/view/cortex/`. Every theme URL carries `?v=<cxv>`, and an inert
  `<script type="text/plain" src=".../luci.js?v=<cxv>">` placed before LuCI's own luci.js tag makes
  `L.env.resource_version` equal the stamp (luci.js reads its version from the first `luci.js` script
  tag), so every `L.require` view/module URL and our app.css/icons URLs change too. The stamp changes
  on package install (apk db mtime) and on a hot copy (file mtimes), so no build step is needed. The
  font keeps a fixed `?v=4.001` (it never changes). Verified with a persistent Chrome profile: deploy
  3b678bd, browse, deploy new, plain reload → every Cortex URL is the new one, the new UI renders.
- **Atomic deploys**: files are staged in `/tmp/cortex-stage` on the box and swapped in with one
  `cp -a … && rm -rf /tmp/luci-*` command, once per milestone.
- **Letters split apart** ("Po rt 1"): Chrome positions glyphs on whole device pixels at fractional
  scale factors (2.625) with hinting on; the full Inter shows the same, so it is not the subset.
  `text-rendering: geometricPrecision` on `html` fixes it.
- **Interface pictograms**: LuCI's detailed port/bridge/wifi drawings turn to mush at 20 px; the theme
  swaps them via CSS `content: url()` for our own line glyphs in `cortex/ifc/*.svg` (Lucide-derived,
  ISC). Disabled/down states are dimmed.
- **No-password banner**: one 32 px line ("No password set!" + "Set password ›"); the explanation is
  hidden at ≤ 768 px.
- **Sweep** (every menu page, 412×915 @2.625 is_mobile dark and light, 1440×900 dark): no horizontal
  scroll, no element outside the viewport, no console errors except adblock-fast's own probe for its
  Chrome extension (upstream code). Fixed on the way: checkbox rows with a long description squeezed
  the label to one letter per line (SQM "Enable debug logging", uhttpd); the field box now uses
  `display: contents` so the description takes its own row. Wireless overview radio badges are
  icon-only on phones.

### Client identification (cortex-clientid integration)
- `data.js` calls `cortex.clientid list` (ubus) with every snapshot; when the object is missing or
  denied the call resolves to null and everything works as before (`snap.identify == false`).
- Name precedence: alias > identified name (the backend already puts the alias first) > DHCP lease /
  host hint hostname > IP. The lease hostname stays available as `c.hostname` (Hostname row; also the
  name used for a new DHCP reservation). The link-local-only rule still uses lease/hint data only, so
  the backend naming a device does not change which MACs are listed.
- Vendor: backend vendor, "Private" when `vendor_source == private`, else the local randomised-MAC hint.
- Icons: `icon` key, else `class`, mapped to our own device glyphs (sprite `d-*`, drawn for this theme:
  desktop, streaming, speaker, console, printer, camera, iot, watch added). `network` uses the switch
  glyph; `unknown` falls back to the name heuristic. Table, panel, dashboard top clients and topology
  all use `c.kind`, so they pick this up.
- Panel Overview shows Model and Operating System. Panel Settings has a "Name & Icon" card (name input,
  14-icon picker, Save, "Use detected" when an alias exists) that calls `set_alias` / `del_alias`
  directly (it is the backend's own store, not UCI, so it applies at once). Without the backend the card
  says to install cortex-clientid.
- ACL: `luci-app-cortex` also grants `cortex.clientid` list (read) and refresh/set_alias/del_alias
  (write), so it works whether or not the backend's own ACL group is present.
- Tested against a mocked ubus object in the browser (the backend is not on the box yet): names, icons,
  vendor, OS rows, and a UI rename + reset of the synthetic MAC 02:00:5E:10:00:99 (calls captured:
  `set_alias {mac, name, icon, class}`, then `del_alias {mac}`); nothing was written on the box.

### M9 – Native settings pages
- **Menu**: `admin/settings/{overview,wifi,networks,internet,security,system}` (luci-app-cortex views
  `cortex/set/*.js`). When they exist the theme's settings nav lists them first (UniFi order), then a
  divider and **"Advanced (LuCI)"**, which expands on any LuCI page into the previous groups (WiFi,
  Networks, …, Other) with their pages, so nothing becomes unreachable. Search covers both. The rail's
  Settings icon opens Settings › Overview. Without the app, the nav is unchanged.
- **Saving**: editors never write directly. Save = `uci.set` + `uci.save()` (staged, shows LuCI's
  Unsaved Changes indicator); **Apply Changes** = the same, then `ui.changes.apply(true)`, which is
  exactly what LuCI's Save & Apply does (rollback if the browser loses the router). `set.put()` only
  records a change when a value really differs, so opening and saving an unchanged item stages
  nothing (tested for every editor). Options a page does not show are left alone.
- **Shared module** `cortex/set.js` + `cortex/set.css` (loaded only by settings pages): bordered
  boxes with collapse, list tables, two-column form (256 px label / 345 px control, 40 px pitch;
  stacked on phones), validation with inline errors, dependent rows, an "Advanced" fold, segmented
  chips, and the editor page (back chevron, title, sticky Cancel / Save / Apply Changes bar).
- **WiFi**: one row per WiFi name (OpenWrt keeps one wifi-iface per radio; they are grouped by SSID):
  Name, Network, Radios (band chips, grey when that iface is disabled), Security, Clients, Status.
  Editor: Name, Password, Network, Radios (2.4/5 GHz checkboxes; adding a band creates a wifi-iface on
  that radio, removing deletes it), Enabled; Advanced: security protocol (WPA2, WPA2/WPA3, WPA3,
  Enhanced Open, Open; the box's wpad-basic-mbedtls 2.12 supports SAE and OWE and mt76 is MFP-capable; no
  Enterprise modes, which need the full wpad), hide name, client
  isolation, PMF (follows the protocol when it changes: WPA3 and Enhanced Open Required, WPA2/WPA3 Optional, WPA2 Disabled;
  WPA3/OWE refuse anything but Required), DTIM. Band steering is
  not offered: it needs usteer/DAWN, which the image does not have. A **Radios** box lists each
  wifi-device; its editor: Enabled (with a warning), Channel (iwinfo freqlist, restricted channels
  hidden), Channel Width chips read from iwinfo htmodes: HT20/40 on the MT7603E (2.4 GHz, 11n), VHT20/40/80 on the
  MT7663 (5 GHz, 11ac). No HE/EHT modes are offered (neither radio has them), and nothing wider than 80 MHz even
  though mt76 advertises VHT160/80+80 (a wider value already configured is kept and shown), Transmit Power
  (txpowerlist), Country code. An info strip says when all radios are off.
- **Networks**: static interfaces that are not WAN-type and not in the wan zone. Columns as UniFi
  (Name, Router, Subnet, IPv6 Subnet, DHCP, IP Leases, Available). Editor: Gateway IP/Subnet (CIDR,
  stored as ipaddr + netmask), DHCP mode (server/none), range start/end as addresses (stored as
  start/limit), lease time, DNS auto/manual (dhcp_option 6); Advanced: IPv6 prefix delegation with
  size, RA, DHCPv6, and for existing networks the upstream gateway and the router's own DNS (the box
  uses the LAN gateway). New networks: name, optional VLAN ID → device `br-lan.<id>` (empty = WiFi-only
  network), firewall zone (default lan). LAN cannot be removed here.
- **Internet**: interfaces in the wan zone with a WAN protocol. The box has none, so the page shows
  the honest empty state ("reaches the Internet through 192.168.1.1 on LAN") plus Create New. Editor:
  DHCP / Static IP / PPPoE, Port (built-in ports; the chosen port is taken out of br-lan, with a
  warning), VLAN ID (device `<port>.<id>`), static address/gateway, PPPoE user/password, DNS
  auto/manual, IPv6 (a `<name>6` DHCPv6 interface, or `ipv6 auto` for PPPoE), MTU. Removing a WAN gives
  its port back to br-lan when nothing else uses it. Creating one shows a note that LuCI rolls back
  if access is lost.
- **Firewall & Security**: Port Forwarding (redirect/DNAT: From zone, protocol, port, forward IP and
  port; Advanced: destination zone, source IP limit), Traffic Rules (rule: action, protocol, source
  zone/IP/MAC, destination zone or "This router", IP, port; Advanced: IP version; new rules go last,
  the order stays a LuCI task), and a read-only Zones table linking to LuCI.
- **System**: capsule tabs General | Password | Maintenance (UniFi: General | Backups). General:
  Device Name, Timezone (luci getTimezones, writes zonename + timezone), NTP (Auto, servers, serve
  clients) and the theme choice (per browser). Password: warning when none is set, new/confirm, "Set
  Password" via `luci setPassword` (applied at once like LuCI's own page; **never used in testing**).
  The no-password banner links here (`#password`). Maintenance: Backup / Restore and Firmware Update
  (LuCI's flash page), Reboot (confirm modal, `system reboot`, then awaitReconnect; not clicked in
  testing), links to LEDs (7 configured; the box exposes no brightness control), Scheduled Tasks and
  LuCI's System page.
- **Overview**: collapsible boxes Networks, WiFi, Internet, VPN Server (WireGuard interfaces), each
  with Create New / Manage.
- ACL additions: uci read wireless/system, write network/wireless/system; ubus luci getTimezones,
  getLEDs, setPassword; iwinfo freqlist/txpowerlist; system reboot.
- **Testing** (all stage-only, then reverted with LuCI's revert): no-op save on the existing WiFi,
  radio, LAN, a traffic rule and System → 0 changes; WiFi create (2 wifi-iface, 14 changes), network
  create (VLAN 77, DHCP range, zone list), WAN create (PPPoE on lan4.7, lan4 out of br-lan), port
  forward create; password validation. The only applied change was System → Device Name via our Apply
  Changes button (a temporary name, then back to the original), which showed LuCI's apply
  countdown and confirmed. Radios were never enabled; no network/firewall/wireless change was applied.

### Performance pass (round trips and server time)
Measured with Playwright on the LAN, Chromium emulating +100 ms per request (CDP), 3 runs, median time
until the view has rendered. *cold*: browser cache and our module cache empty; *warm*: the same page
again; *tab*: a new tab in the same session (the usual way the UI is opened from a bookmark).

| Page | cold before → after | warm before → after | new tab before → after |
|---|---|---|---|
| Dashboard | 1426 → 720 ms | 1362 → 395 ms | 1925 → 625 ms |
| Clients | 1429 → 697 ms | 1347 → 378 ms | 1927 → 624 ms |
| Settings › WiFi | 1576 → 841 ms | 1495 → 513 ms | 2060 → 791 ms |
| System (LuCI CBI) | 1907 → 1283 ms | 1824 → 774 ms | 2170 → 902 ms |

Warm transfers fell from ~270 KB to ~25 KB per page. Findings and changes:
- **Nothing was cached.** Chromium keeps nothing in its HTTP cache for a site whose certificate it
  does not trust (the router's self-signed one), so every page fetched every module again, one
  dependency level at a time (luci.js → ui/rpc/form → validation/uci/fs → view → cortex modules →
  ubus: 5–6 sequential round trips before the first data request). Over plain HTTP the same XHRs are
  cached, so it is the certificate, not uhttpd's headers.
- **Module cache** (header.ut, inline before luci.js): luci.js loads every module with a GET XHR of
  `<resources>/<name>.js?v=<version>`; the script answers those from localStorage (keyed by the full
  versioned URL, purged when the version changes) and prefetches the missing ones in parallel at
  once, sharing the in-flight request with luci.js. The module list for the current view is computed
  on the server by following the `'require'` lines (cached in /tmp per version and view). A
  `<link rel=preload as=script>` starts luci.js first. Only versioned `.js` GETs under the resource
  path are touched; without localStorage the page still prefetches and works.
- **Session data per tab**: LuCI keeps the menu (admin/menu, ~0.5 s of server time), the feature list
  (luci getFeatures, ~0.6 s) and the preload list in sessionStorage, so every new tab paid ~1.2 s.
  They are now also kept in localStorage per session (hashed id) and version and seed a new tab;
  when the menu must be fetched, the request starts in the head instead of after ui.js.
- **Translations** are inlined in the page instead of a separate `admin/translations` CGI request
  (~0.2 s of server time on the critical path).
- **Data**: one batched ubus request per page. `luci-rpc getWirelessDevices` (≈130 ms, it runs iwinfo
  for every radio even when off) is replaced by `network.wireless status` plus `iwinfo info` for
  running interfaces only; the bridge forwarding table goes out in the first batch, and the bridge
  port numbers are remembered per session. Views no longer load everything twice (LuCI's poller runs
  every function once when it starts; `data.poll` skips that run).
- **Server**: each LuCI page is a CGI process that loads the whole dispatcher (~0.2 s CPU here). With
  uhttpd's ucode handler (package uhttpd-mod-ucode, which LuCI supports out of the box) the same pages
  take ~0.12 s (tested with a temporary second uhttpd instance on another port, then removed). Added
  to the image config with a uci-defaults script; takes effect with the next firmware.
- Not changed: uhttpd cannot send Cache-Control or gzip; TLS is 1.3 with 20 s keep-alive; LuCI's own
  CBI pages still make 4–5 sequential ubus requests (luci-base code).

### Fibre (GPON) and Phone (FXS) pages
Both pages are read-only and say plainly what does not work yet. The data comes from a small rpcd
ucode plugin, `cortex.hw` (luci-app-cortex `root/usr/share/rpcd/ucode/cortex-hw.uc`), which only reads
files and never touches GPIOs, I2C, registers or `/dev/mem`.
- **Settings › Internet › Fibre (GPON)** (also linked from a "Fibre (GPON)" row on the dashboard):
  - A warning that fibre WAN is not supported yet. It turns into a notice once a PON netdev or the
    xPON module shows up.
  - The ONT identity from the factory record in the `ri` flash partition (found by name in /proc/mtd;
    first 256 bytes, layout from `gpon/tools/ri_parse.py`): vendor ID, model, part number, hardware
    version/ICS/variant, and whether the record checksum is valid.
  - The GPON serial is masked (vendor ID + dots). The full value is fetched only when **Show** is
    clicked (`gpon_serial`, a separate method). The PLOAM password, SLID, MACs, Wi-Fi keys and the
    `bosa` calibration are never read out.
  - A progress checklist (done / next / needs the owner / needs a fibre line), linked to the sections
    of notes/research/gpon.md on GitHub.
- **Settings › Phone** (new rail entry):
  - If the `g2425g-fxs` package is missing (images older than the FXS build), an empty state says the
    phone port arrives with the next firmware update.
  - Otherwise it shows the service (`g2425g-fxs.main.enabled`, rc.d link), the bring-up stage
    (`mode`), the device-tree node status, whether `reset-gpios` is present, the firmware file names
    in /lib/firmware/airoha-voice, the voice modules from /proc/modules and any /dev/en75xx-fxs*
    device.
  - The bring-up checklist from notes/research/fxs.md §8 ticks off what it can see.
  - The controls (identify test, start, start at boot) are shown disabled: "needs physical access and
    the owner's sign-off". Each step is run over SSH as described in the notes.

### Policy Engine (zone-based firewall on fw4)
UniFi Network 9/10 has a "Policy Engine" with Zones, a zone matrix and Firewall Policies. fw4 is
zone-based already, so this is a view and editor over `/etc/config/firewall`: new rail section
**Settings › Policy Engine** with **Zones** and **Firewall Policies** (luci-app-cortex `cortex/fw.js`,
`view/cortex/set/zones.js`, `view/cortex/set/policies.js`). The settings navigation lists the section's
pages under a caption, so it gets no tab strip.
- **Names:** `lan` is Internal, `wan` is External, zones whose networks are all VPN protocols are VPN,
  others are capitalised; the router itself is Gateway. The fw4 name stays visible as a sub-line.
- **Matrix verdicts** follow fw4's chains (`/usr/share/firewall4/templates/ruleset.uc`):
  S→Gateway is S's `input`, Gateway→D is D's `output`, S→S is S's `forward`, and S→D is Allow when a
  forwarding exists, otherwise the global `defaults.forward`. A blocked direction whose reverse is
  allowed shows **Allow Return**, because established/related traffic always passes. Cells count the
  rules and port forwards between the pair (`*` matches every zone but Gateway). A cell opens the
  pair's default control (zone policy or forwarding) and filters the policy table below; Create
  Policy is prefilled with the pair.
- **Policies:** fw4 rules in order, port forwards (read-only; they link to Firewall & Security) and
  the built-in zone verdicts and forwardings (lock icon). Filters: IPv4/IPv6/Built-In/Custom, source
  and destination zone. Reorder moves a rule with `uci.move` (staged as `uci order`). The enabled
  toggle stages `enabled 0`.
- **Editors** keep UniFi's order (Name, Source Zone/address/port, Action, Destination, IP version,
  protocol, schedule, logging). Only shown options are written, so unknown fw4 options survive an
  edit. Targets other than Allow/Block/Reject and custom schedules are shown read-only and kept. A
  rule without `target` is "Count only" (fw4 renders it without a verdict). Checks: zone names are
  1–11 characters `[A-Za-z0-9_]` and unique; addresses must match the IP version; ports only for
  TCP/UDP; `weekdays` is written as one option, since fw4 rejects it as a list. A zone rename updates
  the forwardings, rules and redirects that use it. A new zone gets an Internet forwarding to wan by
  default (UniFi parity), and a network moved into it leaves its old zone.
- **Lock-out guard:** before staging anything that could block the browser's zone (the zone of the
  interface whose address the page was loaded from, else lan) from reaching the Gateway, a modal asks
  first. This covers a zone input of Reject/Block, moving the network out, a Block/Reject rule to
  Gateway from that zone or `*`, and the matrix default.
- **Testing:** nothing was applied on the box. A Playwright run staged a new zone, a scheduled
  policy, a lock-out policy, a disabled rule and a reorder in a throwaway LuCI session. It checked
  `uci changes`, rendered that session's view of the config with a copy of fw4 pointed at
  `/tmp/fwtest`, ran `nft -c` on the result, then reverted through LuCI and compared
  `/etc/config/firewall` checksums. rpcd keeps a session's deltas in a directory with its own random
  name, so the session view comes from `ubus call uci get` with the session id.

### VLANs (bridge VLAN filtering, UniFi networks and port profiles)
Owner: "and no vlan support?". Before this, a network with a VLAN ID became `br-lan.N` on a bridge without
VLAN filtering, so every port was a trunk for every VLAN. Decisions (the owner was not asked; these are
the defaults chosen, all reversible from the UI or LuCI):

- **Layout, the OpenWrt DSA way.** `config bridge-vlan` sections on `br-lan` (`'lan1:u*'` untagged +
  PVID, `'lan2:t'` tagged); VLAN networks on `br-lan.N`. Logic in `cortex/vlan.js` (pure: reads
  `sections()`, writes `add/put/remove`), UI in `cortex/vlanui.js`.
- **Default (lan) stays on the bare `br-lan`**, VLAN 1, with `option local_pvid '1'` on its bridge-vlan
  (netifd 2026-10-28 on the box supports it): the bridge itself stays the untagged PVID member of VLAN 1,
  so the `lan` interface section is never touched and turning filtering on programs exactly what the
  kernel has today (VLAN 1 PVID untagged on lan1-4 and on br-lan). A unit test asserts this. Chosen
  over moving lan to `br-lan.1` (LuCI's usual layout), which restarts the lan interface; a layout made
  in LuCI with lan on `br-lan.1` is read and edited correctly too.
- **Migration** happens with the first VLAN change (a port profile save, or a new VLAN network): VLAN 1
  untagged on every port, every existing `br-lan.N` network tagged on every port (the old trunk
  behaviour). Nothing is migrated by just opening a page.
- **Port profiles** (Ports › a port › Settings, gear tab; UniFi "Core Settings"): *Native VLAN /
  Network* (a network, or None = tagged frames only) and *Tagged VLAN Management* Allow All / Block
  All / Custom. Allow All also carries networks created later. The choice is kept as
  `list cortex_tagged 'lan1:all'` on the br-lan device section (netifd ignores unknown options); the
  actual membership is always read back from the bridge-vlan sections, so edits made in LuCI show up.
  Ports whose profile does not change keep their entries byte-for-byte (odd LuCI flags survive).
  Bridge VLANs without a network (L2-only, made in LuCI) are kept; a port that gets a native network
  keeps them tagged. Unknown options on every section survive (only shown options are written).
- **Summaries:** Ports list columns Native VLAN / Tagged VLANs and a Native VLAN filter group (UniFi has
  both); "Native VLAN / Tagged VLANs" rows in the port panel; "Default · All" under each port on the
  dashboard's Ports box with the full "Native: Default · Tagged: All" as its tooltip; a Port Profiles box
  on Settings › Networks that deep-links to `ports#port=lanN&tab=settings`.
- **Networks:** VLAN ID on create and edit (2-4094; 1 is refused as the Default network's; duplicates
  with another network or an L2-only bridge VLAN are refused). A changed ID keeps its bridge-vlan
  section and the ports follow; removing a network removes its VLAN and ports that had it native fall
  back to Default. The list shows a VLAN ID column once a second VLAN exists (UniFi does the same).
  A network the browser is using cannot be removed, and its VLAN ID only changes with an explicit
  override.
- **Firewall:** a new network defaults to **Isolate Network**: its own zone `net_<VLAN ID>` (input and
  forward REJECT, output ACCEPT), a forwarding to wan when "Allow Internet Access" is ticked (default),
  and input rules for DHCP (udp 67) and DNS (tcp/udp 53), plus DHCPv6 and the ICMPv6 ND types when IPv6
  is on. No forwarding to or from lan, so the fw4 default (REJECT) blocks it both ways. "Join a zone"
  keeps the old behaviour. The zone is an ordinary fw4 zone, so the Policy Engine shows and edits it;
  removing the network removes a `net_*` zone that only held it, with its rules and forwardings.
- **Wi-Fi:** each SSID's Network picker shows the VLAN ("GUEST (VLAN 20)"). OpenWrt semantics checked
  in the box's netifd source (`vlandev.c` `__vlandev_hotplug_op`, `bridge.c`
  `bridge_member_local_flags`): an SSID whose network is on `br-lan.N` joins br-lan as an untagged PVID
  member of N (`"N:u"`); an SSID on lan (bare br-lan) joins the bridge's `local_pvid` VLAN untagged.
  Both are exercised in the namespace test below. Radios stay off; no Wi-Fi config was staged.
- **Lock-out guard:** the theme puts `REMOTE_ADDR` into `<meta name="cx-remote">`; the browser's port is
  the bridge port its MAC was learned on (client list = neighbour table + `brforward`), its network the
  one whose subnet holds the address. A port profile that would leave that port without the network
  untagged (or tagged, if the session comes in tagged) is refused with an explanation; saving needs the
  "I have another way in" checkbox. Settings › Internet refuses the browser's port as the WAN port the
  same way, and moving a WAN port in or out of br-lan updates every bridge VLAN.
- **Tests:** `packages/luci-app-cortex/tests/vlan/run.sh` (node; fixtures → staged changes → expected
  uci, 11 cases incl. migration no-op, trunk migration, profiles, new network, ID change, removal, WAN
  port out/in, LuCI-made layout, lock-out, firewall). `tests/vlan/netns.js <expected.uci>` turns a
  layout into the exact bridge/ip calls netifd makes and checks reachability in network namespaces.
