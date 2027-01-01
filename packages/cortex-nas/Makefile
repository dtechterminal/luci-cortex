#
# cortex-nas: USB disks shared on the LAN for the Cortex UI. fstools mounts
# any USB partition (ext4, exFAT, FAT, NTFS); a small ucode script shares
# each one with the in-kernel SMB server (ksmbd), by password or as guest,
# and starts ksmbd only while there is something to share.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-nas
PKG_VERSION:=1.0
PKG_RELEASE:=4
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-nas
  SECTION:=net
  CATEGORY:=Network
  TITLE:=USB disk sharing (SMB) for Cortex
  DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +block-mount \
	+ksmbd-server +rpcd +rpcd-mod-ucode +cortex-common
  PKGARCH:=all
endef

define Package/cortex-nas/description
 Shares every mounted USB partition on the LAN over SMB (ksmbd), named
 after its label, with one password account or guest access. Served by
 the rpcd object cortex.nas (status, settings, eject).
endef

define Package/cortex-nas/conffiles
/etc/config/cortex-nas
endef

define Build/Compile
endef

define Package/cortex-nas/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/config $(1)/etc/uci-defaults \
		$(1)/etc/hotplug.d/block $(1)/lib/upgrade/keep.d \
		$(1)/usr/share/ucode/cortex $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) ./files/cortex-nas.uc $(1)/usr/sbin/cortex-nas
	$(INSTALL_BIN) ./files/cortex-nas.init $(1)/etc/init.d/cortex-nas
	$(INSTALL_CONF) ./files/cortex-nas.config $(1)/etc/config/cortex-nas
	$(INSTALL_DATA) ./files/cortex-nas.defaults $(1)/etc/uci-defaults/90-cortex-nas
	$(INSTALL_DATA) ./files/cortex-nas.hotplug $(1)/etc/hotplug.d/block/60-cortex-nas
	$(INSTALL_DATA) ./files/lib/cortex/nas.uc $(1)/usr/share/ucode/cortex/nas.uc
	$(INSTALL_DATA) ./files/rpcd-cortex-nas.uc $(1)/usr/share/rpcd/ucode/cortex-nas.uc
	$(INSTALL_DATA) ./files/acl-cortex-nas.json $(1)/usr/share/rpcd/acl.d/cortex-nas.json
	$(INSTALL_DATA) ./files/cortex-nas.keep $(1)/lib/upgrade/keep.d/cortex-nas
endef

define Package/cortex-nas/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/cortex-nas enable; /etc/init.d/rpcd reload; /usr/sbin/cortex-nas sync; }
exit 0
endef

define Package/cortex-nas/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/cortex-nas stop; /etc/init.d/cortex-nas disable; }
exit 0
endef

$(eval $(call BuildPackage,cortex-nas))
