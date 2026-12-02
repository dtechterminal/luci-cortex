# Client identification in UniFi Network 10.6.109

The local distribution identifies itself as 10.6.109 in `product.properties` in `lib/ace.jar`. That jar launches the controller. The fingerprint implementation is in `lib/internal/internal-dependencies.jar`. The sources below also include the installed React and legacy Angular bundles under `webapps/ROOT/app-unifi`, and the controller's `data/` directory. The simulator has no current-generation gateway to exercise the packet classifier. The distinction matters because Ubiquiti documents Device Identification as a gateway feature that requires Traffic Identification. [UniFi Gateway Traffic and Device Identification](https://help.ui.com/hc/en-us/articles/12570783535383-UniFi-Gateway-Traffic-and-Device-Identification)

## From gateway observations to a client record

`com.ubnt.service.devmgr.xbPjw` and `com.ubnt.service.devmgr.j.QdjEeOBh` merge wired and wireless client records from device informs with fingerprint results using the observed MAC. `com.ubnt.service.L.oViVvFSgD` reads `fingerprints.hosts` plus a per-engine `fingerprints.version` map and also handles the older array format. The controller selects and normalizes a result already reported by the network device. It also keeps the station's `hostname` and other connection fields.

| Signal | What the local distribution establishes |
| --- | --- |
| DHCP 55 and 60 | The Trend Micro DPI rule map contains DHCP recognizers. The controller sees classified results and engine versions in the inform. The standalone distribution does not expose the parameter request list or vendor class inputs used to choose a TDTS, Custom, or ML ID. Fingerbank publicly documents ordered option 55 and option 60 as supported inputs to its own engine. |
| DHCP 12 and 81, hostname | The sanitized hostname from a device inform is stored on the client. The controller uses it as a display name when the client has no configured name. The inform does not distinguish which DHCP option supplied a name, or establish whether either is a feature in the gateway classifier. |
| DHCP 61 | No client-ID feature was exposed in the inspected fingerprint records or catalog formats. Option 61 can be an opaque DHCP client identifier. |
| OUI | The internal jar packages `oui_table.json`. The React client vendor selector in `swai.1584cd4345f1f469101c.js` prefers the fingerprint vendor and falls back to `oui`. |
| mDNS | The controller tracks mDNS in discovery, forwarding and multicast configuration. `com.ubnt.service.ar.a.aoUDgXMlCqEvTSIrOtq` labels mDNS multicast traffic. The inspected inform format does not establish that service types or TXT records feed a fingerprint engine. |
| SSDP/UPnP and NetBIOS | `dpi/tdts/ruleMap.json` includes SSDP/UPnP and NetBIOS recognizers. The rules show protocol recognition. The controller's inform fields do not identify which recognizer contributed to a client device result. |
| HTTP user-agent | `com.ubnt.service.trafficflow.UACORgUajsuaN` reads `http_user_agent` from a traffic-flow record. Fingerbank also accepts user-agents, DHCPv6 fingerprints, LLDP/CDP, and other endpoint evidence. The controller does not show which of these the UniFi gateway passes to Fingerbank or which contribute to the other engines. |
| LLDP/CDP and other discovery | The controller processes LLDP and switch neighbor/port information for topology. Its station fingerprint merge is separate. UniFi's own device discovery and product metadata can supply product and icon fields for recognized UniFi devices. |

The distinction between a protocol that DPI recognizes and an input to a particular fingerprint decision applies to all of the above. Fingerbank's input schema describes its public service. [Fingerbank interrogation API](https://api.fingerbank.org/api_doc/2/combinations/interrogate.html)

## Engines and storage

`com.ubnt.service.L.sITFkDkyKy` declares the following source IDs and priorities. `com.ubnt.service.L.QdjEeOBh` allows a controller override of the ordering through `fingerprint.priority`. `oViVvFSgD` selects the highest-priority incoming engine and compares it with the stored result.

