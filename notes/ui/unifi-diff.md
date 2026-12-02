# Cortex / UniFi difference list

Capture dates: 2026-12-01–02 (local time). Analysis only; no UI files were changed, installed, committed or pushed.

This report uses the official **Network 10.6.109 classic web application** specified in the task as the reproducible benchmark. The owner also opened a signed-in **Network 11.1.61** console in Orca. Its separate Site Manager header, additional navigation, 32 px list headers and changed Settings navigation are supplementary observations, not silently substituted 10.6 values. Matching one version does not establish a match to the other.

`$D` below is `$SCRATCH/codex-diff` (a private scratch directory, set via the SCRATCH environment variable). This directory is private scratch space, outside git. `**unifi: state desktop/light missing** (context only; skip ledger)` and `**cortex: state desktop/light missing** (context only; skip ledger)` in the evidence appendix resolve to actual UniFi and Cortex screenshot/measurement paths for all four variants. The appendix records missing, unavailable and invalid states explicitly. A baseline screenshot is never proof that a missing drawer or modal was captured.

Read the evidence limitations and omissions at the end before using the scores. The scores measure observed agreement and coverage, not a claim of pixel identity. An implementation must satisfy the acceptance checklist, including exceptions and manual interaction checks, before being called a match.

## Global/shared fixes — implement these first

Each numbered finding applies in desktop light/dark and phone light/dark unless its text narrows the scope. P1 means the page immediately reads as a different application; P2 means a noticeable difference to a UniFi user; P3 means a detail. Data values, client counts and device identities are not expected to equal the simulator.

File notation in the findings is exact relative to these roots: `cascade.css` is `packages/luci-theme-cortex/htdocs/luci-static/cortex/cascade.css`; `header.ut`/`sysauth.ut` are in `packages/luci-theme-cortex/ucode/template/themes/cortex/`; `menu-cortex.js` is `packages/luci-theme-cortex/htdocs/luci-static/resources/menu-cortex.js`. `cortex/…` and `view/cortex/…` are under `packages/luci-app-cortex/htdocs/luci-static/resources/`. Bare top-level view names such as `clients.js` resolve to `view/cortex/clients.js`; `set/…` resolves to `view/cortex/set/…`. Thus `cortex/set.js` is the shared form builder, while `set/system.js` is the System view.

1. **G01 — Side-column geometry [P3].** UniFi's filter column is **277 px**, x=51–328; Cortex measures **278 px**, x=51–329. Settings navigation is **220 px** in UniFi and **221 px** in Cortex. The extra pixel propagates to content origins. Fix `packages/luci-theme-cortex/htdocs/luci-static/cortex/cascade.css`, `body.u-k-side` and `body.u-k-set`: use 277/220 px, including their divider. Evidence: `$D/reference/unifi/clients--base--desktop--light.png`, `$D/cortex-native/cortex/clients--base--desktop--light.png`, `$D/reference/unifi/networks--base--desktop--light.png`, `$D/cortex-native/cortex/networks--base--desktop--light.png`.

2. **G02 — Table origin and width [P2].** The reference list begins at **x=344, y=62**; Cortex begins at **x=345, y=64**. UniFi preserves a horizontally scrollable wide column layout; Cortex squeezes its default columns into the available width and truncates cells at 200 px. Fix `packages/luci-app-cortex/htdocs/luci-static/resources/cortex/app.css` (`.u-list`, `.u-tbl`, cell width rules): use 12 px top/16 px horizontal gutters and explicit column sizing plus an overflow viewport. Evidence: `$D/reference/unifi/clients--base--desktop--light.png`, `$D/cortex-native/cortex/clients--base--desktop--light.png`, `$D/reference/unifi/devices--base--desktop--light.png`, `$D/cortex-native/cortex/devices--base--desktop--light.png`.

3. **G03 — Settings list nesting [P2].** In the observed desktop lists Cortex's first table cell starts at **x=321**; the reference settings tables start around **x=303–304**. Cortex applies page padding, `.u-set` padding and `.u-sbox` padding cumulatively. Editors already use the intended 256/345 px grid, so removing all form padding would introduce another error. Fix `cascade.css` and `packages/luci-app-cortex/htdocs/luci-static/resources/cortex/set.css`: give list boxes and editors separate outer gutters; remove the extra 16 px inset from list boxes. Evidence: `$D/reference/unifi/networks--base--desktop--light.png`, `$D/cortex-native/cortex/networks--base--desktop--light.png`, `$D/reference/unifi/wifi--base--desktop--light.png`, `$D/cortex-native/cortex/wifi--base--desktop--light.png`.

4. **G04 — Settings table density [P2].** UniFi's normal settings rows are **32 px**; Cortex `.u-stbl` headers and ordinary rows are **36 px**, with two-line rows measuring **41 px**. This moves every section below a table. Fix `cortex/set.css`: use the measured 32 px table layout and reserve additional height only for reference rows that actually contain a second line. Evidence: `$D/reference/unifi/networks--base--desktop--light.png`, `$D/cortex-native/cortex/networks--base--desktop--light.png`, `$D/reference/unifi/zones--base--desktop--light.png`, `$D/cortex-native/cortex/zones--base--desktop--light.png`.

5. **G05 — Full table footer [P2].** UniFi has previous/next controls, a range/count, and a **Rows Per Page** selector (25/50/100 in this reference). Cortex renders only an **11 px** range string and renders the entire filtered list. Fix `packages/luci-app-cortex/htdocs/luci-static/resources/cortex/ui.js` (`Table.update`, footer) and `cortex/app.css`: add paging, the selector and matching footer alignment; keep sort/filter state when paging. Evidence: `$D/reference/unifi/clients--base--desktop--light.png`, `$D/cortex-native/cortex/clients--base--desktop--light.png`, `$D/reference/unifi/devices--base--desktop--light.png`, `$D/cortex-native/cortex/devices--base--desktop--light.png`.

6. **G06 — Sorting feedback and keyboard access [P2].** UniFi's sorted header has a directional indicator as well as blue text; Cortex changes the header colour and `aria-sort` but renders **zero arrow indicators**. Cortex app table rows/headers have click handlers but no keyboard focus/Enter handler; settings rows support Enter separately. Fix `cortex/ui.js` and `cortex/app.css`: render the sort arrow and provide keyboard-operable sortable headers and rows. Evidence: `$D/supplement/unifi/clients--sort--desktop--light.png`, `$D/cortex-native/cortex/clients--sort--desktop--light.png`, `$D/supplement/unifi/devices--sort--desktop--light.png`, `$D/cortex-native/cortex/devices--sort--desktop--light.png`. Keyboard conclusions are also supported by source inspection; unexecuted key sequences are listed in the omissions.

7. **G07 — Empty-state families [P2].** UniFi uses different empty states for chart history, no search results and blocked flows. Cortex's shared `empty()` always supplies a **40 px** pictogram and centred vertical layout, including list/filter emptiness; the reference Flows empty state has **no pictogram** and left-aligned 13 px title/body. Fix `cortex/ui.js`, `cortex/app.css` and the calling views: split chart, table/search and plain flow emptiness; copy the hierarchy and spacing of the matching reference state. Evidence: `$D/reference/unifi/clients--empty-search--desktop--light.png`, `$D/cortex-native/cortex/clients--empty-search--desktop--light.png`, `$D/reference/unifi/insights--base--desktop--light.png`, `$D/cortex-native/cortex/insights--base--desktop--light.png`.

8. **G08 — Shadow and hover tokens [P3].** The reference low shadow is **0 8px 24px rgba(33,35,39,.08)** plus a 1 px ambient term; Cortex uses **0 2px 6px rgba(0,0,0,.12)**. Reference high elevation uses a **48 px** blur; Cortex's modal token uses **40 px** and .16 opacity. Blue hover is **#0058cc** in the light reference; Cortex uses **#0059d5**. The dark hover target is **#80b7ff**, versus Cortex **#6eacff**. Fix `cascade.css` shadow/hover tokens, retaining the already close 400 px panel geometry. Evidence: `$D/reference/unifi/clients--columns--desktop--light.png`, `$D/cortex-native/cortex/clients--columns--desktop--light.png`, `$D/reference/unifi/clients--panel-overview--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-overview--desktop--light.png`; token dumps in the evidence appendix.

9. **G09 — Text-role details [P3].** Both apps render table text at **13/20 px**, headers at **600**, and slashed zero. Cortex omits explicit **`font-feature-settings: "kern"`**, and `.u-mono` switches MAC/technical values to a system monospace. The reference uses Inter for these values. Fix `cascade.css`, `cortex/app.css`, `cortex/set.css` and MAC-value markup in `clients.js`/`devices.js`: keep the OFL Inter already bundled, enable kerning, and remove presentation-only monospace. Do not replace the licensed font with a proprietary download. Evidence: `$D/reference/unifi/clients--panel-overview--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-overview--desktop--light.png`, `$D/reference/unifi/zones--base--desktop--light.png`, `$D/cortex-native/cortex/zones--base--desktop--light.png`.

10. **G10 — Detail-panel internal structure [P2].** Both shells are **400 px**, start under the 50 px desktop header, use an approximately **52 px** title area and an **8 px-radius** tab capsule. Cortex separates identity and all key/value rows into different cards; the reference groups identity, contextual links/actions and key/value rows within its reference card hierarchy. Cortex also uses an info-circle for Overview rather than the reference binocular-style glyph. Fix `cortex/ui.js`, `cortex/app.css` and the three view panel builders: preserve shell dimensions, reproduce card boundaries, actions and tab spacing using legal substitute icons. Evidence: `$D/reference/unifi/clients--panel-overview--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-overview--desktop--light.png`, `$D/reference/unifi/devices--panel-overview--desktop--light.png`, `$D/cortex-native/cortex/devices--panel-overview--desktop--light.png`.

11. **G11 — Mobile navigation and table policy [P1].** At **412 px**, the reference keeps its **264-ish px** filter/navigation column beside a wide, scrolling table. Cortex replaces it with a **48 px Filters toolbar**, a hidden side sheet and a reduced column set; settings use a **40 px** back/menu bar. These were intentional usability decisions in the build log, but they prevent 1:1 matching. Fix `cascade.css`, `cortex/app.css`, `menu-cortex.js` and `cortex/ui.js`: adopt the reference web breakpoint, column preservation and initial panel state if literal web parity remains the target. Evidence: `$D/reference/unifi/clients--base--phone--light.png`, `$D/cortex-native/cortex/clients--base--phone--light.png`, `$D/reference/unifi/networks--base--phone--light.png`, `$D/cortex-native/cortex/networks--base--phone--light.png`.

12. **G12 — Mobile property-panel coverage [P2].** At 412 px the measured reference client sheet is **400 px** wide at **x=12, y=50**, height **865 px**. Cortex sets `.u-pnl` top to **50+45=95 px**, width **100vw (412 px)**, with z-index **470**. This moves the sheet down 45 px and widens it 12 px. Fix `cortex/app.css` and `cortex/ui.js`: use the reference top/right/width and scrolling region. Evidence: `$D/reference/unifi/clients--panel-overview--phone--light.png`, `$D/cortex-native/cortex/clients--panel-overview--phone--light.png`, `$D/reference/unifi/ports--panel-settings--phone--light.png`, `$D/cortex-native/cortex/ports--panel-settings--phone--light.png`.

13. **G13 — Editor actions and dirty state [P1].** The reference shows **Apply Changes only when dirty**, with the reference page/drawer action model. Cortex `set.editor()` always builds **Cancel/Reset + Save + Apply Changes**, even for an untouched form, and adds a separate LuCI unsaved-change workflow. Fix `packages/luci-app-cortex/htdocs/luci-static/resources/cortex/set.js`, `cortex/set.css` and editor callers: drive action visibility from `Form.dirty()`, use the reference placement, and retain OpenWrt's apply/rollback transaction behind that presentation. Evidence: `$D/reference/unifi/networks--edit--desktop--light.png`, `$D/cortex-native/cortex/networks--edit--desktop--light.png`, `$D/reference/unifi/wifi--new--desktop--light.png`, `$D/cortex-native/cortex/wifi--new--desktop--light.png`, `$D/reference/unifi/system--base--desktop--light.png`, `$D/cortex-native/cortex/system--base--desktop--light.png`.

14. **G14 — Form descriptions and info controls [P2].** The reference places a small blue info icon beside many 13 px labels; Cortex renders longer **11/16 px** explanatory text below controls and generally has **zero per-label info buttons**. Reference desktop fields are **345×32 px**, with a **256 px** label column and **40 px** row pitch; Cortex already declares these grid sizes. Fix `cortex/set.js` and `cortex/set.css`: retain the grid, move secondary explanation into accessible reference-style info popovers, and keep essential hardware warnings visible. Evidence: `$D/supplement/unifi/networks--new-advanced--desktop--light.png`, `$D/cortex-native/cortex/networks--new-advanced--desktop--light.png`, `$D/reference/unifi/wifi--edit--desktop--light.png`, `$D/cortex-native/cortex/wifi--edit--desktop--light.png`.

15. **G15 — Motion and modal mechanics [P3].** The reference token family provides **100/200/400 ms** durations, a **150 ms** collapse/chevron behavior and separate ease-out curves. Cortex uses a shared **200 ms cubic-bezier(.4,0,.2,1)** panel transform and hides folded filter groups with `display:none`; its rail tooltip fades in **100 ms linear**. Fix `cascade.css`, `cortex/app.css`, `cortex/ui.js`: use component-specific curves/durations and animate collapse only where the reference does. Reference modal depth is an 8 px radius/40% black dimmer; compare the actual modal, not only the token. Evidence: `$D/reference/unifi/clients--columns--desktop--light.png`, `$D/cortex-native/cortex/clients--columns--desktop--light.png`, **unifi: reboot-confirm desktop/light missing** (context only; skip ledger), `$D/cortex-native/cortex/system--reboot-confirm--desktop--light.png`; motion values come from computed styles/token inventories and source, not a measured frame-by-frame animation trace.

16. **G16 — Shared reference-version decision [P1].** The 10.6 benchmark has a **50×50 blue application tile + Network label**. The owner's 11.1 console has a site selector and Network application tab in a separate **50 px** portal header, plus Integrations/Automations/Admins rail entries. Cortex has a **17 px Nokia wordmark** and a 19 px router label in its 50 px header. Fix `header.ut`, `menu-cortex.js`, `cascade.css` only after choosing the target shell; reproduce its geometry with the Cortex/Nokia identity, not Ubiquiti's mark. Evidence: `$D/reference/unifi/dashboard--base--desktop--light.png`, `$D/cortex-native/cortex/dashboard--base--desktop--light.png`, `$D/unifi/dashboard--base--desktop--light.png` (Orca live 11.1 supplement).

## Summary and score rubric

Scores are generated in the evidence appendix after the capture/verification run. The weighted categories are frame 20, layout/components 15, typography 15, colours 15, content/IA 20, required-state coverage 10 and mobile 5. Within a category, the score is the fraction of assertions satisfied. Missing evidence contributes zero to coverage and prevents acceptance; data identities/counts and documented asset exceptions are excluded from pixel comparison. This deliberately keeps “close colours” from hiding a missing page, form or interaction.

