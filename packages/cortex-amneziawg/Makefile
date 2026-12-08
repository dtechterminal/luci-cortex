#
# cortex-amneziawg: AmneziaWG tunnels for the Cortex VPN page: the netifd
# protocol "amneziawg" (config kept verbatim as an awg setconf file) and
# the rpcd object cortex.awg.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-amneziawg
PKG_VERSION:=1.0
PKG_RELEASE:=2
PKG_LICENSE:=Apache-2.0

include $(INCLUDE_DIR)/package.mk

# where the tunnels' setconf files and the netifd protocol handler live
# (files/amneziawg.sh CONFDIR and rpcd-cortex-awg.uc DIR, PROTO_SH say the
# same; tests/run.sh checks). Kept over sysupgrade (keep.d) and package
# upgrades (conffiles).
AWG_CONFDIR:=/etc/amneziawg/
AWG_PROTO:=/lib/netifd/proto/amneziawg.sh

define Package/cortex-amneziawg
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=VPN
  TITLE:=AmneziaWG tunnels for the Cortex UI
  DEPENDS:=+amneziawg-tools +kmod-amneziawg +rpcd +rpcd-mod-ucode +ucode-mod-fs +resolveip
  PKGARCH:=all
endef

define Package/cortex-amneziawg/conffiles
$(AWG_CONFDIR)
endef

define Build/Compile
endef

define Package/cortex-amneziawg/install
	$(INSTALL_DIR) $(1)$(dir $(AWG_PROTO)) $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d $(1)/lib/upgrade/keep.d
	$(INSTALL_BIN) ./files/amneziawg.sh $(1)$(AWG_PROTO)
	$(INSTALL_DATA) ./files/rpcd-cortex-awg.uc $(1)/usr/share/rpcd/ucode/cortex-awg.uc
	$(INSTALL_DATA) ./files/acl-cortex-awg.json $(1)/usr/share/rpcd/acl.d/cortex-amneziawg.json
	echo $(AWG_CONFDIR) > $(1)/lib/upgrade/keep.d/cortex-amneziawg
endef

define Package/cortex-amneziawg/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/rpcd reload; /etc/init.d/network reload; }
exit 0
endef

$(eval $(call BuildPackage,cortex-amneziawg))
