#!/bin/sh
# The name of the USB internet device (cortex/usb.uc WAN) is the one that the WAN "usb"
# of cortex-multiwan uses, and that the pages have a name for. $1: the top of the checkout
top=${1:?usage: usb.sh TOP}; p=$top/packages
wan=$(sed -n "s/^export const WAN = '\([a-z0-9]*\)';$/\1/p" "$p/cortex-usb/files/lib/cortex/usb.uc")
[ -n "$wan" ] || { echo "cortex/usb.uc: WAN not found"; exit 1; }
grep -qF "set network.usb.device='$wan'" "$p/cortex-multiwan/files/cortex-multiwan.defaults" || { echo "cortex-multiwan.defaults: network.usb is not on $wan"; exit 1; }
grep -qF "|$wan)" "$p/luci-app-cortex/htdocs/luci-static/resources/cortex/data.js" || { echo "cortex/data.js has no name for $wan"; exit 1; }
# the connection that the page hides while the port has another use
grep -qF "wan: 'usb'" "$p/cortex-usb/files/lib/cortex/usb.uc" || { echo "cortex/usb.uc status: wan is not the network usb"; exit 1; }
