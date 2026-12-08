#!/bin/sh
# Host tests of the VPN modules: cortex/wg.js (servers, ports, subnets,
# the IPv6 plan, compared with what /usr/sbin/cortex-ip6share builds),
# awg.js's name rule and tailscale.js's fallbacks (needs node and sh;
# skipped without node).
here=$(cd "$(dirname "$0")" && pwd)
if ! command -v "${NODE:-node}" >/dev/null 2>&1; then echo "skip VPN modules (no node)"; exit 0; fi
exec "${NODE:-node}" "$here/run.js" "$@"
