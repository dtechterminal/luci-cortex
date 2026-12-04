# Reproduce the comparison

These original Python/JS tools contain no vendor images, stylesheets, fonts, credentials or router identities. They never install UI code. All screenshots, measurements, browser snapshots and output reports must go in an external scratch directory.

The requested benchmark is the provided local UniFi Network **10.6.109** simulator. The user's signed-in **11.1.61** console in Orca is useful supplementary evidence; do not merge its different columns, settings routes or typography into a 10.6 baseline without explicitly changing the target version.

Dependencies: Python 3, Pillow; Playwright and its Chromium for accurate DPR exports; the Orca CLI for the existing live tabs. The session scratchpad already has a working Python environment at `$SCRATCH/pw/bin/python`. Set `SCRATCH` to the directory containing `ow`, `uiscripts`, `unifi-dl`, `jre-dl` and `mongo-dl`.

```sh
export SCRATCH=${SCRATCH:-/tmp/unifi-diff-scratch}
"$SCRATCH/uiscripts/unifi-run.sh"
```

Run that server in a separate shell. It must already have the simulator test session at `$SCRATCH/uiscripts/state.json`; the tools do not know or reset any password. The router session is created temporarily over SSH, granted read access plus presentation ACLs, and destroyed in a `finally` block. Browser requests go through a loopback relay which permits only explicit read RPC methods and fixed read command lines, including LuCI's `cgi-exec` endpoint. Save, Apply, password, reboot, flash, phone provisioning and all unknown POST requests are blocked. Never click the final action in a confirmation dialog.

The coordinator requires the entire Cortex HTTP batch, including session creation and destruction, to hold `.box.lock`. The script waits up to 5400 seconds for the hardware/benchmark lock and releases it between viewport/mode batches. Run a separate `--sizes ... --modes ...` batch if its expected duration could exceed 40 minutes. If SSH is temporarily unavailable after a driver test, it retries once after two minutes.

```sh
"$SCRATCH/pw/bin/python" tools/ui/unifi-diff/capture_chromium.py --deep --out "$SCRATCH/codex-diff/recheck"
python3 tools/ui/unifi-diff/composite.py "$SCRATCH/codex-diff/recheck"
python3 tools/ui/unifi-diff/verify.py "$SCRATCH/codex-diff/recheck"
```

The verifier exits **1** when fidelity or coverage fails. That is an expected comparison result, not a tool failure. A failed/unavailable state is retained in `manifest.json`; its exported screenshot is context only and must not be represented as a successful matching-state capture. `--skip-existing` avoids exporting successful states again while replaying the actions needed to reach subsequent states.

For a focused Cortex recheck, use `--sides cortex --pages clients,devices,ports --sizes phone --states sort,search-focus,empty-search,panel-settings,panel-escape --deep`. Chromium acts on the requested row or control directly. The Cortex recipes check their resulting state, including focus, sort direction, selected panel tab, and an empty result with the query still present. The mobile capture closes the filter overlay using the scrim after entering a query so the empty result is unobstructed. System captures open and cancel the reboot confirmation, and inspect the Backup / Restore screen without starting an operation.

Phone and System › Firmware use the shared Cortex settings profile in `checklist.json`. Capture those states in both viewports and modes with the current measurement script. The profile checks the Cortex frame, palette, type, components, and native raster evidence without requiring a UniFi capture for the extension. System's other states still use the regular comparison.

For the Orca comparison, open the Nokia and signed-in UniFi Network tabs first. Their IDs and the console URL are discovered at runtime, never checked into the repository:

```sh
python3 tools/ui/unifi-diff/capture.py --sides unifi --deep --out "$SCRATCH/codex-diff/live-orca"
python3 tools/ui/unifi-diff/capture.py --sides cortex --deep --out "$SCRATCH/codex-diff/router-orca"
```