| Page | Score / 100 | Top three gaps |
|---|---:|---|
| Dashboard | 58 | Different chart toolbar; different widget inventory; mobile hierarchy |
| Client Devices | 61 | Filter inventory; hidden Channel/default columns; panel actions/history |
| Devices | 66 | Different default columns; panel Settings links; device-management filters |
| Ports | 61 | Missing timeline; different table/selection model; port editor hierarchy |
| Topology | 76 | Missing view/filter controls; link geometry/palette; toolbar/node behavior |
| Insights | 68 | Activity-only IA; protocol rather than application classification; missing Flows empty state |
| Logs | 66 | Extra LuCI tabs; missing time/type filters; event semantics/export controls |
| Settings Overview | 70 | Box/column inventory; ordering; VPN/object/service summaries |
| Internet | 68 | Empty WAN presentation; unrelated hardware sections; editor/advanced controls |
| Networks | 62 | Global settings; VLAN/default table layout; editor advanced fields |
| WiFi | 60 | Global AP settings; table fields/order; separate radio editors |
| Zones | 67 | Extra table columns; matrix/list ordering; full-page editors |
| Firewall Policies | 68 | Separate page IA; missing hits/last-hit; editor/drawer structure |
| Firewall & Security | 68 | Legacy/new Policy Engine duplication; separate tables; field wording |
| Phone | 0 (no equivalent page) | Network has no Phone page; SIP/FXS extras; hardware/provisioning controls |
| System | 67 | Tab inventory; management fields; always-visible action bar |
| Login | 40 | Different authentication product; wording; remember/account options |

## Page-by-page and state differences

The global findings above are dependencies for every applicable item below. The page lists focus on differences those shared changes do not fully resolve. Evidence shorthand always resolves in the appendix, including a reason when the requested state cannot be produced.

### Dashboard

1. **D01 [P1] — Chart toolbar.** UniFi has Internet/WiFi tabs, ISP selector, chart-metric selector, optional metric/legend chips and **1h/1D/1W/1M**. Cortex has a Throughput/source title and **three** ranges (1h/1D/1W), with no WiFi/ISP/metric selectors. Fix `view/cortex/dashboard.js`, `cortex/chart.js`, `cortex/app.css`: implement the same toolbar hierarchy; disabled/unavailable sources must use the reference empty state. Data: LAN/port history available; no actual GPON WAN today. Evidence: `$D/reference/unifi/dashboard--base--desktop--light.png`, `$D/cortex-native/cortex/dashboard--base--desktop--light.png`, `$D/reference/unifi/dashboard--range-1m--desktop--light.png`, `$D/cortex-native/cortex/dashboard--range-1m--desktop--light.png` — **cortex: range-1m desktop/light unavailable** (context only; skip ledger).
2. **D02 [P1] — Widget inventory.** The reference has Top APs, Top Clients, retry/connectivity widgets and signal distribution. Cortex substitutes System, Ports and a single WiFi status box. Its **280 px** left column and **12 px** gutter are already close; the content distribution is different. Fix `dashboard.js` and `cortex/app.css`: preserve the reference widget slots and implement the real empty/off states for radios without associations. Do not invent AP/client telemetry. Evidence: `$D/reference/unifi/dashboard--base--desktop--light.png`, `$D/cortex-native/cortex/dashboard--base--desktop--light.png`, `$D/reference/unifi/dashboard--wifi--desktop--light.png`, `$D/cortex-native/cortex/dashboard--wifi--desktop--light.png`.
3. **D03 [P2] — Console block.** UniFi's console area includes the reference device chain, monthly usage/throughput and default WiFi speed controls. Cortex adds LAN IP, Fibre (GPON), OpenWrt/model, memory/storage and a speed-test button/history. Fix `dashboard.js`: keep reference label/order/spacing; move porting/hardware diagnostics to the corresponding advanced settings area. The box can feed uptime, address, period usage and link counters; monthly accounting must state the actual nlbwmon period. Evidence: `$D/reference/unifi/dashboard--base--desktop--light.png`, `$D/cortex-native/cortex/dashboard--base--desktop--light.png`.
4. **D04 [P2] — Chart content and empty state.** Both download/upload palettes use the measured aqua/purple tokens; Cortex plots LAN bridge counters and local RRD history, while the simulator's Internet chart may say **Needs More Data**. These are different data sources, not a reason to fabricate Internet activity. Fix `dashboard.js`, `cortex/chart.js`: retain the source disclosure but reproduce axes, legend, metric selection and the exact reference empty-state hierarchy when the selected data do not exist. Evidence: `$D/reference/unifi/dashboard--chart-hover--desktop--light.png` — **unifi: chart-hover desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/dashboard--chart-hover--desktop--light.png`, `$D/reference/unifi/dashboard--range-1w--desktop--light.png`, `$D/cortex-native/cortex/dashboard--range-1w--desktop--light.png`.
5. **D05 [P2] — Latency and speed-test extensions.** Cortex adds a separate latency card/editor with target host/method rows, and speed-test engine/path details; these occupy different slots from the reference console latency indicators/ISP speed test. Fix `cortex/latency.js`, `cortex/speedtest.js`, `dashboard.js`: use the reference summary/card placement, keep method/engine diagnostics inside details, and align the editor modal with shared form rules. Real latency/history data are available. Evidence: `$D/reference/unifi/dashboard--latency-editor--desktop--light.png` — **unifi: latency-editor desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/dashboard--latency-editor--desktop--light.png`, `$D/reference/unifi/internet--base--desktop--light.png`, `$D/cortex-native/cortex/internet--base--desktop--light.png`.
6. **D06 [P2] — Widget customization and phone order.** UniFi exposes Dashboard Widgets; Cortex has **no corresponding customization control**. Cortex becomes one column below **1000 px**, with its extra console/System content above the charts. Fix `dashboard.js`, `cortex/app.css`: implement reference widget selection/order and compare the complete scrolled 412 px sequence. Evidence: `$D/reference/unifi/dashboard--widgets--desktop--light.png`, `$D/cortex-native/cortex/dashboard--widgets--desktop--light.png` — **cortex: widgets desktop/light unavailable** (context only; skip ledger), `$D/reference/unifi/dashboard--base--phone--light.png`, `$D/cortex-native/cortex/dashboard--base--phone--light.png`.


7. **D07 [P2] — Populated chart tooltip.** The supplied 10.6 reference fixture records a **258×196 px** tooltip with a date/time interval, Avg./Max. Download and Upload, Avg./Min./Max. Latency and Packet Loss; type is **11/16 px**, radius **4 px**, padding **8×16 px**, background **#2b2b2b**. Cortex measures **182.23×76 px**, rendering only a single **HH:mm** time plus Download/Upload in its two-row tooltip, despite already matching the base type, padding, radius and shadow. Fix `cortex/chart.js`, `dashboard.js`: supply interval-aware labels and supported average/max/min metrics; unsupported metrics require the corresponding reference missing-value presentation. Evidence: `$D/cached-reference/chart/hover-m2-light.png`, `$D/cached-reference/chart/hover-m2-dark.png`, `$D/cached-reference/chart/hover-light.json`, `$D/cortex-native/cortex/dashboard--chart-hover--desktop--light.png`. These are explicitly supplied earlier reference captures; current repeated populated-reference hover attempts did not display a tooltip and remain unavailable in the run ledger. Phone tooltip behavior is still unverified.

### Client Devices

1. **CL01 [P1] — Filters and views.** UniFi has Main/visibility/global-view tabs, WiFi Usage Diagram, Groups/Create New, signal/usage ranges and configuration/VLAN filters. Cortex has Search plus data-derived Status/Connection/Networks/Ports/Vendors/Link Speeds and **no top view capsule**. Fix `view/cortex/clients.js` and `cortex/ui.js`: reproduce the full filter/view inventory; retain zero counts/disabled ranges rather than removing groups merely because radios are off. VLAN, port and network membership are available. Evidence: `$D/reference/unifi/clients--base--desktop--light.png`, `$D/cortex-native/cortex/clients--base--desktop--light.png`, `$D/supplement/unifi/clients--filters-collapsed--desktop--light.png`, `$D/cortex-native/cortex/clients--filters-collapsed--desktop--light.png`.
2. **CL02 [P2] — Default columns.** The 10.6 reference includes **Channel between Technology and IP Address**; Cortex keeps Channel hidden by default. Its phone table reduces to dot/Name/Activity and embeds connection/IP in a subtitle. Fix `clients.js`, `cortex/ui.js`, `cortex/app.css`: match the default ordered column set and preserve the web table at 412 px. Keep MAC/uptime/usage optional as the reference customization permits. Evidence: `$D/reference/unifi/clients--base--desktop--light.png`, `$D/cortex-native/cortex/clients--base--desktop--light.png`, `$D/reference/unifi/clients--columns--desktop--light.png`, `$D/cortex-native/cortex/clients--columns--desktop--light.png`.
3. **CL03 [P2] — Name/status presentation.** UniFi uses device imagery and a status dot without a filled status chip. Cortex adds a **Gateway** chip and optional link-local-only badges; its name cell uses text-1 while ordinary reference name text uses text-2. Fix `clients.js`, `cortex/app.css`: move explanatory classification to the panel/tooltip and use the measured text role and device-image bounding box. Use original/legal device glyphs. Evidence: `$D/reference/unifi/clients--row-hover--desktop--light.png`, `$D/cortex-native/cortex/clients--row-hover--desktop--light.png`, `$D/reference/unifi/clients--panel-overview--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-overview--desktop--light.png`.
4. **CL04 [P1] — Overview panel actions/content.** UniFi has **Open Observability** and the contextual uplink/card hierarchy. Cortex has **zero Observability buttons**, separates identity from the key/value card, and adds DHCP-expiry/heuristic experience fields in a different order. Fix `clients.js`: reproduce the reference overview sections; provide supported activity/details navigation or a reference-style unavailable state rather than a dead action. DHCP/IP/IPv6/link data are available; proprietary experience is not. Evidence: `$D/reference/unifi/clients--panel-overview--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-overview--desktop--light.png`.
5. **CL05 [P2] — Insights and Settings tabs.** Cortex uses local RRD/identification history, fixed-IP reservation, alias/icon/class/note controls and staged Block; UniFi has its own activity/history/settings hierarchy. Matching the three tab buttons alone is insufficient. Fix `clients.js`, `cortex/chart.js`, `cortex/data.js`: align the section/field order and history ranges; retain a disclosed heuristic and OpenWrt transaction semantics. Evidence: `$D/reference/unifi/clients--panel-insights--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-insights--desktop--light.png`, `$D/reference/unifi/clients--panel-settings--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-settings--desktop--light.png`, `$D/reference/unifi/clients--panel-bottom--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-bottom--desktop--light.png`.
6. **CL06 [P2] — Search and state persistence.** Cortex replaces the whole table/footer with its pictogram on an empty filter result and keeps offline devices only in the browser session; UniFi has its own search-empty presentation and persistent controller inventory. Fix `clients.js`, `cortex/ui.js`: implement the reference empty table state and matching clear/filter controls; persist only evidence the router can actually retain. Panel routes use Cortex `#client=…` versus UniFi panel state; back/refresh/close must preserve the same user-visible result without copying MACs into the report. Evidence: `$D/reference/unifi/clients--empty-search--desktop--light.png`, `$D/cortex-native/cortex/clients--empty-search--desktop--light.png`, `$D/reference/unifi/clients--panel-escape--desktop--light.png`, `$D/cortex-native/cortex/clients--panel-escape--desktop--light.png`.

### Devices

1. **DV01 [P2] — Ordered columns.** UniFi uses status/type imagery with Name/Application/Status/IP/Uplink/Parent/three channel bands/Connected. Cortex adds **Type, Model and Uptime** in its default table, labels Connected as **Clients**, and has **no 6 GHz column**. Fix `view/cortex/devices.js`: align defaults; show '-' for unsupported 6 GHz and keep model/uptime under customization. The single-router row is correct for this hardware. Evidence: `$D/reference/unifi/devices--base--desktop--light.png`, `$D/cortex-native/cortex/devices--base--desktop--light.png`, `$D/supplement/unifi/devices--columns--desktop--light.png`, `$D/router/cortex/devices--columns--desktop--light.png`.
2. **DV02 [P1] — Management filter panel.** UniFi has an update notice, topology/bulk-update toggles, type/model/status and uptime filters plus management links. Cortex renders three simplified groups; some checkboxes have **no-op handlers**. Fix `devices.js`: match the visible control inventory, implement real filtering and use disabled/unavailable update states where OpenWrt has no equivalent service. Evidence: `$D/reference/unifi/devices--base--desktop--light.png`, `$D/cortex-native/cortex/devices--base--desktop--light.png`, `$D/reference/unifi/devices--empty-search--desktop--light.png`, `$D/router/cortex/devices--empty-search--desktop--light.png`.
3. **DV03 [P2] — Device identity and port map.** UniFi's product image/connected-to block and detailed port-map legend differ from Cortex's 56 px generic tile, four-port strip and dashed PON square. Fix `devices.js`, `cortex/app.css`: preserve the reference image slot/legend hierarchy while showing only the actual four LAN ports and an explicitly unavailable fibre endpoint. No PoE capability should be implied. Evidence: `$D/reference/unifi/devices--panel-overview--desktop--light.png`, `$D/cortex-native/cortex/devices--panel-overview--desktop--light.png`.
4. **DV04 [P1] — Settings tab.** UniFi opens actual in-panel device controls; Cortex's Settings tab is a **list of links to separate LuCI pages**. Fix `devices.js`: embed supported settings in the same panel/form hierarchy; keep firmware/reboot/port changes behind their existing safe transactions. Unsupported UniFi adoption/update/provisioning actions need the reference unavailable state. Evidence: `$D/reference/unifi/devices--panel-settings--desktop--light.png`, `$D/cortex-native/cortex/devices--panel-settings--desktop--light.png`.
5. **DV05 [P2] — Insights/detail inventory.** Cortex shows memory/storage/tmpfs/load in Insights and an Uplink/radio summary in Overview; UniFi separates performance, interfaces, connected clients and contextual management controls differently. Fix `devices.js`, `cortex/chart.js`: map real system/interface/history counters to the matching sections and use empty history states. Do not count a generic system-information card as an equivalent performance view. Evidence: `$D/reference/unifi/devices--panel-insights--desktop--light.png`, `$D/cortex-native/cortex/devices--panel-insights--desktop--light.png`, `$D/reference/unifi/devices--panel-bottom--desktop--light.png`, `$D/cortex-native/cortex/devices--panel-bottom--desktop--light.png`.
6. **DV06 [P2] — Offline/selection/mobile behavior.** UniFi greys the entire offline row, preserves the wide table and selected-row state; Cortex's single row is always its local Online device and the phone table shows only name/status. Fix `devices.js`, `cortex/ui.js`, `cortex/app.css`: support the corresponding offline/unreachable representation and the common web table/panel policy. Evidence: `$D/reference/unifi/devices--row-hover--desktop--light.png`, `$D/cortex-native/cortex/devices--row-hover--desktop--light.png`, `$D/reference/unifi/devices--panel-escape--desktop--light.png`, `$D/cortex-native/cortex/devices--panel-escape--desktop--light.png`, `$D/reference/unifi/devices--base--phone--light.png`, `$D/cortex-native/cortex/devices--base--phone--light.png`.

### Ports

