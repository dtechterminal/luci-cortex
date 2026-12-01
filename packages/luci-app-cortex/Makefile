#
# Cortex views: a dashboard landing page, a client list and a topology map,
# built only on LuCI's existing ubus/rpc calls (luci-rpc, luci, network,
# iwinfo, system). Styled to match luci-theme-cortex, usable with any theme.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-cortex
LUCI_NAME:=luci-app-cortex
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

LUCI_TITLE:=Cortex dashboard, clients and topology
LUCI_DESCRIPTION:=Dashboard landing page (system health, internet/LAN, \
	ports, Wi-Fi, clients, live throughput), a client list with details \
	and a topology map.
LUCI_DEPENDS:=+luci-base +luci-theme-cortex
LUCI_PKGARCH:=all
LUCI_MINIFY_CSS:=0

PKG_LICENSE:=Apache-2.0

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