| `fingerprint_source` | Engine | Where the work happens |
| --- | --- | --- |
| 4 | UI, priority 100 | The inform contains UniFi product metadata. `com.ubnt.service.L.xTNsE` handles its product line, model, icon filename and resolutions on the controller. |
| 5 | ML, priority 40 | The controller consumes a reported `ml` result with a confidence and version. It uses the source-0 catalog to resolve IDs. The inspected artifacts do not locate model inference or establish which raw features it uses. |
| 0 | Custom, priority 30 | The controller consumes a reported `custom` result and resolves it with the source-0 catalog. Its classifier is outside the standalone controller artifacts. A user-selected icon also uses the source-0 namespace. |
| 1 | TDTS / Trend Micro, priority 20 | Gateway DPI reports a result. The controller normalizes it and has Trend Micro application rule mappings. It resolves device IDs with the source-1 catalog. |
| 2 | Fingerbank, priority 10 | The controller accepts the Fingerbank result structure with nested `device`, `manufacturer`, and `score`, and resolves IDs with the source-2 catalog. Fingerbank offers a keyed cloud API. The inspected controller consumes this engine's results through informs, which do not establish whether a given gateway firmware uses a local database or queries the cloud. |
| -1 | Unknown | No selected engine. |

`oViVvFSgD` maps TDTS-style keys such as `deviceNameID`, `deviceCategoryID`, `deviceFamilyID`, `vendorID` and `osNameID` to `dev_id`, `dev_cat`, `dev_family`, `dev_vendor` and `os_name`. It carries `os_class`, `confidence` or `score`, priority and firmware details when provided. It annotates each engine's result with `fingerprint_engine_version` from the inform, defaulting to `0.0.0`. Source and device ID together identify the namespace. A raw ID by itself is ambiguous.

The controller keeps station fields and durable user/client records by site and MAC. See `com.ubnt.data.jfhrAUVHPMhBVsMer`, `com.ubnt.data.nPQfIhyfOiesBali` and `com.ubnt.db.c.f.FdFfYRmNeYhVjwrVQlV`. `com.ubnt.dao.config.repository.UserJdbcRepository` queries the `user_client` row and its `dynamic_part` for the selected fingerprint fields. `com.ubnt.service.L.mMObEXELV` stores `dev_id_override` alongside `fingerprint_override` in both user and station state, and clears them when the override is deleted. The newer React view receives `computed_engine`, `computed_dev_id`, `has_override` and the underlying fingerprint fields.

## Private MACs

`swai.1584cd4345f1f469101c.js` checks the MAC's locally administered bit. `46497.528835ad2000b3edc8ae.js` uses it to warn that settings may lose their association when the address changes. The vendor selector can still display a reported fingerprint vendor on that same client. The controller joins reports by MAC with no private-address exclusion in the inspected merge paths. This permits identification of a randomized MAC when the gateway reports a classification for it. The reference establishes hostname display and independence from OUI. It does not establish the gateway's exact DHCP or hostname feature set in this case. Cortex shows **Private** when it has no manufacturer evidence and keeps the local-address flag separately from the identified manufacturer.

## Public downloads and lookups

`com.ubnt.service.L.sITFkDkyKy` constructs `https://static.ubnt.com/fingerprint/{0,1,2}/devicelist.json`. `mMObEXELV` uses an HTTP GET with no query string or request body and caches the response for a day. The `static.ui.com` host exposes the same public catalogs. They describe products, categories, vendors, and OS IDs. Source 0 has `fb_id` and `tm_id` cross-references to device IDs. Source 2 is a device hierarchy. The React bundle also defines `/fingerprint/ui/public.json` on the same CDN for UniFi product metadata. Inspection of the catalog keys, the jar resources, and the simulator's `data/` layout found no DHCP signatures or PRL hashes in these downloads and no account-free UniFi DHCP lookup method. [Source 0](https://static.ui.com/fingerprint/0/devicelist.json) · [Source 1](https://static.ui.com/fingerprint/1/devicelist.json) · [Source 2](https://static.ui.com/fingerprint/2/devicelist.json) · [UniFi products](https://static.ui.com/fingerprint/ui/public.json)