1. **PT01 [P1] — Timeline and layout.** UniFi inserts a narrow **Last 24h/LIVE events timeline** between the 277 px filter column and table. Cortex has **zero timeline columns** and starts its table immediately after the filter gutter. Fix `view/cortex/ports.js`, `cortex/app.css`: reproduce the timeline slot and its reference empty-history state. Live link/counter data are available; historical anomalies need recorded events. Evidence: `$D/reference/unifi/ports--base--desktop--light.png`, `$D/cortex-native/cortex/ports--base--desktop--light.png`.
2. **PT02 [P1] — Table model.** UniFi has selection checkbox, port-state icon, port/device/name, Anomaly, STP, Connection, Operation and additional profile/PoE columns. Cortex defaults to Port/Interface/Status/Link Speed/Duplex/Connection/Native VLAN/Tagged VLANs/rates/totals/errors, with **no row selection checkbox**. Fix `ports.js`, `cortex/ui.js`: align ordered columns and selection, moving diagnostics into customizable columns/panel; unsupported PoE/anomaly fields use '-' or the reference unavailable state. Evidence: `$D/reference/unifi/ports--base--desktop--light.png`, `$D/cortex-native/cortex/ports--base--desktop--light.png`, `$D/supplement/unifi/ports--columns--desktop--light.png`, `$D/cortex-native/cortex/ports--columns--desktop--light.png`.
3. **PT03 [P2] — Filters/actions.** UniFi includes All Ports, Time Machine, Stats, anomaly range and reset/last-seen controls. Cortex offers Search/Status/Link Speed/Role/Native VLAN plus clear/customize links. Fix `ports.js`: match controls that the router can implement and disable historic/PoE controls consistently instead of silently changing the hierarchy. Evidence: `$D/supplement/unifi/ports--filters-collapsed--desktop--light.png`, `$D/cortex-native/cortex/ports--filters-collapsed--desktop--light.png`, `$D/reference/unifi/ports--empty-search--desktop--light.png` — **unifi: empty-search desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/ports--empty-search--desktop--light.png`.
4. **PT04 [P2] — Port Settings hierarchy.** The reference port panel uses Core Settings, Native VLAN/Network and Tagged VLAN Management with an explicit custom selection state. Cortex calls the card **Port Profile**, adds LuCI Interfaces/Devices links and uses its own form/action layout. Fix `ports.js`, `cortex/vlanui.js`, `cortex/set.css`: reproduce headings, control order and dirty actions while keeping the existing native/tagged VLAN semantics and browser-port protection. Evidence: `$D/reference/unifi/ports--panel-settings--desktop--light.png`, `$D/cortex-native/cortex/ports--panel-settings--desktop--light.png`, `$D/reference/unifi/ports--panel-bottom--desktop--light.png`, `$D/cortex-native/cortex/ports--panel-bottom--desktop--light.png`.
5. **PT05 [P2] — Overview and chart detail.** Cortex's overview presents raw counters/errors and a local Throughput history card; UniFi's port identity, connection/history and operation summaries differ. Fix `ports.js`, `cortex/chart.js`: match section order, series legend and tooltip format; retain correct LAN TX→client-download direction. Evidence: `$D/reference/unifi/ports--panel-overview--desktop--light.png`, `$D/cortex-native/cortex/ports--panel-overview--desktop--light.png`, `$D/reference/unifi/ports--row-hover--desktop--light.png`, `$D/cortex-native/cortex/ports--row-hover--desktop--light.png`.

### Topology

1. **TO01 [P1] — Sidebar inventory.** UniFi has Topology/Infrastructure, traffic toggle, status/client/connection filters, label controls and pointer/hand navigation mode. Cortex has Client Devices/Unused Ports, two label checkboxes and Expand All, with **no view capsule**. Fix `view/cortex/topology.js`, `cortex/ui.js`: reproduce the view/filter hierarchy; omit data only in the canvas, not by replacing the navigation model. Evidence: `$D/reference/unifi/topology--base--desktop--light.png`, `$D/cortex-native/cortex/topology--base--desktop--light.png`, `$D/reference/unifi/topology--infrastructure--desktop--light.png`, `$D/cortex-native/cortex/topology--infrastructure--desktop--light.png` — **cortex: infrastructure desktop/light unavailable** (context only; skip ledger).
2. **TO02 [P2] — Link geometry/palette.** The reference uses **2 px** light-blue orthogonal links (light sample **#c0dbff**) and roughly **20 px** junction discs. Cortex declares **1.5 px** accent-blue links at **.45 opacity**. Fix `topology.js`, `cortex/app.css`: use the measured connector colour/width, junction sizing and branch spacing. The real router/upstream/port/client tree must remain honest. Evidence: `$D/reference/unifi/topology--base--desktop--light.png`, `$D/cortex-native/cortex/topology--base--desktop--light.png`, `$D/reference/unifi/topology--branch-fold--desktop--light.png` — **unifi: branch-fold desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/topology--branch-fold--desktop--light.png`.
3. **TO03 [P2] — Nodes and labels.** UniFi uses product images with 11 px labels and warning indicators; Cortex uses line glyphs, 10 px technical subtitles and a “via LAN gateway” explanatory chain. Fix `topology.js`: match image-slot geometry/label baseline and warning placement using the original device glyphs; keep the LAN gateway disclosure as a subordinate label. Device photos themselves are an accepted asset exception. Evidence: `$D/reference/unifi/topology--node-hover--desktop--light.png`, `$D/cortex-native/cortex/topology--node-hover--desktop--light.png`, `$D/reference/unifi/topology--base--desktop--light.png`, `$D/cortex-native/cortex/topology--base--desktop--light.png`.
4. **TO04 [P2] — Toolbar and keyboard.** The reference zoom/navigation toolbar includes separate reset/recenter/zoom operations. Cortex has Fit/+/- and drag/wheel behavior with a different icon/operation inventory. Fix `topology.js`, `cortex/app.css`: reproduce the controls, focus states and branch keyboard actions; distinguish Fit from resetting the navigation transform. Evidence: `$D/reference/unifi/topology--zoom--desktop--light.png` — **unifi: zoom desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/topology--zoom--desktop--light.png`, `$D/reference/unifi/topology--branch-fold--desktop--light.png` — **unifi: branch-fold desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/topology--branch-fold--desktop--light.png`.
5. **TO05 [P1] — Phone canvas.** Cortex hides filters, adds the 48 px toolbar and explicitly sets a different mobile canvas height; UniFi preserves the web filter/canvas arrangement. Fix `topology.js`, `cortex/app.css` with G11: use the reference visible canvas area and panel behavior at 412×915. Evidence: `$D/reference/unifi/topology--base--phone--light.png`, `$D/cortex-native/cortex/topology--base--phone--light.png`, **unifi: filters-open phone/light missing** (context only; skip ledger), `$D/cortex-native/cortex/topology--filters-open--phone--light.png`.

### Insights

1. **IN01 [P1] — Navigation/IA.** UniFi has **Flows | Activity**; Cortex's initial capsule is **Clients | Applications** and has no Flows page. Fix `view/cortex/insights.js`: retain Flows/Activity as the main view switch and put supported aggregations inside Activity. With no firewall flow log, Flows must display UniFi's no-data/blocked-flow empty state. Evidence: `$D/reference/unifi/insights--base--desktop--light.png`, `$D/cortex-native/cortex/insights--base--desktop--light.png`.
2. **IN02 [P1] — Filters.** UniFi's Flows panel has risk/time/direction and source/destination filters; Cortex has an accounting-period select and its own data-derived groups. Fix `insights.js`, `cortex/ui.js`: match the appropriate view's control inventory and disable unsupported filters consistently. An nlbwmon accounting period is not interchangeable with a sliding 1h/1D/1W/1M flow-history range. Evidence: `$D/reference/unifi/insights--base--desktop--light.png`, `$D/cortex-native/cortex/insights--base--desktop--light.png`, `$D/supplement/unifi/insights--filters-collapsed--desktop--light.png`, `$D/cortex-native/cortex/insights--filters-collapsed--desktop--light.png`.
3. **IN03 [P2] — Activity content.** Cortex adds a four-value totals strip and a 60 px Share bar to its sortable table. UniFi's observed Activity groups application/client data with its own table hierarchy. Fix `insights.js`, `cortex/app.css`: align columns, grouping, chart/table placement and units; map actual byte/connection totals to those roles. Evidence: `$D/reference/unifi/insights--row-hover--desktop--light.png` — **unifi: row-hover desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/insights--row-hover--desktop--light.png` — **cortex: row-hover desktop/light unavailable** (context only; skip ledger), `$D/reference/unifi/insights--sort--desktop--light.png`, `$D/cortex-native/cortex/insights--sort--desktop--light.png` — **cortex: sort desktop/light unavailable** (context only; skip ledger).
4. **IN04 [P2] — Application identification.** UniFi's app categories come from its classifier; Cortex maps protocol/port names, falling back to values such as TCP/port. Fix `insights.js`: preserve a clear protocol-based fallback and use a reference-shaped Unknown/Other category. Exact DPI classifications cannot be supplied by the installed router data. Evidence: `$D/reference/unifi/insights--base--desktop--light.png`, `$D/cortex-native/cortex/insights--base--desktop--light.png`, `$D/reference/unifi/insights--empty-search--desktop--light.png` — **unifi: empty-search desktop/light unavailable** (context only; skip ledger), `$D/router/cortex/insights--empty-search--desktop--light.png`.
5. **IN05 [P2] — Export/customization/emptiness.** Reference Download/Customize Columns and view-specific empty results differ from Cortex's available links and generic pictogram. Fix `insights.js`, `cortex/ui.js`: add supported export/customization and correct no-data/search states; use G05/G07. Evidence: `$D/reference/unifi/insights--columns--desktop--light.png` — **unifi: columns desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/insights--columns--desktop--light.png` — **cortex: columns desktop/light unavailable** (context only; skip ledger), `$D/reference/unifi/insights--empty-search--desktop--light.png` — **unifi: empty-search desktop/light unavailable** (context only; skip ledger), `$D/router/cortex/insights--empty-search--desktop--light.png`.

### Logs

1. **LG01 [P1] — Page framing.** Cortex adds **Events | System Log | Kernel Log** LuCI tabs above the event table; UniFi's Logs view has no equivalent tab strip. Fix `view/cortex/logs.js`, `menu-cortex.js`, `cascade.css`: put raw syslog/kernel diagnostics behind an advanced link and preserve the reference main event layout. Evidence: `$D/reference/unifi/logs--base--desktop--light.png`, `$D/cortex-native/cortex/logs--base--desktop--light.png`.
2. **LG02 [P2] — Filters.** UniFi provides Search/refresh, an info strip, **1D/3D/1W/2W/1M**, severity controls and General/Audit choices. Cortex has minimum severity plus Category/Program filters and no time/type capsule. Fix `logs.js`: reproduce the controls and represent unsupported retained ranges/Audit records with the reference empty result. The RAM ring buffer cannot honestly supply a month of logs. Evidence: `$D/reference/unifi/logs--base--desktop--light.png`, `$D/cortex-native/cortex/logs--base--desktop--light.png`, `$D/reference/unifi/logs--empty-search--desktop--light.png`, `$D/cortex-native/cortex/logs--empty-search--desktop--light.png`.
3. **LG03 [P2] — Event semantics.** Reference Event/Description are controller events; Cortex uses syslog program/facility and raw message. It caps rendering at **500** and polls every **15 s**. Fix `logs.js`: normalize supported event categories and phrasing into the reference hierarchy, while retaining a raw-detail expansion for diagnostics. Never invent controller audit events. Evidence: `$D/reference/unifi/logs--row-hover--desktop--light.png`, `$D/cortex-native/cortex/logs--row-hover--desktop--light.png` — **cortex: row-hover desktop/light unavailable** (context only; skip ledger), `$D/supplement/unifi/logs--sort--desktop--light.png`, `$D/cortex-native/cortex/logs--sort--desktop--light.png` — **cortex: sort desktop/light unavailable** (context only; skip ledger).
4. **LG04 [P2] — Severity/detail/export.** Both use four severity segments and target **24 px** rows. Cortex's notice segment is hard-coded **#e8b500**, and the side links do not match Push Notification Settings/Export to SIEM. Fix `logs.js`, `cortex/app.css`: use measured severity tokens and the reference event-detail/export affordances; offer supported local download, and an honest unavailable SIEM/notification state. Evidence: `$D/reference/unifi/logs--columns--desktop--light.png` — **unifi: columns desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/logs--columns--desktop--light.png`, `$D/reference/unifi/logs--base--desktop--light.png`, `$D/cortex-native/cortex/logs--base--desktop--light.png`.
5. **LG05 [P1] — Phone rows.** Cortex expands descriptions into wrapping multi-line rows, keeps only Description/Severity and puts time/program into a subtitle. UniFi's web table stays dense and horizontally scrollable. Fix `logs.js`, `cortex/app.css` with G11: preserve columns, row density and scrolling. Evidence: `$D/reference/unifi/logs--base--phone--light.png`, `$D/cortex-native/cortex/logs--base--phone--light.png`.

### Settings Overview

1. **OV01 [P1] — Section inventory/order.** Cortex shows Networks, WiFi, Internet and VPN Server boxes. The reference's enabled feature set includes different summaries, including its policy/object/service structures; these must be inventoried for the chosen version rather than inferred from the earlier plan. Fix `view/cortex/set/overview.js`: reproduce reference section order and empty section shells, with only real router counts/data. Evidence: `$D/reference/unifi/overview--base--desktop--light.png`, `$D/cortex-native/cortex/overview--base--desktop--light.png`.
2. **OV02 [P2] — Summary columns.** Cortex's Networks summary omits Available/VLAN detail and its WiFi summary has Name/Network/Radios/Status rather than the reference radio-band/broadcasting-AP/client/security roles. Fix `set/overview.js`: use the same ordered summary columns as the corresponding settings list, including '-' for unavailable data. Evidence: `$D/reference/unifi/overview--base--desktop--light.png`, `$D/cortex-native/cortex/overview--base--desktop--light.png`.
3. **OV03 [P2] — Collapse/link behavior.** Both use bordered collapsible boxes, but Cortex's heading is a 32 px icon/label row and collapse is an unanimated `display:none` body change; footer links navigate through different editors and LuCI VPN pages. Fix `set/overview.js`, `cortex/set.js`, `cortex/set.css`: match header/collapse/link spacing and retain contextual native editors where supported. Evidence: `$D/reference/unifi/overview--collapsed--desktop--light.png` — **unifi: collapsed desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/overview--collapsed--desktop--light.png`.
4. **OV04 [P1] — VPN management path.** Cortex's Create New VPN Server goes to the generic LuCI interface editor rather than UniFi's VPN Server form. Fix `set/overview.js` and a supported VPN editor: present the same form/empty state while retaining WireGuard's actual capabilities; do not imply Teleport/UniFi gateway functionality. Evidence: `$D/reference/unifi/overview--base--desktop--light.png`, `$D/cortex-native/cortex/overview--base--desktop--light.png`.

### Internet