The live reference adapter uses `/settings/management/general` for System and the Zones page's firewall table for Firewall Policies. Some Orca desktop builds return empty structured control names; the adapter recovers them from the accessibility snapshot. Their screenshot export can also repeat native-size tiles when an emulated viewport exceeds the embedded pane; such exports cannot establish full raster fidelity. Orca's desktop screenshots are CSS pixels even when DOM emulation reports DPR 2. Use the Chromium supplement for the required 824×1830 phone raster, while retaining Orca's live DOM evidence separately. No cloud sign-in cookies are transferred.

The local simulator has no current WAN traffic and may report its old simulated devices offline. Those are real rendered empty/offline states. Zone-based firewall pages require browser-only GET fixtures because the simulated gateway lacks the feature: six built-in zone records and the feature flag, as in the earlier reference harness. The real component implementation renders those records; no vendor markup or CSS is synthesized. This fixture is explicitly disclosed in the report. Theme GET response overrides only choose Light/Dark in the disposable reference browser and never save a setting to the controller.

`measure.js` records fractional CSS rectangles, every visible text style role, computed colours, borders, radii, elevation, motion, icons, controls, table columns/rows, panel shells, focus and CSS tokens. It also records body text for private scratch analysis. None of those runtime JSON files belong in git. Review `checklist.json` and the report's omissions before treating a run as exhaustive; no automated screenshot check proves all keyboard or asynchronous states.

The legacy login route automatically redirects into the app when `demo.mode=true`. For genuine login captures, stop only your own local simulator, temporarily set its scratch `data/system.properties` to `demo.mode=false`, restart it, run `capture_chromium.py --sides unifi --pages login --deep`, stop it and restore the exact original properties. The `recapture.py` wrapper performs this lifecycle with restoration in `finally`, and refuses to stop an already-running controller.

For the full repeatable run with server lifecycle and both login variants:

```sh
"$SCRATCH/pw/bin/python" tools/ui/unifi-diff/recapture.py --out "$SCRATCH/codex-diff/recheck"
```

To merge all historical batches, build the state-by-state composites, export every text-role/token/component measurement, and refresh this report:

```sh
"$SCRATCH/pw/bin/python" tools/ui/unifi-diff/report.py "$SCRATCH/codex-diff"
```

A missing chart tooltip is not proved by a hovered empty chart. `--chart-fixture --pages dashboard --states chart-hover --sides unifi --deep` supplies deterministic browser-only telemetry and labels that fact in the manifest; it exposes the real chart implementation without saving any data. Keep the ordinary empty-chart captures as well.

Stop the local UniFi process you started when the capture finishes. Do not stop someone else's controller. Do not commit or push the outputs.

For the setup comparison, start the separate demo-off controller in a fresh scratch tree with its own ports and empty initial data directory. Pass its HTTPS origin explicitly. Chromium opens the first-run wizard in a separate anonymous, GET-only browser context. Its dark-preference capture preserves the theme that first-run actually renders.

```sh
"$SCRATCH/pw/bin/python" tools/ui/unifi-diff/capture_chromium.py --deep --pages setup --fresh-unifi-url https://localhost:18443 --out "$SCRATCH/codex-diff/setup"
```

The Cortex walk inspects local draft controls, discards each step with Keep, and stops at Review. On a router that requires an administrator password, later steps are unavailable. The phone layout hides the desktop step rail. SSH choice cards and the automatic firmware installation switch are build-dependent. The three self-hosted first-run screens supply visual references for the longer Cortex flow. A missing paired state has no automatic fidelity score.

Use `--deep --pages chanai,channel-plan,hardware,hardware-phone` for the other routes. AirView Radios supplies the band-filter reference and Settings → WiFi supplies the channel grid. The Hardware menu resolves to its first child, Phone. Both entry routes use the settings extension profile for their SIP editor checks.

For the Channel AI empty-history and unavailable-service renders, add `--channel-fixture`. These records are labelled in the manifest. The browser supplies the corresponding Channel AI read replies locally and forwards the other permitted reads through the read-only relay.