The controller's `GET /v2/api/fingerprint_devices/{imageFolder}` returns those catalog definitions to authenticated browser roles. See `com.ubnt.net.l.vFiJoQiuQjMZUx` and the source table in `swai.1584cd4345f1f469101c.js`. Fingerbank separately documents `GET https://api.fingerbank.org/api/v2/combinations/interrogate?key=YOUR_KEY`, with a JSON body such as `{"dhcp_fingerprint":"1,3,6,15"}`. The order matches the DHCP packet and the API requires a key. Its public documentation provides no evidence that UniFi's controller calls it. [Fingerbank usage and request examples](https://www.fingerbank.org/usage/)

## Change Icon

The device image opens the picker in the React client drawer. See `36042.c5c0156b056a2c949f53.js` and `59460.0da13862d9003b6e7bc0.js` for the triggers and `26586.6171a73d00ea6095b759.js` for the modal. The browser loads catalog 0 and filters it locally by name and device attributes. Vendor and category are lookups from the catalog. The modal presents image tiles, a selected result, a missing-image report path, and **Restore Default**.

The legacy Angular `g6e918967f/js/app.js` has a `ClientModel` rooted at `rest/user` that reads the saved override fields. The shipped Change Icon form uses the station fingerprint override endpoint to write them. The React action in `swai.1584cd4345f1f469101c.js` sends `PUT /v2/api/site/{siteName}/station/{mac}/fingerprint_override` with `dev_id_override`, optional `search_query` and `mac`. It sends `DELETE` to the same path for restoration. `com.ubnt.net.l.CqACYAR` implements these routes and a bulk variant. The React selectors resolve the override from source 0 while `has_override` is true, then use the automatic engine and ID after restoration. Product images use `https://static.ui.com/fingerprint/0/<id>_<width>x<height>.png` and vendor logos use `/fingerprint/0/vendors/<id>_<width>x<height>.png`.

## Cortex implementation and live counts

Cortex combines local DHCP 55/60, DHCP names and FQDNs, mDNS names/services/TXT, NetBIOS, reverse DNS, and OUI evidence. DHCP 77 can corroborate the platform. Opaque DHCP 61 values remain lease identifiers. Only the public catalog moves from the CDN to the router. The browser requests a bounded set of catalog results from the router and loads artwork directly from the CDN. Exact model matches require agreement on the model and variant. When the catalog lacks a family-wide image, a class or family label can use a representative picture, such as a MacBook or Wear OS watch. The label omits unsupported model and generation claims.

The daemon builds the picker index in a child process. rpcd loads that index once per catalog refresh on first use. On the G-2425G the first catalog search took about 1.1 seconds, a repeat took 20 milliseconds, and the collector's RSS was about 2.8 MB. Client-list polling uses the daemon's cached matches and per-MAC `client_icon` entries in UCI `cortex`. A saved picture or glyph takes precedence over the automatic result. The drawer sends a reset with `mac` alone because the rpcd ucode argument policy uses a typed integer for `dev_id`. The picker uses Cortex glyphs when artwork is disabled or the CDN cannot be reached by the browser.

The following counts use the same 32 records captured on the router immediately before deployment. An exact model, family or generic catalog image counts as a device picture. A vendor logo is counted separately.

| Result | Before | After |
| --- | ---: | ---: |
| Device picture | 14 | 16 |
| Exact model | 3 | 2 |
| Product family | 2 | 3 |
| Generic device | 9 | 11 |
| Vendor logo | 8 | 7 |
| Cortex glyph | 10 | 9 |
| Private-MAC clients with a device picture, out of 10 | 6 | 8 |
| Private-MAC clients with an identified vendor in the collector, out of 10 | 0 | 4 |