1. **IT01 [P1] — WAN list and empty state.** The reference table has ISP/Name/Interface/VLAN/addresses/Port/Uptime and WAN utilization/latency roles. Cortex defines Name/Connection/Port/VLAN/addresses/Uptime, but with no configured WAN replaces the entire table with explanatory prose. Fix `view/cortex/set/internet.js`: preserve the reference table/empty-state structure and its supported action hierarchy; keep the LAN-gateway disclosure subordinate. No GPON WAN is available today. Evidence: `$D/reference/unifi/internet--base--desktop--light.png`, `$D/cortex-native/cortex/internet--base--desktop--light.png`.
2. **IT02 [P1] — Extra main-page sections.** Cortex appends Flow Offloading, Fibre bring-up, speed-test history and latency-target administration; these create a substantially longer/different page. Fix `set/internet.js`, `cortex/hw.js`, `cortex/speedtest.js`, `cortex/latency.js`: place diagnostics and bring-up material behind an advanced/detail entry while matching the reference WAN configuration/SLA layout. Evidence: `$D/reference/unifi/internet--base--desktop--light.png`, `$D/cortex-native/cortex/internet--base--desktop--light.png`, `$D/reference/unifi/internet--edit-full--desktop--light.png`, `$D/cortex-native/cortex/internet--edit-full--desktop--light.png`.
3. **IT03 [P2] — Editor hierarchy.** Cortex opens a full-page Name/Connection Type/Port/VLAN/IP/gateway/PPPoE/DNS/IPv6/MTU form with its three-button bar. UniFi uses its existing WAN identity and reference sections, speed/role assignment and advanced controls. Fix `set/internet.js`, `cortex/set.js`: reproduce field order/conditional sections and reference action placement; keep browser-port lockout and rollback behavior. Evidence: `$D/reference/unifi/internet--edit--desktop--light.png` — **unifi: edit desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/internet--edit--desktop--light.png` — **cortex: edit desktop/light unavailable** (context only; skip ledger), `$D/reference/unifi/internet--new--desktop--light.png` — **unifi: new desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/internet--new--desktop--light.png`, `$D/reference/unifi/internet--new-advanced--desktop--light.png` — **unifi: new-advanced desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/internet--new-advanced--desktop--light.png`.
4. **IT04 [P2] — Unsupported services versus available settings.** DHCP/static/PPPoE, DNS, MTU, VLAN and supported IPv6 are available. WAN SLA/multi-WAN statistics and UniFi gateway services have no complete data equivalent. Fix `set/internet.js`: match unavailable/empty service slots; do not substitute speed-test history for WAN utilization history. Evidence: `$D/reference/unifi/internet--new-full--desktop--light.png`, `$D/cortex-native/cortex/internet--new-full--desktop--light.png`, `$D/reference/unifi/internet--input-focus--desktop--light.png` — **unifi: input-focus desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/internet--input-focus--desktop--light.png`.
5. **IT05 [P2] — Hardware wording/icons.** Cortex displays masked ONT identity, monitor/laser state and engineering checklists with technical monospace fields; Network has no equivalent Nokia bring-up checklist. Fix `set/internet.js`, `cortex/hw.js`: move these under a clearly separate hardware-details disclosure and retain masking. Do not expose the serial/password/calibration merely to fill a reference field. Evidence: `$D/reference/unifi/internet--base--desktop--light.png`, `$D/cortex-native/cortex/internet--base--desktop--light.png`.

### Networks

1. **NW01 [P2] — Table and port-profile extension.** UniFi's network list includes VLAN ID when applicable and its normal routing/DHCP/subnet columns. Cortex conditionally hides VLAN ID and adds a separate **four-row Port Profiles box**. Fix `view/cortex/set/networks.js`, `cortex/vlanui.js`: match the conditional column policy and move per-port profiles to the same contextual port-management path as the reference. Evidence: `$D/reference/unifi/networks--base--desktop--light.png`, `$D/cortex-native/cortex/networks--base--desktop--light.png`.
2. **NW02 [P1] — Global settings inventory.** UniFi includes Global Switch Settings and related DHCP/IGMP/mDNS/RADIUS controls or sections; Cortex has only a subset, including newly added bridge multicast snooping/querier controls. Fix `set/networks.js`: map supported IGMP/MLD/DHCP/firewall settings into the reference sections and display unsupported switch/RADIUS service states honestly. Verify the current source rather than the earlier build log, which predates the IGMP additions. Evidence: `$D/reference/unifi/networks--base--desktop--light.png`, `$D/cortex-native/cortex/networks--base--desktop--light.png`, `$D/reference/unifi/networks--edit-full--desktop--light.png`, `$D/cortex-native/cortex/networks--edit-full--desktop--light.png`.
3. **NW03 [P2] — Create/edit field hierarchy.** Cortex uses its own Name/VLAN/zone-isolation choices, gateway CIDR, DHCP mode/range/lease/DNS then a single Advanced fold. UniFi's reference editor groups these settings differently and exposes additional per-network options. Fix `set/networks.js`, `cortex/set.js`: match group headings, labels, radio/control choices and field visibility; keep the existing OpenWrt VLAN/isolation implementation underneath. Evidence: `$D/reference/unifi/networks--new--desktop--light.png`, `$D/cortex-native/cortex/networks--new--desktop--light.png`, `$D/reference/unifi/networks--edit--desktop--light.png`, `$D/cortex-native/cortex/networks--edit--desktop--light.png`.
4. **NW04 [P2] — Advanced controls/help.** Cortex shows IPv6 delegation/RA/DHCPv6, upstream gateway/router DNS and bridge multicast options with below-field prose. Reference advanced sections and per-label info affordances differ. Fix `set/networks.js`, `cortex/set.js`, `cortex/set.css`: align supported advanced fields and use G14's help controls without hiding lockout warnings. Evidence: `$D/supplement/unifi/networks--new-advanced--desktop--light.png`, `$D/cortex-native/cortex/networks--new-advanced--desktop--light.png`, `$D/reference/unifi/networks--new-full--desktop--light.png`, `$D/cortex-native/cortex/networks--new-full--desktop--light.png`.
5. **NW05 [P1] — Mobile editor/list.** Cortex stacks labels/controls and raises field text to **16 px**, while its table/box navigation follows its custom mobile policy. The reference web editor/table must be measured at 412 px rather than assumed responsive. Fix `cortex/set.css` and `set/networks.js`: apply the reference wrapping/overflow/panel behavior, preserving native zoom/accessibility where the accepted target permits it. Evidence: `$D/reference/unifi/networks--input-focus--phone--light.png`, `$D/cortex-native/cortex/networks--input-focus--phone--light.png`, `$D/reference/unifi/networks--base--phone--light.png`, `$D/cortex-native/cortex/networks--base--phone--light.png`.

### WiFi

1. **WF01 [P2] — List columns and labels.** UniFi uses Name/Network/Broadcasting APs/Radio Band/Clients/Security; Cortex uses Name/Network/Radios/Security/Clients/Status. Fix `view/cortex/set/wifi.js`: align order/roles and show the single router's supported broadcasting-radio information without inventing managed APs. Evidence: `$D/reference/unifi/wifi--base--desktop--light.png`, `$D/cortex-native/cortex/wifi--base--desktop--light.png`.
2. **WF02 [P1] — Page-wide AP settings.** UniFi places global AP/radio/meshing/related controls below its WiFi list. Cortex instead has a separate editable Radios table and an all-radios-off notice. Fix `set/wifi.js`: reproduce the reference global section hierarchy and disabled/unsupported states; keep the warning that both actual radios are off. There is no installed band-steering/meshing controller equivalent. Evidence: `$D/reference/unifi/wifi--base--desktop--light.png`, `$D/cortex-native/cortex/wifi--base--desktop--light.png`, **unifi: radio-editor desktop/light missing** (context only; skip ledger), `$D/cortex-native/cortex/wifi--radio-editor--desktop--light.png`.
3. **WF03 [P2] — SSID editor.** Cortex's Name/Password/Network/Radios/Enabled order and Advanced fold differ from UniFi's reference SSID form sections/options. Fix `set/wifi.js`, `cortex/set.js`: align supported security, band, VLAN/network and advanced fields, preserving WPA3/OWE PMF requirements and unknown OpenWrt options. Evidence: `$D/reference/unifi/wifi--edit--desktop--light.png`, `$D/cortex-native/cortex/wifi--edit--desktop--light.png`, `$D/reference/unifi/wifi--new--desktop--light.png`, `$D/cortex-native/cortex/wifi--new--desktop--light.png`, `$D/supplement/unifi/wifi--new-advanced--desktop--light.png`, `$D/cortex-native/cortex/wifi--new-advanced--desktop--light.png`.
4. **WF04 [P2] — Radio editor and channel-width chips.** Cortex exposes hardware-specific radio Channel/Width/Power/Country editors and **20/40 MHz on 2.4 GHz, 20/40/80 MHz on 5 GHz**. Reference 6 GHz/160/320 MHz and newer PHY options have no matching hardware here. Fix `set/wifi.js`, `cortex/set.css`: reproduce chip geometry/selection and the reference unsupported-state treatment; never offer a width/PHY the driver cannot use. Evidence: **unifi: radio-editor desktop/light missing** (context only; skip ledger), `$D/cortex-native/cortex/wifi--radio-editor--desktop--light.png`, `$D/reference/unifi/wifi--edit-full--desktop--light.png`, `$D/cortex-native/cortex/wifi--edit-full--desktop--light.png`.
5. **WF05 [P2] — Actions and password/help presentation.** Cortex always shows Save/Apply plus a Show password link and inline help. UniFi's dirty bar, password reveal control and info icons differ. Fix `set/wifi.js`, `cortex/set.js`, `cortex/set.css` using G13/G14; do not reveal an existing key during capture/testing. Evidence: `$D/reference/unifi/wifi--input-focus--desktop--light.png`, `$D/cortex-native/cortex/wifi--input-focus--desktop--light.png`, `$D/reference/unifi/wifi--new-full--desktop--light.png`, `$D/cortex-native/cortex/wifi--new-full--desktop--light.png`.

### Zones

