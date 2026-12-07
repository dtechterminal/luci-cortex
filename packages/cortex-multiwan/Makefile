#
# cortex-multiwan: several WANs at once for the Cortex UI, UniFi style:
# Failover or Load Balance (by weight), with ping health checks through
# each WAN. A small ucode daemon; IPv4 steering with policy routing and an
# nftables table of its own (no iptables, no mwan3). Also names the first
# USB internet device "usbwan" and adds the "usb" WAN for it.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-multiwan
PKG_VERSION:=1.0
PKG_RELEASE:=2
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-multiwan
  SECTION:=net
  CATEGORY:=Network
  TITLE:=WAN failover and load balancing for Cortex
  DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +ucode-mod-uloop \
	+ip-tiny +nftables +rpcd +rpcd-mod-ucode
  PKGARCH:=all
endef

define Package/cortex-multiwan/description
 Uses several internet connections at once: Failover (one at a time, by
 priority) or Load Balance (new connections spread by weight), with ping
 health checks through each WAN, policy routing and nftables marks. Served
 by the rpcd object cortex.multiwan. Gives USB internet devices (phone
 tethering, dongles) the fixed name usbwan and adds the "usb" WAN.
endef

define Package/cortex-multiwan/conffiles
/etc/config/cortex-multiwan
endef

define Build/Compile
endef

define Package/cortex-multiwan/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/config $(1)/etc/uci-defaults \
		$(1)/etc/hotplug.d/net $(1)/lib/upgrade/keep.d \
		$(1)/usr/share/ucode/cortex $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) ./files/cortex-multiwan.uc $(1)/usr/sbin/cortex-multiwan
	$(INSTALL_BIN) ./files/cortex-multiwan.init $(1)/etc/init.d/cortex-multiwan
	$(INSTALL_CONF) ./files/cortex-multiwan.config $(1)/etc/config/cortex-multiwan
	$(INSTALL_DATA) ./files/cortex-multiwan.defaults $(1)/etc/uci-defaults/90-cortex-multiwan
	$(INSTALL_DATA) ./files/cortex-multiwan.hotplug $(1)/etc/hotplug.d/net/30-cortex-usbwan
	$(INSTALL_DATA) ./files/lib/cortex/multiwan.uc $(1)/usr/share/ucode/cortex/multiwan.uc
	$(INSTALL_DATA) ./files/rpcd-cortex-multiwan.uc $(1)/usr/share/rpcd/ucode/cortex-multiwan.uc
	$(INSTALL_DATA) ./files/acl-cortex-multiwan.json $(1)/usr/share/rpcd/acl.d/cortex-multiwan.json
	$(INSTALL_DATA) ./files/cortex-multiwan.keep $(1)/lib/upgrade/keep.d/cortex-multiwan
endef

define Package/cortex-multiwan/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/cortex-multiwan enable; /etc/init.d/cortex-multiwan restart; /etc/init.d/rpcd reload; }
exit 0
endef

define Package/cortex-multiwan/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/cortex-multiwan stop; /etc/init.d/cortex-multiwan disable; }
exit 0
endef

$(eval $(call BuildPackage,cortex-multiwan))
