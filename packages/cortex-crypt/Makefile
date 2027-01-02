#
# cortex-crypt: encrypted USB drives (LUKS2) for the Cortex web UI (Settings >
# Storage): its service, the rpcd object and the module of both. The program that
# does the work and the kernel's dm-crypt are in the firmware (cryptdrive,
# kmod-cryptdrive). They are no DEPENDS: Cortex is updated on older firmware too,
# and the page then has nothing of this.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-crypt
PKG_VERSION:=1.0
PKG_RELEASE:=2
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-crypt
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Encrypted USB drives for Cortex
  DEPENDS:=+cortex-common +cortex-nas +rpcd +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci
  PKGARCH:=all
endef

define Package/cortex-crypt/description
 Encrypts a USB drive, opens and locks it and changes its password. The router
 opens a drive by itself only when a person has turned that on.
endef

define Package/cortex-crypt/conffiles
/etc/config/cortex-crypt
endef

define Build/Compile
endef

define Package/cortex-crypt/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/config $(1)/etc/hotplug.d/block $(1)/lib/upgrade \
		$(1)/usr/share/ucode/cortex $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) ./files/cortex-crypt $(1)/usr/sbin/cortex-crypt
	$(INSTALL_BIN) ./files/cortex-crypt.init $(1)/etc/init.d/cortex-crypt
	$(INSTALL_CONF) ./files/cortex-crypt.config $(1)/etc/config/cortex-crypt
	$(INSTALL_DATA) ./files/cortex-crypt.hotplug $(1)/etc/hotplug.d/block/70-cortex-crypt
	$(INSTALL_DATA) ./files/upgrade.sh $(1)/lib/upgrade/cortex-crypt.sh
	$(INSTALL_DATA) ./files/lib/cortex/crypt.uc $(1)/usr/share/ucode/cortex/crypt.uc
	$(INSTALL_DATA) ./files/rpcd-cortex-crypt.uc $(1)/usr/share/rpcd/ucode/cortex-crypt.uc
	$(INSTALL_DATA) ./files/acl-cortex-crypt.json $(1)/usr/share/rpcd/acl.d/cortex-crypt.json
endef

define Package/cortex-crypt/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/cortex-crypt enable; /etc/init.d/rpcd reload; }
exit 0
endef

$(eval $(call BuildPackage,cortex-crypt))