1. **ZN01 [P1] — Table inventory.** UniFi's compact zone table is **Zone Name | Networks / Interfaces**. Cortex adds **To Gateway, From Gateway, Within Zone, Masquerading, MSS Clamping** and an underlying fw4-name subline. Fix `view/cortex/set/zones.js`, `cortex/fw.js`: move policy/NAT diagnostics into zone details and match the two-column list. The actual Internal/External/Gateway set must remain dynamic, not six invented zones. Evidence: `$D/reference/unifi/zones--base--desktop--light.png`, `$D/cortex-native/cortex/zones--base--desktop--light.png`.
2. **ZN02 [P2] — Matrix/list hierarchy and density.** Both use a zone matrix, but Cortex nests it in a padded bordered wrapper and inserts a pair-default editor beneath selection. Its cells declare **148×32 px**, with table grid edges causing the observed **33 px** pitch. Fix `cortex/fw.js`, `cortex/set.css`: match the measured matrix origin, borders, cell pitch and selected-cell treatment; keep OpenWrt verdict semantics. Evidence: `$D/reference/unifi/zones--base--desktop--light.png`, `$D/cortex-native/cortex/zones--base--desktop--light.png`, `$D/supplement/unifi/zones--matrix-pair--desktop--light.png`, `$D/cortex-native/cortex/zones--matrix-pair--desktop--light.png`.
3. **ZN03 [P3] — Matrix separators.** Reference neutral matrix cells have **rgb(238,240,241)** borders in the light capture; Cortex uses **rgba(33,35,39,.07)**. The allow/block fills and borders already agree at **#ebfaef/#b1ecc3** and **#fdeced/#f9aeb1**; preserve those matches. Fix `cortex/set.css`: map neutral and selected grid separators to the measured reference tokens, including the dark variant. Evidence: `$D/reference/unifi/zones--base--desktop--light.png`, `$D/cortex-native/cortex/zones--base--desktop--light.png`, `$D/supplement/unifi/zones--matrix-pair--desktop--light.png`, `$D/cortex-native/cortex/zones--matrix-pair--desktop--light.png`.
4. **ZN04 [P1] — Zone editor shell/fields.** UniFi opens its contextual create/edit panel; Cortex replaces the whole page with an editor and extra firewall policy/NAT/default controls. Fix `cortex/fw.js`, `cortex/set.js`, `cortex/set.css`: match shell/field grouping and actions, retaining name validation, network assignment and default-policy protection. Evidence: `$D/reference/unifi/zones--zone-new--desktop--light.png`, `$D/cortex-native/cortex/zones--zone-new--desktop--light.png`, `$D/reference/unifi/zones--zone-edit--desktop--light.png`, `$D/cortex-native/cortex/zones--zone-edit--desktop--light.png`, `$D/reference/unifi/zones--zone-new-full--desktop--light.png`, `$D/cortex-native/cortex/zones--zone-new-full--desktop--light.png`.
5. **ZN05 [P2] — Pair actions and rule context.** Reference cell selection filters policies in the same view and provides its contextual rule actions; Cortex also exposes a direct New Connections form and links to LuCI. Fix `zones.js`, `cortex/fw.js`: reproduce the pair-selection/clear state and policy creation context; keep the management-zone lockout guard as a necessary platform-specific dialog. Evidence: `$D/supplement/unifi/zones--matrix-pair--desktop--light.png`, `$D/cortex-native/cortex/zones--matrix-pair--desktop--light.png`, `$D/reference/unifi/zones--policy-new--desktop--light.png`, `$D/cortex-native/cortex/zones--policy-new--desktop--light.png`, `$D/reference/unifi/zones--reorder--desktop--light.png` — **unifi: reorder desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/zones--reorder--desktop--light.png`.

### Firewall Policies

1. **FP01 [P1] — Page IA.** The reference firewall policies table is part of the Zones/Policy Engine workflow; Cortex adds a separate **Firewall Policies** settings entry with its own filters and table page. Fix `view/cortex/set/policies.js`, `view/cortex/set/zones.js`, `menu-cortex.js`: align navigation and shared selected-zone/filter state; preserve deep links to a filtered table. Evidence: `$D/reference/unifi/policies--base--desktop--light.png`, `$D/cortex-native/cortex/policies--base--desktop--light.png`, `$D/reference/unifi/zones--base--desktop--light.png`, `$D/cortex-native/cortex/zones--base--desktop--light.png`.
2. **FP02 [P2] — Columns and rule statistics.** Reference fields include Hits/Last Hit plus its ordered zone/address/port/ID columns. Cortex instead adds Schedule/Enabled and exposes no Hits/Last Hit. Fix `cortex/fw.js`: match the ordered table and contextual enable/schedule placement; use '-' for missing counters until actual nftables counter/history data are collected. Do not fabricate timestamps. Evidence: `$D/reference/unifi/policies--base--desktop--light.png`, `$D/cortex-native/cortex/policies--base--desktop--light.png`.
3. **FP03 [P1] — Create/edit shell.** UniFi uses a right-hand policy editor with ordered source/action/destination and advanced conditions. Cortex opens a full-page form and its always-visible Save/Apply bar. Fix `cortex/fw.js`, `cortex/set.js`, `cortex/set.css`: reuse a matching editor panel, field grouping and dirty actions while preserving fw4 rule ordering, target/family/protocol/schedule/logging semantics. Evidence: `$D/reference/unifi/policies--policy-new--desktop--light.png`, `$D/cortex-native/cortex/policies--policy-new--desktop--light.png`, `$D/reference/unifi/policies--policy-new-full--desktop--light.png`, `$D/cortex-native/cortex/policies--policy-new-full--desktop--light.png`.
4. **FP04 [P2] — Reordering and built-in rules.** Cortex uses an explicit Reorder mode with its own movement controls and lock icons; the reference contextual reorder/default-policy treatment differs. Fix `cortex/fw.js`, `policies.js`: reproduce selection/reorder feedback and locked-row styling; do not allow OpenWrt implicit/built-in rules to be edited as ordinary custom rules. Evidence: `$D/reference/unifi/policies--reorder--desktop--light.png` — **unifi: reorder desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/policies--reorder--desktop--light.png`, `$D/reference/unifi/zones--reorder--desktop--light.png` — **unifi: reorder desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/zones--reorder--desktop--light.png`.

### Firewall & Security

1. **SC01 [P1] — Duplicate policy IA.** Cortex exposes separate Port Forwarding, Traffic Rules and Zones boxes in addition to its Zones/Firewall Policies pages. UniFi's reference uses its Policy Engine/legacy traffic-rule entry model, with newer releases adding Policy Table/Objects/Routing. Fix `view/cortex/set/security.js`, `menu-cortex.js`, `cortex/fw.js`: select the versioned reference IA and consolidate duplicate editors around the same rule model. Evidence: `$D/reference/unifi/security--base--desktop--light.png`, `$D/cortex-native/cortex/security--base--desktop--light.png`.
2. **SC02 [P2] — List columns.** Cortex's forward columns are Name/From/Protocol/Port/Forward IP/Forward Port/Status, and traffic rules use Name/Action/Protocol/Source/Destination/Status. These differ from the reference policy-type/filter/list presentation. Fix `set/security.js`: match the chosen reference list and expose raw fw4 details contextually. Empty forwarding lists must keep the reference create/empty hierarchy. Evidence: `$D/reference/unifi/security--base--desktop--light.png`, `$D/cortex-native/cortex/security--base--desktop--light.png`, `$D/reference/unifi/security--forward-new--desktop--light.png` — **unifi: forward-new desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/security--forward-new--desktop--light.png`.
3. **SC03 [P1] — Editor models.** Cortex creates full-page forwarding/rule forms with its own From/To Zone and Source/Destination wording, while UniFi opens its corresponding contextual policy form. Fix `set/security.js`, `cortex/set.js`: match field order/control type/advanced grouping and use the shared dirty transaction UI. Forward/rule values are supported; DPI/region/domain/IDS conditions may not be. Evidence: `$D/reference/unifi/security--forward-new--desktop--light.png` — **unifi: forward-new desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/security--forward-new--desktop--light.png`, `$D/reference/unifi/security--forward-advanced--desktop--light.png` — **unifi: forward-advanced desktop/light unavailable** (context only; skip ledger), `$D/cortex-native/cortex/security--forward-advanced--desktop--light.png`, **unifi: rule-new desktop/light missing** (context only; skip ledger), `$D/cortex-native/cortex/security--rule-new--desktop--light.png`, **unifi: rule-advanced desktop/light missing** (context only; skip ledger), `$D/cortex-native/cortex/security--rule-advanced--desktop--light.png`.
4. **SC04 [P2] — Security service absence.** OpenWrt fw4 rules/NAT are not CyberSecure/UniFi threat detection. Fix `set/security.js` and the settings navigation: use the reference unavailable/empty service presentation for absent services and keep real local firewall rules accessible; do not label existing port rules as observed threats. Evidence: `$D/reference/unifi/security--base--desktop--light.png`, `$D/cortex-native/cortex/security--base--desktop--light.png`.

### Phone

1. **PH01 [P1, no equivalent] — Extra page.** Network has **no Phone/FXS settings page**; Cortex has Phone Service, SIP Accounts, Line, TR-069 Provisioning, FXS status and Bring-up sections. Fix `view/cortex/set/phone.js`, `menu-cortex.js`: put this supported Nokia extension in a clearly separate advanced hardware area if the main settings IA must match Network. Do not pretend a UniFi Talk screenshot is a Network page. Evidence: `$D/cortex-native/cortex/phone--base--desktop--light.png`; **unifi: base desktop/light no-equivalent** (context only; skip ledger) is explicitly no-equivalent.
2. **PH02 [P2] — Form/table density.** Cortex's SIP table uses **36 px** headers and **41 px** account rows and engineering-state prose; the closest acceptable reference substitute is the standard 32 px settings table/form pattern, not an invented telephony layout. Fix `cortex/voice.js`, `set/phone.js`, `cortex/set.css`: apply shared density, field spacing and contextual help while retaining actual service/registration/line status. Evidence: `$D/cortex-native/cortex/phone--base--desktop--light.png`, `$D/cortex-native/cortex/phone--account-new--desktop--light.png`, `$D/cortex-native/cortex/phone--account-full--desktop--light.png`; comparison reference is `$D/reference/unifi/networks--base--desktop--light.png`/`$D/reference/unifi/networks--new--desktop--light.png` only for shared component geometry.
3. **PH03 [P2] — Immediate actions and diagnostics.** Cortex includes immediate service/provisioning/SIP actions, driver/device-tree/firmware status and bring-up material. Fix `cortex/voice.js`, `set/phone.js`: separate safe status from active operations, use the shared reference-shaped confirmation/dirty controls where applicable, and retain the actual phone safety semantics. Captures do not enable service, send an Inform, apply SIP details or operate the line. Evidence: `$D/cortex-native/cortex/phone--base--desktop--light.png`, `$D/cortex-native/cortex/phone--account-new--desktop--light.png`; no direct Network equivalent.

### System

1. **SY01 [P1] — Tabs and navigation.** The 10.6 reference System uses **General | Backups**. Cortex uses **General | Password | Maintenance | Firmware** when slot support exists. The 11.1 console moves management to `settings/management/general`; this is a separate version difference. Fix `view/cortex/set/system.js`, `menu-cortex.js`: reproduce the selected version's tabs and group platform-specific password/slot functions under a compatible advanced entry. Evidence: `$D/reference/unifi/system--base--desktop--light.png`, `$D/cortex-native/cortex/system--base--desktop--light.png`, `$D/reference/unifi/system--backups--desktop--light.png`, `$D/cortex-native/cortex/system--maintenance--desktop--light.png`.
2. **SY02 [P2] — General fields.** Cortex edits Device Name/timezone/NTP/server lists and appearance, including a custom logo upload. UniFi's general settings have a different management/application/service inventory. Fix `set/system.js`, `cortex/brand.js`: match supported field labels/order/section headings and move extensions out of the reference form sequence. Evidence: `$D/reference/unifi/system--base--desktop--light.png`, `$D/cortex-native/cortex/system--base--desktop--light.png`.
3. **SY03 [P1] — Backups/maintenance.** Cortex's Maintenance is a row of links to LuCI backup/flash, reboot and other system pages; the reference has a native Backups view. Fix `set/system.js` and a matching backup panel: expose supported backup/restore functions in the reference hierarchy while preserving OpenWrt firmware/slot safeguards. Evidence: `$D/reference/unifi/system--backups--desktop--light.png`, `$D/cortex-native/cortex/system--maintenance--desktop--light.png`, `$D/cortex-native/cortex/system--firmware--desktop--light.png`.
4. **SY04 [P2] — Password and reboot dialogs.** Cortex adds a root-account password form and a platform-specific reboot confirmation; Network may place account management in a different product/shell. Fix `set/system.js`, `cortex/set.css`: match shared modal/input/button geometry where equivalent, retain the root-account explanation, and keep destructive operations explicit. No password was read/set and no reboot confirmation was accepted. Evidence: **unifi: reboot-confirm desktop/light missing** (context only; skip ledger), `$D/cortex-native/cortex/system--reboot-confirm--desktop--light.png`, `$D/cortex-native/cortex/system--password--desktop--light.png`.
5. **SY05 [P2] — Firmware-slot extension.** Cortex's Firmware tab/Keep OpenWrt/Return to stock state has no Network equivalent. Fix `set/system.js`, `cortex/slot.js`: retain it as an advanced Nokia-specific extension with reference form/card styling; never remove the trial-boot safeguards to improve a match score. Evidence: `$D/cortex-native/cortex/system--firmware--desktop--light.png`; **unifi: firmware desktop/light missing** (context only; skip ledger) is no-equivalent.

### Login

1. **LI01 [P1] — Form hierarchy.** The freshly captured unauthenticated 10.6 login has its wordmark, version, two **340×34 px** inputs, an **18×18 px Remember me** checkbox and a **340×34 px SIGN IN** button. Cortex instead has Nokia/model identity, local-account fields and OpenWrt attribution, with no Remember me row. This changes the vertical rhythm even though both use a navy gradient. Fix `packages/luci-theme-cortex/ucode/template/themes/cortex/sysauth.ut` and `cascade.css`: match the measured form spacing and control positions using honest local-session semantics and legal branding. The owner's cloud console was never logged out. Evidence: `$D/login/unifi/login--base--desktop--light.png`, `$D/cortex-native/cortex/login--base--desktop--light.png`.
2. **LI02 [P2] — Input typography and shape.** The local reference inputs measure **12 px**, normal line height, transparent background and **0 px radius**; the reference button is 34 px high. The reference login uses **Lato**, **12/18 px** captions in **rgb(150,155,163)** and a **10 px/400** button label. Cortex uses Inter, **11/16 px** captions and an **11 px/600** button with **.06em** spacing; its inputs are **13 px**, radius **4 px**. Fix `sysauth.ut`, `cascade.css`: give login-specific input/label/button roles the recorded dimensions, font sizes, borders and focus colours rather than relying on the 13/20 application defaults. Evidence: `$D/login/unifi/login--base--desktop--light.png`, `$D/cortex-native/cortex/login--base--desktop--light.png`, `$D/login/unifi/login--focus--desktop--light.png`, `$D/cortex-native/cortex/login--focus--desktop--light.png`.
3. **LI03 [P2] — Wording/options/branding.** Cortex uses **LOG IN** versus the reference **SIGN IN**, and displays a local root-account username rather than a cloud account abstraction. Fix `sysauth.ut`: match case and verified spacing while retaining the supported local-account wording. Do not add a nonfunctional Remember me option or copy vendor wordmark/font assets. Evidence: `$D/login/unifi/login--base--desktop--light.png`, `$D/cortex-native/cortex/login--base--desktop--light.png`.

## Cannot match 1:1, and the acceptable substitute

| Area | Why an exact content/asset match is unavailable | Closest acceptable substitute |
|---|---|---|
| Brand and product/client imagery | Ubiquiti's logos, icon paths and device/product renders are copyrighted assets and are not shipped here | Original Cortex/Nokia identity and legal thin-stroke/device glyphs in the same measured slots; similar size/weight, not copied SVG paths |
| Fonts | The vendor-distributed font files are excluded | Use the bundled OFL Inter in the application and at sign-in, with measured text-role sizes, weights and spacing |
| Inventory | The router has one managed gateway and four LAN ports, not simulated UniFi switches/APs | One honest device row, four real ports, zero counts and reference-shaped empty collections |
| WAN/GPON | No operational GPON WAN/data path in the observed configuration | Reference empty WAN/history states; separate masked hardware status. Do not fill Internet charts with undisclosed LAN data |
| WiFi | Both radios are off in the observed state; hardware has no 6 GHz/newer PHY capability | Reference unavailable/off/no-client states, '-' in unsupported columns, supported band/width choices only |
| Experience/manufacturer/classification | No UniFi experience algorithm, complete OUI inventory or UniFi DPI classifier is installed | Clearly described local heuristic; Private/Unknown/'-' and protocol-based categories using the reference presentation |
| Flows/IDS/audit/anomalies/long history | fw4/nlbwmon/collectd and the RAM log buffer do not supply the full UniFi flow, threat, audit, anomaly and retention datasets | Corresponding UniFi empty/unsupported states; collect genuine counters/history before enabling populated versions |
| Policy Hits and Last Hit | The firewall configuration view has no per-policy counter feed or last-hit timestamps | Display unavailable values and preserve access to the configured rule, schedule and enabled state |
| PoE/adoption/UniFi updates/console services | No PoE hardware, UniFi adoption service, firmware-service API, Teleport/CyberSecure/HA controller | Unsupported controls and empty service sections; supported local firmware/system actions remain clearly distinct |
| Phone and firmware slots | Nokia FXS/SIP/TR-069 and stock/OpenWrt trial slots are platform-specific functions outside Network | Advanced extension pages using the shared settings/modal tokens and preserving the existing safeguards |
| Login/accounts/app shell | Local LuCI root authentication differs from cloud UI accounts and Site Manager | Matching local-form geometry with honest account/session wording and legal branding; select one explicit shell/version target |
| Login "Remember me" (LI01) | A LuCI session lasts until sign-out or its timeout; there is no separate persistent-login capability | The row is left out; the wordmark, version line, inputs and their spacing keep the measured positions, so the button sits one row higher |
| Channel exclusion, meshing, speed limits (WF02) | OpenWrt has no per-channel exclusion list, wireless mesh controller, per-WiFi rate limiter or vendor companion app | The Channel Plan shows each radio's real channel/width availability from the regulatory flags; the other rows show the reference controls disabled, each with its reason |
| RADIUS, 802.1X, rogue DHCP, mDNS proxy, network lists (NW02) | None of these services is installed | The reference rows are disabled with their reasons; STP, IGMP snooping, jumbo frames and the security posture are read from the real bridge and zone settings |
| DHCP relay, static IPv6 interface (NW03) | The network editor cannot configure dhcrelay or a static IPv6 prefix | The choices are shown disabled in the reference order |
| Device/network/app/domain/region matches, port lists (FP03, SC03) | fw4 rules and DNAT redirects match zones, addresses, MACs and ports only | The choices are shown disabled in the reference editor order |
| Auto Backup (SY03) | OpenWrt keeps no scheduled configuration backups | Restore and Download work through LuCI's backup endpoints; Auto Backup is shown off and disabled |

## Acceptance checklist

Every page must pass these common checks in **1440×900 DPR1** and **412×915 DPR2 touch**, light and dark: frame/content/component sizes within **1 CSS px**; colours equal the target's resolved tokens (zero colour tolerance); text role sizes/weights/line heights/spacing equal; same visible component/section/column order; no extra generic cards/toolbars; same hover/focus/active/selected/empty/editor states; legal asset/data exceptions documented. Exported rasters must be genuine **1440×900** and **824×1830** viewport images, without repeated tiles or scaling a smaller image. Full-page/editor exports are additional images, not substitutes for viewport captures.

The script checks measured geometry, styles and state coverage and prints per-page results. A person must also review the paired images, data exceptions and interaction checklist; an unavailable capture or untested operation is not a pass.

| Page | Additional required acceptance checks |
|---|---|
| Dashboard | 280 px console column; matching widget grid and toolbar; 4 range states; metric/legend controls; hover tooltip and source/range formatting; no-data and WiFi-off states; Widgets dialog; latency details/editor; complete phone scroll order |
| Clients | Full filter/view inventory and default columns including Channel; 28 px header/33 px rows for 10.6; 6 px status dot; matching hover/20% selection; sort arrow; pager/column picker; empty search; 3 panel tabs and full scroll; Esc/close/refresh/deep-link behavior; keyboard row/header access; phone wide-table/sheet behavior |
| Devices | One honest gateway row; reference columns and filter controls; offline/empty/search/selection states; 400 px panel and all 3 tabs; 4-port map and unavailable PON; reference performance/settings hierarchy; pager; phone behavior |
| Ports | Reference timeline or its exact empty state; table selection/columns; native/tagged VLAN editor including All/Block/Custom states; overview/history tooltip; no-link/empty/search/hover; safe browser-port guard; phone sheet/table layout |
| Topology | Reference filter/view/control inventory; 2 px connectors/junction geometry; legal image slots and labels; branch fold/expand; pan/navigation mode/reset/recenter/zoom; node hover/details; phone canvas/filter dimensions |
| Insights | Flows/Activity IA; correct no-blocked-flow empty state; supported Activity aggregation/columns/period disclosure; risk/time/direction/filter controls; empty search; export/customization; unknown application fallback; phone layout |
| Logs | Reference event frame; time/type/severity/category filters; 24 px rows and severity bars; normalized events; empty/search/hover/sort/detail/export states; no invented retained history; phone table behavior |
| Overview | Same section order/inventory, 32 px settings rows, summary columns, collapse/header/link geometry, zero-data sections, contextual create/manage routes, phone behavior |
| Internet | Same WAN list/empty layout and conditional editor fields; 345×32 controls/256 px label column/40 px pitch; supported MTU/VLAN/DNS/IPv6 states; dirty actions; hardware extensions separated; phone form and warning behavior |
| Networks | Default/VLAN table condition; global settings inventory; existing/new/advanced/DHCP/DNS/IPv6/isolation states; info controls; dirty bar; locked management network state; table/editor mobile behavior |
| WiFi | Reference list column order/global sections; existing/new/advanced/security/PMF/network/band states; supported radio/channel/width chips; all-radios-off and no-SSID states; password reveal geometry without exposing saved keys; dirty bar; phone behavior |
| Zones | 2-column list; correct dynamic zone count; matrix origin/cell colours/pitch/selection; zone create/edit forms; pair filter/clear; policy-create context; locked/built-in/management-zone states; phone overflow/editor behavior |
| Policies | Version-correct page placement; reference columns/filters; absent counters shown '-'; create/edit/reorder/built-in/empty states; correct panel shell; source/destination/protocol/family/schedule/logging conditions; phone behavior |
| Security | Single coherent policy IA; reference forwarding/rule/empty list and contextual editor layouts; conditional advanced fields; no invented IDS/DPI services; dirty/confirmation states; phone behavior |
| Phone | Explicitly accepted non-equivalent extension; shared 32 px table/form density and legal icons; safe status/registration/unavailable states; account editor; no accidental immediate provisioning or line operation; phone layout |
| System | Version-correct general/backup navigation; supported field order and dirty state; native backup hierarchy; account/firmware-slot exceptions; reboot confirmation geometry/focus/cancel; phone behavior |
| Login | Verified unauthenticated local reference; 340 px form where applicable, measured input/button/label spacing; focus and error layout; legal identity; honest session/account options; no logout/password changes on the owner's cloud console |

## Reproduction, evidence and omissions

Scripts: `tools/ui/unifi-diff/README.md`, `capture.py` (typed Orca browser workflow), `capture_chromium.py` (accurate raster supplement against the provided local simulator), `measure.js`, `verify.py`, `composite.py`, `support.py`, `checklist.json` and `recapture.py` (local-server lifecycle including real login). Every router batch holds `.box.lock` for its complete HTTP/session lifetime; sessions are destroyed in `finally`. The relay blocks unknown/mutating requests. No router configuration, password, bootloader or flash was changed.

Orca's desktop screenshot export repeated native-view tiles when its emulated viewport exceeded the visible embedded pane. Such exports are retained as tool evidence and are **not** accepted as complete full-size rasters. Orca's media emulation also requires checking the app's actual computed palette rather than trusting a requested “light” filename. The owner's 11.1 account's cookies are protected by Orca and were not transferred. Its screenshots/measurements remain supplementary; native full-size artifacts use the task's official local simulator.

The local simulator's older data can show offline devices after restart. Zone-based-firewall reference pages use the same kind of **browser-only described-feature/six-zone fixture** as the earlier reference harness; the real UniFi React UI renders those forms, but six simulated zones are not a statement about router hardware. A separately labelled chart-tooltip supplement supplies deterministic browser-only WAN telemetry to expose the real chart component, while preserving the ordinary empty-chart baseline. Appearance overrides are browser-side GET response changes, never saved controller settings. These qualifications travel with the capture manifest.

Validation: the final native Cortex batch produced **68/68 valid page baselines**, and all four final read-only relay audits contain **zero blocked requests**. Seven allowlist checks passed, including rejection of UCI writes, reboot, shell execution and password-file reads. The lifecycle wrapper completed a bounded UniFi login run (desktop/light), exported its states, stopped its own server and restored configuration; exit **1** was the expected missing/fidelity result. The full multi-page capture scripts and final report/composite/verification pipeline also completed; the wrapper was not redundantly rerun across the entire matrix. Both original Orca tabs were restored to their dashboard/router locations, all temporary capture sessions were destroyed, and the local simulator is stopped.

The final generated appendix below is the authoritative capture/skip ledger. It enumerates page/state/viewport/mode status, literal screenshot paths, per-page measured scores and omitted operations. An absent control is distinguished from a selector/harness failure and from a reference page that has no equivalent. Failed attempts are not silently relabelled as successful states.

## Implementation log

### 2026-12-02 — Shared table controls

- **G05 (P2).** The Cortex pager now shows the current range and count, previous and next buttons, and a choice of 25, 50, or 100 rows per page. It pages the filtered, sorted results and clamps the page when results shrink. Logs retains its cap disclosure across page changes.
- **G06 (P2).** Sort buttons show the direction and expose it through `aria-sort`. Openable rows have native buttons in their identifying cells. A refresh restores focus to the same header or row control when it is still present. The unattributed Insights row has no action.
- **Finding count.** Functional changes address 0 P1, 2 P2, and 0 P3 findings. The other 96 findings are open. The pager uses Cortex controls and spacing.
- **Validation.** All 11 host VLAN cases, JavaScript syntax checks, and both Cortex package compile targets passed. Live browser checks at desktop/light and phone/dark exercised sorting in both directions, Enter and Space activation, focus retention, row opening and Escape closing, and the 25/50/100 pager against 64 synthetic browser-only records. The test also covered filtering, page clamping, empty-result recovery, and existing desktop row density.
- **Router state.** The original seven UI files were restored and checksum verified. The temporary RPC sessions were destroyed after each batch. The read-only relay reported zero blocked browser requests. Router configuration was untouched.

The before run used the archived comparison manifest. The after run replaced 20 Cortex base captures for the five affected pages, spanning desktop and phone in light and dark. It reused the reference captures and all other archived states. The verdicts below are automatic 10.6 benchmark results. Both runs reported 306 failed, 186 missing, and 16 no-equivalent variants, with zero passing variants.

| Page | Before, result and score | After, result and score |
|---|---|---|
| Dashboard | FAIL (58) | FAIL (58) |
| Client Devices | FAIL (61) | FAIL (61) |
| Devices | FAIL (66) | FAIL (65) |
| Ports | FAIL (61) | FAIL (60) |
| Settings Overview | FAIL (70) | FAIL (70) |
| Internet | FAIL (68) | FAIL (68) |
| Networks | FAIL (62) | FAIL (62) |
| WiFi | FAIL (60) | FAIL (60) |
| Zones | FAIL (67) | FAIL (67) |
| Firewall Policies | FAIL (68) | FAIL (68) |
| Firewall & Security | FAIL (68) | FAIL (68) |
| Phone | FAIL (0) | FAIL (0) |
| System | FAIL (67) | FAIL (67) |
| Topology | FAIL (76) | FAIL (76) |
| Insights | FAIL (68) | FAIL (64) |
| Logs | FAIL (66) | FAIL (66) |
| Login | FAIL (40) | FAIL (40) |

### Limits of exact acceptance

| Checklist scope | Reason |
|---|---|
| Every page's common design, the G16 shell, G11 mobile layout, and vendor-specific page hierarchies | Exact reproduction requires permission to reproduce the UniFi design. The table changes use the Cortex interface. |
| 11.1 shell and version-specific settings hierarchy | `checklist.json` and the verifier comparisons use the 10.6 classic reference. The 11.1 captures are supplementary and do not establish comparable desktop and mobile coverage. |
| Inventory, WAN, Wi-Fi, telemetry, controller services, accounts, Phone, and firmware slots | The router's hardware, telemetry sources, and LuCI authentication limit the states that can be produced. The substitute table above records each exception and the evidence ledger records missing states. |
| Phone's automatic result | The written checklist accepts a Cortex extension. `verify.py` treats its 16 `NO-EQUIVALENT` variants as a failed page. |

### 2026-12-02 — Settings actions and extension verification

- **G07 (P2), list behavior.** Client Devices, Devices, Ports, Insights, and Logs now distinguish no matching results, an empty data source, and an unavailable source. A persistent status region announces a changed message once. Chart history retains its existing treatment. The separate Flows view remains open.
- **G13 (P1), editor behavior.** Existing forms show Save and Apply after a value changes, and hide them when it is restored. New forms can stage their defaults. Editors suspend editing, navigation, and removal controls while an operation is pending. A staged creation leaves its editor even if refreshing the Unsaved Changes indicator fails, so retrying Apply cannot create it twice. Checked apply still waits for the indicator refresh and then uses LuCI rollback.
- **Extensions.** `checklist.json` defines Cortex shared settings checks for Phone and System › Firmware. `verify.py` now uses the current Cortex measurements and native raster evidence to verify these states. The System page still needs its other required states. This supersedes the earlier blanket Phone failure.
- **Capture coverage.** The browser harness uses the intended row and control directly and verifies that interaction states actually opened. Mobile search keeps the entered query when the filter sheet closes. The System crawl opens the reboot confirmation, cancels it, and visits the existing Backup / Restore route without performing an operation. The read-only relay now recognizes CGI reads with cache-busting query strings so the crawl can use real Logs and Insights data.
- **Deployment.** The router received `cortex/{app.css,ui.js,set.css,set.js,fw.js,hw.js,voice.js}`, `view/cortex/{clients,devices,insights,logs,ports}.js`, and `view/cortex/set/{networks,internet,wifi,security}.js`. The stale router copy of `hw.js` lacked `offload()`. Syncing the repository copy restored the Internet settings view. Desktop and phone smoke tests exercised the new Internet editor, form edits and reversions on System, and no-match searches on Ports. An isolated browser fixture exercised staging, validation, rollback entry, and the indicator-failure case. The original backup remains under the rollback directory. Router configuration was untouched.
- **Host checks.** All 11 host VLAN cases, five harness tests, the JavaScript and Python syntax checks, and both Cortex package compile targets passed.

The requested benchmark is now 10.6 classic. Exact frame, mobile layout, and detailed page appearance remain open and require permission to reproduce the UniFi design. The independent table and settings changes use Cortex components.

The after run used fresh Cortex interaction captures and kept the archived references. It recovered 47 Cortex variants across 18 page states that previously lacked a valid Cortex capture. The comparison recorded 16 pass, 338 fail, and 150 missing variants. All 12 Phone variants and all four firmware-slot variants passed the shared-settings profile. Firmware contributes four passing variants to System, whose remaining comparisons still fail or lack evidence.

| Page | Before, result and score | After, result and score |
|---|---|---|
| Dashboard | FAIL (58) | FAIL (58) |
| Client Devices | FAIL (61) | FAIL (63) |
| Devices | FAIL (65) | FAIL (63) |
| Ports | FAIL (60) | FAIL (56) |
| Settings Overview | FAIL (70) | FAIL (70) |
| Internet | FAIL (68) | FAIL (68) |
| Networks | FAIL (62) | FAIL (62) |
| WiFi | FAIL (60) | FAIL (60) |
| Zones | FAIL (67) | FAIL (67) |
| Firewall Policies | FAIL (68) | FAIL (68) |
| Firewall & Security | FAIL (68) | FAIL (68) |
| Phone | FAIL (0) | PASS (100) |
| System | FAIL (67) | FAIL (79) |
| Topology | FAIL (76) | FAIL (76) |
| Insights | FAIL (64) | FAIL (63) |
| Logs | FAIL (66) | FAIL (64) |
| Login | FAIL (40) | FAIL (40) |

| Unresolved state | Evidence or reason |
|---|---|
| Dashboard one-month history | The chart selects one hour, one day, or one week. The router's configured RRD archives lack a one-month series. |
| Internet WAN row hover and existing-WAN editor | The router has no configured GPON WAN connection to show in the list or open. The new-connection editor works. |
| Dashboard Widgets, Topology Infrastructure, Insights Flows and column controls | These controls are absent from the current Cortex implementation. Their functional work remains open. |
| Missing reference states | A matching reference export is still required wherever the evidence ledger marks the UniFi side missing. Refreshing a Cortex capture only closes the Cortex side of that gap. |

### 2026-12-02 — Shared A findings

Implemented G01–G04, G08–G09, G12, G14, and G15 in the Cortex components (0 P1, 5 P2, 4 P3). Desktop tables scroll inside their own viewport and keep sticky headers. Settings lists use independent gutters and 32 px ordinary rows. The mobile properties panel starts below the header and caps at 400 px. Per-field help uses keyboard-operable native popovers for opted-in descriptions. Hardware and connectivity warnings retain their existing inline presentation. Filter folding uses 150 ms and makes folded inputs inert. The fade and drawer motions use a Cortex ease-out curve and respect reduced motion.

Reflashed-router checks passed on desktop and phone in both color modes. The fresh captures replaced the four viewport variants for Clients, Networks, Phone, and System baselines, plus Phone account and System firmware states. The comparison stayed at 16 pass, 338 fail, and 150 missing variants. Phone remained PASS (100), System remained FAIL (79) with four passing firmware variants, Clients remained FAIL (63), and Networks moved from FAIL (62) to FAIL (63). The other page verdicts and scores carried forward from the previous table. Original firmware files were backed up again after the flash, and all six deployed assets matched their source checksums. No router configuration changed.

### 2026-12-02 — Dashboard A findings

Implemented D01, D05, and D07 (1 P1, 2 P2). The Dashboard can select a real Internet or WiFi source, average or peak throughput, and a one-month window. A local bridge is labeled as local, and unsupported samples remain empty. The tooltip pairs real average and maximum archives at matching timestamps and shows the sample interval. Latency and loss without a corresponding per-source measurement remain unavailable. Latency sits with the throughput chart, and the probe method and speed-test engine/path are in details.

The deployed Dashboard passed source, range, pointer, and keyboard smoke checks in all four viewport variants. The populated tooltip used a labeled browser-only RRD fixture because the live archives lacked enough samples after the flash. No speed test or settings action was started. Dashboard remained FAIL (58), with four additional paired states moving from missing to measured failure. All other page verdicts and scores are unchanged from the shared batch. All five deployed Dashboard assets matched their source checksums.

### 2026-12-02 — Clients, Devices, Ports, and Topology A findings

Implemented CL03, CL06, DV01, DV03, PT02, PT04, and TO02–TO04 (1 P1, 8 P2). Clients uses an ordinary name cell with classification in its tooltip. Clear Filters clears search too, and client drawers follow browser Back, Forward, and direct links. Devices has a one-router table with diagnostic columns available through customization and an accessible four-port map. Ports supports independent row selection, shows absent telemetry honestly, and preserves unsaved VLAN choices during polling. Topology uses 2 px links, node status markers, and separate fit, recenter, and reset operations. Branch controls work with Enter and Space.

Live checks passed in all four viewport variants. They exercised browser navigation, clearing a search, device map visibility, port selection, the Custom VLAN field, and topology keyboard controls. No settings were submitted. Ports moved from FAIL (56) to FAIL (58), Topology from FAIL (76) to FAIL (72), and Clients and Devices remained FAIL (63). The other page results carried forward. All six deployed files were checksum-verified.

### 2026-12-02 — Insights, Logs, and network settings A findings

Implemented IN04–IN05, LG02–LG04, OV02–OV03, IT04–IT05, NW01/NW04, and WF01/WF04/WF05 (14 P2). Insights and Logs export the filtered data and protect CSV cells that begin with spreadsheet formula characters. Logs shows mapped local event levels, event details, and explicit Audit and SIEM availability. Overview folds are keyboard-accessible. Internet includes a read-only fibre disclosure and explains unavailable SLA measurements. Networks takes port assignment to Ports. WiFi lists the router's broadcasting radios and uses labeled, keyboard-operable width chips and an inline password reveal control.

Desktop and phone in both color modes passed the live checks. The tests downloaded the read-only CSV files, opened the Advanced editors and width selector, and left the password hidden. The automatic comparison remained at 16 passing variants, with 342 measured failures and 146 missing. Insights moved from FAIL (63) to FAIL (62), Logs from FAIL (64) to FAIL (63), Overview from FAIL (70) to FAIL (75), Networks from FAIL (63) to FAIL (62), and WiFi from FAIL (60) to FAIL (61). Internet remained FAIL (68) and the other results carried forward. Ten deployed files were checksum-verified. No router configuration changed.

### 2026-12-02 — Firewall, Phone, and System A findings

Implemented ZN01–ZN03/ZN05, FP01/FP02/FP04, SC01/SC04, PH01–PH03, and SY01/SY02/SY04/SY05 (5 P1, 10 P2, 1 P3). Zones uses a two-column table and a compact 32 px matrix. Zones and Firewall Policies carry the selected pair between views and create rules with that context. The table identifies disabled and scheduled rules and shows unavailable hit data. Firewall & Security links to the shared rule model and retains a dedicated port-forward editor. Phone is under Hardware extensions, with the old URL supported. It puts read-only hardware status first and requires confirmation before an immediate TR-069 Inform. System groups password, maintenance, branding and slots in Advanced and links Backups to LuCI's backup and restore page.

Live browser checks passed across all four viewport and color combinations. They opened the firewall and SIP editors, exercised pair filtering and Backups navigation, and verified that the reboot confirmation focuses Cancel and Escape returns focus to Reboot. No rule order, SIP, provisioning, password, reboot, restore, or firmware action was submitted. All nine deployed files matched their source checksums. Zones moved from FAIL (67) to FAIL (69), Firewall Policies from FAIL (68) to FAIL (69), Firewall & Security from FAIL (68) to FAIL (75), and System from FAIL (79) to FAIL (80). Phone remained PASS (100) across 12 shared-only variants, and all four firmware-slot variants passed the System extension checks. Total counts remained 16 passing, 342 measured failures, and 146 missing.

### 2026-12-02 — Sign-in and A findings handoff

Implemented LI02–LI03 (2 P2). The local sign-in uses its own caption and input rules, transparent square fields, measured caption spacing, and a 34 px Sign In control. It uses the existing Cortex/OFL Inter font and local account fields. The login-specific stylesheet overrides the application-wide 16 px phone field rule only at sign-in. All four anonymous browser checks passed. The LuCI authentication challenge returned its expected document-level HTTP 403 and all page assets loaded with zero script errors. Both login files matched their source checksums. No credentials were entered or submitted.

The six A milestones address 53 findings (7 P1, 41 P2, 5 P3). Before is the archived post-G07/G13 baseline. After uses the latest capture for each A milestone state and carries the other states and reference samples forward. This is the A batch, captured against the shell present on the router during these runs. It does not include the separate B deployment. All 11 host VLAN cases, all 5 verifier tests, changed JavaScript syntax checks and both Cortex package builds passed.

| Page | Before | After |
|---|---|---|
| Clients | FAIL (63) | FAIL (63) |
| Dashboard | FAIL (58) | FAIL (58) |
| Devices | FAIL (63) | FAIL (63) |
| Insights | FAIL (63) | FAIL (62) |
| Internet | FAIL (68) | FAIL (68) |
| Login | FAIL (40) | FAIL (62) |
| Logs | FAIL (64) | FAIL (63) |
| Networks | FAIL (62) | FAIL (62) |
| Overview | FAIL (70) | FAIL (75) |
| Phone | PASS (100) | PASS (100) |
| Firewall Policies | FAIL (68) | FAIL (69) |
| Ports | FAIL (56) | FAIL (58) |
| Firewall & Security | FAIL (68) | FAIL (75) |
| System | FAIL (79) | FAIL (80) |
| Topology | FAIL (76) | FAIL (72) |
| WiFi | FAIL (60) | FAIL (61) |
| Zones | FAIL (67) | FAIL (69) |

`verify.py` still reports 16 passing, 342 failing, and 146 missing variants. Remaining measured differences include Dashboard widget controls, inventory and Topology filter labels, the Insights Flows view, the Settings control inventory, and Login's missing Remember Me control. The local authentication model has no separate Remember Me capability. The other entries in the substitute table describe hardware and data limits. Remaining measurable layouts and missing captures are open acceptance work. Re-run the full comparison against the combined classic shell and page changes once they are deployed, including the editor and phone states. The live A UI passed its functional checks and was left in place with originals under `/tmp/uibackup`. Temporary sessions were destroyed and no router config changed.

The A deployment touched the following 30 router assets. At handoff, 26 still matched the A commits byte for byte. The other four (`cascade.css`, `cortex/app.css`, `cortex/ui.js`, and `view/cortex/clients.js`) also carried concurrent shell or drawer work. A follow-up read-only smoke test passed on the current shell in all four variants and checked the Clients list, Logs severity token, and Insights CSV helper.

| Asset directory | Files |
|---|---|
| `luci-static/cortex` | `cascade.css`, `login.css` |
| `luci-static/resources/cortex` | `app.css`, `chart.js`, `fw.js`, `latency.js`, `set.css`, `set.js`, `speedtest.js`, `ui.js`, `vlanui.js`, `voice.js` |
| `luci-static/resources/view/cortex` | `clients.js`, `dashboard.js`, `devices.js`, `insights.js`, `logs.js`, `ports.js`, `topology.js` |
| `luci-static/resources/view/cortex/set` | `internet.js`, `networks.js`, `overview.js`, `phone.js`, `policies.js`, `security.js`, `system.js`, `wifi.js`, `zones.js` |
| LuCI menu and theme template | `luci-app-cortex.json`, `sysauth.ut` |

### 2026-12-02 — Internet and WiFi creation

Reworked the two create flows using the supported behavior in IT03 and WF03. Internet asks for the physical port and connection type first. DHCP needs no extra fields. Static IP uses separate address, subnet mask, and gateway fields. PPPoE shows only the provider credentials. VLAN tagging, DNS, IPv6, MTU, and the automatically assigned profile name are under Advanced. The browser-port guard and rollback apply remain in place.

WiFi starts with name, local network, bands, and security. WPA2/WPA3 Personal is the default and password-free modes hide the password field. Advanced contains broadcast, isolation, protected management frames, and DTIM controls. The form reports when the selected radios are off. Updating an existing network preserves untouched per-radio options. Both flows offer a primary create action and a secondary Save for Later action that stages settings.

Read-only live checks and source checksums passed in desktop and phone layouts, light and dark. Synthetic fixtures covered configuration staging, rollback-enabled apply, the WAN port guard and IPv6 companion-name collision, and preservation of existing WiFi options. No router settings were submitted. The broader verifier remains FAIL for Internet (68→68) and WiFi (61→61). The archived 10.6 reference Internet creation states are unavailable. The four updated UI files were left deployed with originals backed up under `/tmp/uibackup`.

### 2026-12-02 — Claude: composition items

All 41 composition findings are implemented, deployed and committed. IT03 and WF03 (create flows) were done by Codex (0e1d8d4, "Internet and WiFi creation" above); this work keeps those flows and only replaces the Internet list (IT01/IT02).

| Group | Findings | Commit |
|---|---|---|
| Frame and phone web layout | G16, G11 | bc7bd66 |
| Detail drawers, Clients, Devices | G10, CL01, CL02, CL04, CL05, DV02, DV04, DV05, DV06 | f697be7 |
| Ports (events timeline, filters, drawer) | PT01, PT03, PT05 | b6a874b |
| Topology (sidebar, Infrastructure view) | TO01, TO05 | 61ee568 |
| Insights (Flows / Activity) | IN01, IN02, IN03 | 42e298e |
| Logs framing | LG01, LG05 | 3352f6e |
| Dashboard (console, widget slots, widget drawer) | D02, D03, D04, D06 | 0e8696a |
| Settings Overview (inventory, VPN Server drawer) | OV01, OV04 | d0e93f8 |
| Internet page structure | IT01, IT02 (IT03 by Codex) | 7e2f274 |
| Networks (page-wide settings, editor drawer) | NW02, NW03, NW05 | ba66be5 |
| WiFi page-wide AP settings | WF02 (WF03 by Codex) | 047b6b6 |
| Zone, policy and port-forward drawers | ZN04, FP03, SC02, SC03 | 2466fcf |
| System Backups | SY03 | 6107aad |
| Login composition | LI01 | 2b93a1f |

G11 was implemented literally as measured: phones keep the filter column beside the list, so there is no Filters bar. Every safeguard is unchanged: LuCI apply/rollback, VLAN anti-lockout, firewall anti-lockout confirmations, firmware-slot protections and the voice guard. The new substitute-table rows record the parts with no router equivalent: Remember me; channel exclusion and meshing; RADIUS/802.1X; DHCP relay; app/domain/region matches; Auto Backup. Earlier rows already cover PoE, anomaly, Time Machine and flows.

**Verify, per page (score).** "Before" is the baseline over Codex's pre-change comparison set. "After" pairs a fresh Cortex Chromium capture of the deployed UI (all four variants, `--sides cortex --deep`) with the same 10.6 reference/login/supplement UniFi captures; the comparison set was kept separate so the shared evidence was not altered.

| Page | Before | After |
|---|---|---|
| Clients | 61 | 70 |
| Dashboard | 58 | 62 |
| Devices | 66 | 69 |
| Insights | 68 | 65 |
| Internet | 69 | 72 |
| Login | 40 | 62 |
| Logs | 66 | 69 |
| Networks | 62 | 74 |
| Overview | 70 | 78 |
| Phone | 8 | 100 (PASS) |
| Policies | 68 | 70 |
| Ports | 61 | 63 |
| Security | 68 | 67 |
| System | 68 | 79 |
| Topology | 76 | 71 |
| WiFi | 60 | 63 |
| Zones | 67 | 72 |
| Total states | FAIL 306, MISSING 198 | PASS 16, FAIL 276, MISSING 212 |

No page passes overall: the measured token, typography and table-density differences (Codex's area) and the hardware/data substitutes remain. The Insights, Security and Topology drops, and the higher MISSING count, come mostly from the capture recipes in `tools/ui/unifi-diff/capture.py`, which still target the previous composition. About 106 Cortex states that were captured before are now recorded as unavailable:
- phone `filters-open` and `search-focus` click `.u-phonebar button`, which no longer exists by design (G11);
- phone settings `navigation` clicks `.u-setbar-btn`; the button is now `.u-setbar`;
- editor states (`networks--new/edit`, `zones--zone-*`, `*--policy-new*`, `security--forward-new/rule-*`, `wifi--radio-editor`) look for `.u-set .u-editor`. These editors now open in the right-hand drawer (`.u-pnl .u-dform .u-editor`), so the `editor` and `editor_advanced` checks need that selector;
- `internet--row-hover`, `ports--row-hover` and `.u-set > .u-sbox:first-child .u-stbl` target table positions that moved when the 10.6 sections were added.

Updating those recipes and recapturing will turn those states back into scored comparisons. No router configuration was saved or applied while capturing: editors were opened and cancelled, temporary rpcd sessions were destroyed, and the original UI files remain in `/tmp/uibackup/claude-composition/`.

<!-- GENERATED-EVIDENCE-START -->
## Generated evidence and coverage ledger

Unique numbered findings: **98** — P1 **34**, P2 **59**, P3 **5**.
Primary capture records: **970**; export statuses: captured=793, no-equivalent=16, unavailable=161.
Expected states not demonstrated as successful captures: **279 side/variant entries**. These are not counted as implementation matches.

All literal image/measurement paths, including every variant, are in `$D/evidence-index.tsv`. Exact per-entry reasons are in `$D/skipped.tsv`; numeric assertion results are in `$D/verification.json`. Side-by-side images are in `$D/sbs/`. These private runtime files stay outside the public repository.

| Page | Score | Automatic result | State counts (pass/fail/missing/no-equivalent) |
|---|---:|---|---|
| Dashboard | 58 | FAIL | 0/20/20/0 |
| Client Devices | 61 | FAIL | 0/44/6/0 |
| Devices | 66 | FAIL | 0/40/10/0 |
| Ports | 61 | FAIL | 0/36/10/0 |
| Topology | 76 | FAIL | 0/8/14/0 |
| Insights | 68 | FAIL | 0/10/20/0 |
| Logs | 66 | FAIL | 0/12/18/0 |
| Settings Overview | 70 | FAIL | 0/4/6/0 |
| Internet | 68 | FAIL | 0/12/22/0 |
| Networks | 62 | FAIL | 0/32/2/0 |
| WiFi | 60 | FAIL | 0/32/6/0 |
| Zones | 67 | FAIL | 0/28/6/0 |
| Firewall Policies | 68 | FAIL | 0/12/6/0 |
| Firewall & Security | 68 | FAIL | 0/4/18/0 |
| Phone | 0 | FAIL | 0/0/0/16 |
| System | 67 | FAIL | 0/4/22/0 |
| Login | 40 | FAIL | 0/8/0/0 |

No page is accepted from this automatic table alone. Run the manual acceptance checks above, including validation/loading/toast/destructive-dialog cases and the documented data/asset exceptions.

### Every required page/state/variant

Cells are **UniFi/Cortex**. DL=desktop light, DD=desktop dark, PL=phone light, PD=phone dark. “yes” means a captured state, not a fidelity pass. N/A means an explicitly non-equivalent page. Missing and unavailable are different outcomes.

#### Dashboard evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| chart-hover | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| chart-focus | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| range-1h | yes/yes | yes/yes | yes/yes | yes/yes |
| range-1d | yes/yes | yes/yes | yes/yes | yes/yes |
| range-1w | yes/yes | yes/yes | yes/yes | yes/yes |
| range-1m | yes/unavailable | yes/unavailable | yes/unavailable | yes/unavailable |
| wifi | yes/yes | yes/yes | yes/yes | yes/yes |
| widgets | yes/unavailable | yes/unavailable | yes/unavailable | yes/unavailable |
| latency-editor | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |

Unifi image family: `$D/reference/unifi/dashboard--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/dashboard--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Client Devices evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| row-hover | yes/yes | yes/yes | yes/yes | yes/yes |
| sort | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-overview | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-insights | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-settings | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-bottom | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-escape | yes/yes | yes/yes | yes/yes | yes/yes |
| columns | yes/yes | yes/yes | yes/yes | yes/yes |
| search-focus | yes/yes | yes/yes | yes/yes | yes/yes |
| empty-search | yes/yes | yes/yes | yes/unavailable | yes/unavailable |
| filters-collapsed | yes/yes | yes/yes | yes/unavailable | yes/unavailable |
| filters-open | missing/missing | missing/missing | missing/yes | missing/yes |

