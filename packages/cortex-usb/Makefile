#
# cortex-usb: what the USB port is used for, for the Cortex web UI (Settings > USB):
# internet from a phone or modem, or storage. One device has one use; several uses side
# by side need a hub. Its service, the rpcd object and the module of both. It also gives
# the USB internet device its fixed name for the WAN "usb" (cortex-multiwan).
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-usb
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-usb
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=One use at a time for the USB port, for Cortex
  DEPENDS:=+cortex-common +cortex-nas +cortex-crypt +ip-tiny +rpcd +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci
  PKGARCH:=all
endef

define Package/cortex-usb/description
 Says what is in the USB port and what it is used for, and keeps each device to one
 use: internet or storage. A person can choose where a device offers both.
endef

define Package/cortex-usb/conffiles
/etc/config/cortex-usb
endef

define Build/Compile
endef

define Package/cortex-usb/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/config $(1)/etc/hotplug.d/usb $(1)/etc/hotplug.d/net \
		$(1)/usr/share/ucode/cortex $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) ./files/cortex-usb $(1)/usr/sbin/cortex-usb
	$(INSTALL_BIN) ./files/cortex-usb.init $(1)/etc/init.d/cortex-usb
	$(INSTALL_CONF) ./files/cortex-usb.config $(1)/etc/config/cortex-usb
	$(INSTALL_DATA) ./files/cortex-usb.hotplug $(1)/etc/hotplug.d/usb/30-cortex-usb
	$(INSTALL_DATA) ./files/cortex-usb.hotplug $(1)/etc/hotplug.d/net/30-cortex-usb
	$(INSTALL_DATA) ./files/lib/cortex/usb.uc $(1)/usr/share/ucode/cortex/usb.uc
	$(INSTALL_DATA) ./files/rpcd-cortex-usb.uc $(1)/usr/share/rpcd/ucode/cortex-usb.uc
	$(INSTALL_DATA) ./files/acl-cortex-usb.json $(1)/usr/share/rpcd/acl.d/cortex-usb.json
endef

define Package/cortex-usb/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/cortex-usb enable; /etc/init.d/rpcd reload; /usr/sbin/cortex-usb apply; }
exit 0
endef

$(eval $(call BuildPackage,cortex-usb))
