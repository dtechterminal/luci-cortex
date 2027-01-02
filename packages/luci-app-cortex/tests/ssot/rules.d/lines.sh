#!/bin/sh
# The mark that the clock is right: the hotplug script makes the file that
# cortex.lineusage looks for. $1: the top of the luci-cortex checkout.
app=${1:?usage: lines.sh TOP}/packages/luci-app-cortex/root
f=$(sed -n "s/^export const CLOCK = '\([^']*\)'.*/\1/p" "$app/usr/share/ucode/cortex/lineusage.uc")
[ -n "$f" ] && grep -qF ": > $f" "$app/etc/hotplug.d/ntp/60-cortex-clock" || { echo "hotplug.d/ntp/60-cortex-clock does not make CLOCK of cortex.lineusage ($f)"; exit 1; }