Unifi image family: `$D/reference/unifi/clients--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Unifi image family: `$D/supplement/unifi/clients--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/clients--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Devices evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| row-hover | yes/yes | yes/yes | yes/yes | yes/yes |
| sort | yes/yes | yes/yes | yes/unavailable | yes/unavailable |
| panel-overview | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-insights | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-settings | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-bottom | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-escape | yes/yes | yes/yes | yes/yes | yes/yes |
| columns | yes/yes | yes/unavailable | yes/yes | yes/yes |
| search-focus | yes/yes | yes/yes | yes/yes | yes/yes |
| empty-search | yes/yes | yes/unavailable | yes/unavailable | yes/unavailable |
| filters-collapsed | yes/yes | yes/yes | yes/unavailable | yes/unavailable |
| filters-open | missing/missing | missing/missing | missing/yes | missing/yes |

Unifi image family: `$D/reference/unifi/devices--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Unifi image family: `$D/supplement/unifi/devices--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/devices--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/router/cortex/devices--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Ports evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| row-hover | yes/yes | yes/yes | yes/yes | yes/yes |
| sort | yes/yes | yes/yes | unavailable/unavailable | unavailable/unavailable |
| panel-overview | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-settings | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-bottom | yes/yes | yes/yes | yes/yes | yes/yes |
| panel-escape | yes/yes | yes/yes | yes/yes | yes/yes |
| columns | yes/yes | yes/yes | yes/yes | yes/yes |
| search-focus | yes/yes | yes/yes | yes/yes | yes/yes |
| empty-search | unavailable/yes | unavailable/yes | unavailable/unavailable | unavailable/unavailable |
| filters-collapsed | yes/yes | yes/yes | yes/unavailable | yes/unavailable |
| filters-open | missing/missing | missing/missing | missing/yes | missing/yes |

