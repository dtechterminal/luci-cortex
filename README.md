# luci-cortex

Cortex, the web UI and its helper services for the
[OpenWrt port to the Nokia G-2425G](https://github.com/dtechterminal/g2425g-openwrt).
This repository is an OpenWrt package feed. The firmware build pins it by
commit in `configs/feeds.conf`.

Screenshots are in the [firmware README](https://github.com/dtechterminal/g2425g-openwrt#readme).

## Packages

| Package | What it is |
|---|---|
| `luci-app-cortex` | the Cortex views: dashboard, clients, Wi-Fi, ports and VLANs, zones, settings, setup wizard, phone |
| `luci-theme-cortex` | the Cortex LuCI theme |
| `cortex-speedtest` | speed test (ucode client + `kmod-cortex-speedtest`) |
| `cortex-latency` | latency monitor |
| `cortex-clientid` | client identification: names, vendors, device types |
| `cortex-chanai` | Channel AI: automatic Wi-Fi channel optimisation |
| `cortex-update` | updates: Cortex itself from this repository's releases, without a restart, and the firmware from its own |
| `cortex-report` | "Report an issue": a redacted report for GitHub |

Some of the UI is written for the G-2425G. It reads the box's fibre (GPON),
phone (FXS), slot and hardware-offload status through rpcd objects that the
`g2425g-*` packages in the firmware repository provide (`cortex.gpon`,
`cortex.voice` and others). Changes to both sides need a commit here and one
there.

`cortex-update` and the firmware build share a contract: the release asset
names in `packages/cortex-update/files/lib/cortex/update.uc` (`ASSET`,
`SUMS`). The firmware's `ci/build.sh lint` checks them against the image it
builds.

## Releases

Everything here except the kernel module is also released on its own, as an
update that routers install without a restart. A change on `main` makes a
pre-release (`.github/workflows/cortex.yml`; the steps are in DTTOS-wrt-main,
`notes/release-pipeline.md`). Routers are offered it after it is signed and
promoted.

`packages/cortex-update/needs.tsv` lists what the packages use of the firmware:
ucode modules, rpcd objects and packages. `tools/needs.py` fails on one that is
not listed, and works out which firmware an update needs.

## Using the feed

```
src-git cortex https://github.com/dtechterminal/luci-cortex.git^<commit>
```

Then run `./scripts/feeds update cortex && ./scripts/feeds install -a -p cortex`.
The LuCI packages include `$(TOPDIR)/feeds/luci/luci.mk`, so the `luci` feed
must be installed as well.

To change the UI in the firmware, merge the change here, then bump the
`cortex` line in the firmware's `configs/feeds.conf` to the new commit. The
firmware's release notes list this feed's commits between the old pin and
the new one.

## Tests

Host tests, no router needed. CI runs them on every push and pull request
(`.github/workflows/test.yml`).

```
packages/<pkg>/tests/run.sh               # ucode tests (cortex-*)
packages/luci-app-cortex/tests/*/run.sh   # brand, setup (ucode); vlan, wan (node)
```

The ucode tests need a host `ucode` with the fs, math, socket, struct, zlib
and debug modules, which is what an OpenWrt build leaves in
`staging_dir/hostpkg`. They find it in `../openwrt` relative to this
checkout, or set `UCODE` (the binary), `UCODE_HOST` (the `hostpkg`
directory, for `cortex-report`) and `FWTOOL` (for `cortex-update`).

## Tools

- `tools/ui/screenshots.py`: the firmware README screenshots, with demo data
  and a privacy check (see the docstring).
- `tools/ui/unifi-diff/`: side-by-side captures against the UniFi UI
  (`notes/ui/unifi-diff.md`).
- `tools/gen-tzcountry.py`, `tools/asn/gen-asn-names.py`: regenerate
  `cortex/tzcountry.js` and the ISP names used by `cortex-isp`.

## History and licence

This was split out of `dtechterminal/g2425g-openwrt` on 2026-12-07, and it
keeps the full history of these paths. Each package's `PKG_LICENSE` applies
to it (the LuCI app and theme are Apache-2.0, the services GPL-2.0-only).
Anything else is under the GPL-2.0 in `LICENSE`.
