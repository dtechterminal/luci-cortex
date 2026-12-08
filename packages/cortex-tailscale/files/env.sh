# cortex-tailscale: where its programs, state and files live, and the
# names and defaults the scripts share. Sourced by the init script, the
# installer, the keep helper and the first-boot scripts; the Makefile reads
# the install paths and the kept directory from here. The rpcd plugin
# (rpcd-cortex-tailscale.uc), luci-app-cortex's menu.d and cortex/tailscale.js
# hold copies of some values: tests/run.sh checks they agree.
# Installed as /usr/share/cortex-tailscale/env.sh.

# the official build: /usr/sbin, where "tailscale update" expects it
TS_BIN=/usr/sbin/tailscale
TS_DAEMON=/usr/sbin/tailscaled
# this package's helpers
TS_INSTALLER=/usr/libexec/cortex-tailscale
TS_KEEPER=/usr/libexec/cortex-tailscale-keep
# tailscaled's state: kept over sysupgrade and package upgrades
TS_STATE_DIR=/etc/tailscale
TS_STATE=$TS_STATE_DIR/tailscaled.state
TS_SOCKET_DIR=/var/run/tailscale
# installer progress for the web page (key=value lines: state, message,
# time), its log and lock, and the release feed
TS_JOB=/var/run/cortex-tailscale.job
TS_LOG=/var/run/cortex-tailscale.log
TS_LOCK=/var/run/cortex-tailscale.lock
TS_FEED=https://pkgs.tailscale.com/stable
# the network (UCI) and its tun device
TS_IFACE=tailscale
TS_DEV=tailscale0
# tailscaled's defaults when /etc/config/cortex-tailscale does not set them
TS_PORT=41641
TS_FW_MODE=nftables