Unifi image family: `$D/reference/unifi/ports--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Unifi image family: `$D/supplement/unifi/ports--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/ports--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Topology evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| node-hover | yes/yes | yes/yes | yes/yes | yes/yes |
| branch-fold | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| zoom | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| infrastructure | yes/unavailable | yes/unavailable | yes/unavailable | yes/unavailable |
| filters-open | missing/missing | missing/missing | missing/yes | missing/yes |

Unifi image family: `$D/reference/unifi/topology--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/topology--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Insights evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| row-hover | unavailable/unavailable | unavailable/unavailable | unavailable/unavailable | unavailable/unavailable |
| sort | yes/unavailable | yes/unavailable | yes/unavailable | yes/unavailable |
| columns | unavailable/unavailable | unavailable/unavailable | unavailable/unavailable | unavailable/unavailable |
| search-focus | yes/yes | yes/yes | yes/yes | yes/yes |
| empty-search | unavailable/yes | unavailable/unavailable | unavailable/unavailable | unavailable/unavailable |
| filters-collapsed | yes/yes | yes/yes | yes/unavailable | yes/unavailable |
| filters-open | missing/missing | missing/missing | missing/yes | missing/yes |

Unifi image family: `$D/reference/unifi/insights--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Unifi image family: `$D/supplement/unifi/insights--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/insights--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/router/cortex/insights--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Logs evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| row-hover | yes/unavailable | yes/unavailable | yes/unavailable | yes/unavailable |
| sort | yes/unavailable | yes/unavailable | yes/unavailable | yes/unavailable |
| columns | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| search-focus | yes/yes | yes/yes | yes/yes | yes/yes |
| empty-search | yes/yes | yes/yes | yes/unavailable | yes/unavailable |
| filters-collapsed | yes/yes | yes/yes | yes/unavailable | yes/unavailable |
| filters-open | missing/missing | missing/missing | missing/yes | missing/yes |

Unifi image family: `$D/reference/unifi/logs--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Unifi image family: `$D/supplement/unifi/logs--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/logs--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Settings Overview evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| collapsed | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| navigation | missing/missing | missing/missing | unavailable/yes | unavailable/yes |

Unifi image family: `$D/reference/unifi/overview--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/overview--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Internet evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| row-hover | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| edit | unavailable/unavailable | unavailable/unavailable | unavailable/unavailable | unavailable/unavailable |
| edit-full | yes/yes | yes/yes | yes/yes | yes/yes |
| new | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| new-advanced | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| new-full | yes/yes | yes/yes | yes/yes | yes/yes |
| input-focus | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| navigation | missing/missing | missing/missing | unavailable/yes | unavailable/yes |

Unifi image family: `$D/reference/unifi/internet--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/internet--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Networks evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| row-hover | yes/yes | yes/yes | yes/yes | yes/yes |
| edit | yes/yes | yes/yes | yes/yes | yes/yes |
| edit-full | yes/yes | yes/yes | yes/yes | yes/yes |
| new | yes/yes | yes/yes | yes/yes | yes/yes |
| new-advanced | yes/yes | yes/yes | yes/yes | yes/yes |
| new-full | yes/yes | yes/yes | yes/yes | yes/yes |
| input-focus | yes/yes | yes/yes | yes/yes | yes/yes |
| navigation | missing/missing | missing/missing | unavailable/yes | unavailable/yes |

Unifi image family: `$D/reference/unifi/networks--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Unifi image family: `$D/supplement/unifi/networks--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/networks--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### WiFi evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| row-hover | yes/yes | yes/yes | yes/yes | yes/yes |
| edit | yes/yes | yes/yes | yes/yes | yes/yes |
| edit-full | yes/yes | yes/yes | yes/yes | yes/yes |
| new | yes/yes | yes/yes | yes/yes | yes/yes |
| new-advanced | yes/yes | yes/yes | yes/yes | yes/yes |
| new-full | yes/yes | yes/yes | yes/yes | yes/yes |
| input-focus | yes/yes | yes/yes | yes/yes | yes/yes |
| radio-editor | missing/yes | missing/yes | missing/yes | missing/yes |
| navigation | missing/missing | missing/missing | unavailable/yes | unavailable/yes |

Unifi image family: `$D/reference/unifi/wifi--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Unifi image family: `$D/supplement/unifi/wifi--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/wifi--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Zones evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| matrix-pair | yes/yes | yes/yes | yes/yes | yes/yes |
| zone-new | yes/yes | yes/yes | yes/yes | yes/yes |
| zone-new-full | yes/yes | yes/yes | yes/yes | yes/yes |
| zone-edit | yes/yes | yes/yes | yes/yes | yes/yes |
| policy-new | yes/yes | yes/yes | yes/yes | yes/yes |
| policy-new-full | yes/yes | yes/yes | yes/yes | yes/yes |
| reorder | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| navigation | missing/missing | missing/missing | unavailable/yes | unavailable/yes |

Unifi image family: `$D/reference/unifi/zones--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Unifi image family: `$D/supplement/unifi/zones--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/zones--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Firewall Policies evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| policy-new | yes/yes | yes/yes | yes/yes | yes/yes |
| policy-new-full | yes/yes | yes/yes | yes/yes | yes/yes |
| reorder | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| navigation | missing/missing | missing/missing | unavailable/yes | unavailable/yes |

Unifi image family: `$D/reference/unifi/policies--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/policies--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Firewall & Security evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| forward-new | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| forward-advanced | unavailable/yes | unavailable/yes | unavailable/yes | unavailable/yes |
| rule-new | missing/yes | missing/yes | missing/yes | missing/yes |
| rule-advanced | missing/yes | missing/yes | missing/yes | missing/yes |
| navigation | missing/missing | missing/missing | unavailable/yes | unavailable/yes |

Unifi image family: `$D/reference/unifi/security--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/security--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Phone evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | N/A/yes | N/A/yes | N/A/yes | N/A/yes |
| account-new | N/A/yes | N/A/yes | N/A/yes | N/A/yes |
| account-full | N/A/yes | N/A/yes | N/A/yes | N/A/yes |
| navigation | N/A/missing | N/A/missing | N/A/yes | N/A/yes |

Cortex image family: `$D/cortex-native/cortex/phone--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### System evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| password | missing/yes | missing/yes | missing/yes | missing/yes |
| maintenance | missing/yes | missing/yes | missing/yes | missing/yes |
| firmware | missing/yes | missing/yes | missing/yes | missing/yes |
| reboot-confirm | missing/yes | missing/yes | missing/yes | missing/yes |
| navigation | missing/missing | missing/missing | unavailable/yes | unavailable/yes |
| backups | yes/missing | yes/missing | yes/missing | yes/missing |

Unifi image family: `$D/reference/unifi/system--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/system--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

#### Login evidence

| State | DL U/C | DD U/C | PL U/C | PD U/C |
|---|---|---|---|---|
| base | yes/yes | yes/yes | yes/yes | yes/yes |
| focus | yes/yes | yes/yes | yes/yes | yes/yes |

Unifi image family: `$D/login/unifi/login--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.
Cortex image family: `$D/cortex-native/cortex/login--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.

### Baseline numerical table inventory

Desktop/light: **(table x,y); header height / first row height; column count**, CSS px. Empty/offline datasets explain missing row values; they do not excuse different columns. Other modes, text roles, component styles and every numeric custom property are fully enumerated in `$D/text-roles.tsv`, `$D/components.tsv` and `$D/tokens.tsv`. Those inventories omit device/user text; paired private JSON remains the source for context.

| Page | UniFi | Cortex |
|---|---|---|
| Dashboard | No table | No table |
| Client Devices | (344,62); 28/33; 13 | (345,64); 28.5/33.45; 12 |
| Devices | (344,66); 28/33; 12 | (67,64); 28.5/33.45; 13 |
| Ports | (512,62); 28/33; 9 | (345,64); 28.5/33.45; 13 |
| Topology | No table | No table |
| Insights | (361,401); 20/-; 6 | No table |
| Logs | (336,62); 28/24; 5 | No table |
| Settings Overview | (300,115); 20/32; 6 | (321,131); 36/36; 6 |
| Internet | (304,83); 16/-; 9 | (321,2060); 36/36; 8 |
| Networks | (304,83); 20/32; 8 | (321,95); 36/36; 7 |
| WiFi | (304,83); 20/32; 6 | (321,95); 36/36; 6 |
| Zones | (304,335); 20/32; 2 | (321,95); 36/41; 7 |
| Firewall Policies | (304,335); 20/32; 2 | (321,187); 36/36; 13 |
| Firewall & Security | (304,335); 20/32; 2 | (321,289); 36/36; 6 |
| Phone | N/A | (321,357); 36/41; 6 |
| System | No table | No table |
| Login | No table | No table |

### Exact omissions and unresolved evidence

The following is the complete non-success ledger, grouped only when all four viewport/mode reasons are identical. A selector/timeout is a harness limitation, not proof that UniFi lacks that feature. An unavailable Cortex control can be corroborated by the cited source; a failed reference capture cannot.

| Page/state | Side | Outcome | Variants | Reason |
|---|---|---|---|---|
| clients/empty-search | cortex | unavailable | phone/light, phone/dark | Search absent |
| clients/filters-collapsed | cortex | unavailable | phone/light, phone/dark | Selector absent: .u-fold-btn |
| clients/filters-open | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| clients/filters-open | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| dashboard/chart-focus | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: [class*=recharts-wrapper], [role=application] |
| dashboard/chart-hover | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: [class*=recharts-wrapper], [class*=ChartContainer], canvas |
| dashboard/latency-editor | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Edit latency targets |
| dashboard/range-1m | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: 1M |
| dashboard/widgets | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Dashboard Widgets |
| devices/columns | cortex | unavailable | desktop/dark | Control absent: Customize Columns |
| devices/empty-search | cortex | unavailable | desktop/dark, phone/light, phone/dark | Search absent |
| devices/filters-collapsed | cortex | unavailable | phone/light, phone/dark | Selector absent: .u-fold-btn |
| devices/filters-open | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| devices/filters-open | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| devices/sort | cortex | unavailable | phone/light, phone/dark | Selector absent: thead th:nth-child(2) |
| insights/columns | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Customize Columns |
| insights/columns | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Customize Columns |
| insights/empty-search | cortex | unavailable | desktop/dark, phone/light, phone/dark | Search absent |
| insights/empty-search | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Search absent |
| insights/filters-collapsed | cortex | unavailable | phone/light, phone/dark | Selector absent: .u-fold-btn |
| insights/filters-open | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| insights/filters-open | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| insights/row-hover | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: .u-tbl tbody tr |
| insights/row-hover | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: tbody tr |
| insights/sort | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: thead th:nth-child(2) |
| internet/edit | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: .u-stbl tbody tr.u-click |
| internet/edit | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: tbody tr |
| internet/input-focus | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: input[type=text] |
| internet/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| internet/navigation | unifi | missing | desktop/light, desktop/dark | State was not produced by this run |
| internet/navigation | unifi | unavailable | phone/light, phone/dark | Control absent: Settings |
| internet/new | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | ElementHandle.click: Timeout 3500ms exceeded. |
| internet/new-advanced | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Advanced |
| internet/row-hover | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: tbody tr |
| logs/columns | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Customize Columns |
| logs/empty-search | cortex | unavailable | phone/light, phone/dark | Search absent |
| logs/filters-collapsed | cortex | unavailable | phone/light, phone/dark | Selector absent: .u-fold-btn |
| logs/filters-open | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| logs/filters-open | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| logs/row-hover | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: .u-tbl tbody tr |
| logs/sort | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: thead th:nth-child(2) |
| networks/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| networks/navigation | unifi | missing | desktop/light, desktop/dark | State was not produced by this run |
| networks/navigation | unifi | unavailable | phone/light, phone/dark | Control absent: Settings |
| overview/collapsed | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: [aria-label="Collapse"] |
| overview/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| overview/navigation | unifi | missing | desktop/light, desktop/dark | State was not produced by this run |
| overview/navigation | unifi | unavailable | phone/light, phone/dark | Control absent: Settings |
| phone/account-full | unifi | no-equivalent | desktop/light, desktop/dark, phone/light, phone/dark | Network application has no Phone page or SIP/FXS account editor |
| phone/account-new | unifi | no-equivalent | desktop/light, desktop/dark, phone/light, phone/dark | Network application has no Phone page or SIP/FXS account editor |
| phone/base | unifi | no-equivalent | desktop/light, desktop/dark, phone/light, phone/dark | No corresponding Network application page |
| phone/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| phone/navigation | unifi | no-equivalent | desktop/light, desktop/dark, phone/light, phone/dark | Network application has no Phone page or SIP/FXS account editor |
| policies/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| policies/navigation | unifi | missing | desktop/light, desktop/dark | State was not produced by this run |
| policies/navigation | unifi | unavailable | phone/light, phone/dark | Control absent: Settings |
| policies/reorder | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | ElementHandle.click: Timeout 3500ms exceeded. |
| ports/empty-search | cortex | unavailable | phone/light, phone/dark | Search absent |
| ports/empty-search | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Search absent |
| ports/filters-collapsed | cortex | unavailable | phone/light, phone/dark | Selector absent: .u-fold-btn |
| ports/filters-open | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| ports/filters-open | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| ports/sort | cortex | unavailable | phone/light, phone/dark | Selector absent: thead th:nth-child(2) |
| ports/sort | unifi | unavailable | phone/light, phone/dark | Selector absent: thead th:nth-child(2) |
| security/forward-advanced | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Advanced |
| security/forward-new | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Create New Policy |
| security/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| security/navigation | unifi | missing | desktop/light, desktop/dark | State was not produced by this run |
| security/navigation | unifi | unavailable | phone/light, phone/dark | Control absent: Settings |
| security/rule-advanced | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| security/rule-new | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| system/backups | cortex | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| system/firmware | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| system/maintenance | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| system/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| system/navigation | unifi | missing | desktop/light, desktop/dark | State was not produced by this run |
| system/navigation | unifi | unavailable | phone/light, phone/dark | Control absent: Settings |
| system/password | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| system/reboot-confirm | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| topology/branch-fold | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: [class*=collapse],svg circle |
| topology/filters-open | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| topology/filters-open | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| topology/infrastructure | cortex | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Control absent: Infrastructure |
| topology/zoom | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | Selector absent: [aria-label="Zoom In"],[aria-label="Zoom in"] |
| wifi/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| wifi/navigation | unifi | missing | desktop/light, desktop/dark | State was not produced by this run |
| wifi/navigation | unifi | unavailable | phone/light, phone/dark | Control absent: Settings |
| wifi/radio-editor | unifi | missing | desktop/light, desktop/dark, phone/light, phone/dark | State was not produced by this run |
| zones/navigation | cortex | missing | desktop/light, desktop/dark | State was not produced by this run |
| zones/navigation | unifi | missing | desktop/light, desktop/dark | State was not produced by this run |
| zones/navigation | unifi | unavailable | phone/light, phone/dark | Control absent: Settings |
| zones/reorder | unifi | unavailable | desktop/light, desktop/dark, phone/light, phone/dark | ElementHandle.click: Timeout 3500ms exceeded. |

Additional operations deliberately not executed: final Save/Apply/Remove/Block/Disconnect/Reset Stats/Inform/reboot/firmware/slot actions; password or saved WiFi-key reveal; GPON serial reveal; enabling radios or creating traffic to populate missing data; every arbitrary combination of form values/filters; actual WAN/GPON/PoE/6 GHz/telephony transitions; network interruption/flash/reboot; full keyboard traversal/focus trapping/back-forward/reload combinations; frame-by-frame animation traces; every validation/error/toast/loading state. The router-read-only constraint and absent hardware/data prevent live execution of some of these; others remain unimplemented capture coverage and must be checked before claiming exhaustive 1:1 verification. Opening a captured editor does not establish those states.

The 11.1 Orca supplement is under `$D/unifi/` and `$D/live-deep/unifi/`; it is excluded from the primary 10.6 score. Original Orca exports have the repeated-tile limitation described above. Older `$D/chromium/`/Orca attempts are retained for diagnosis, with better successful native captures preferred in the primary manifest.
<!-- GENERATED-EVIDENCE-END -->
