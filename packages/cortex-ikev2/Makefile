#
# cortex-ikev2: the IKEv2 VPN of the Cortex web UI (Settings > VPN): its
# settings, keys, device profiles and state. strongSwan's daemon and the
# kernel's IPsec are in the firmware (ikev2-charon, kmod-ikev2). They are no
# DEPENDS: Cortex is updated on older firmware too, and the page says then that
# the firmware does not have them.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-ikev2
PKG_VERSION:=1.0
PKG_RELEASE:=2
PKG_LICENSE:=Apache-2.0

include $(INCLUDE_DIR)/package.mk

# where the keys are (lib/cortex/ikev2.uc DIR; tests/run.sh checks). As conffiles
# they are kept over package upgrades and sysupgrade (OpenWrt makes the keep.d file)
IKEV2_DIR:=/etc/ikev2/

define Package/cortex-ikev2
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=VPN
  TITLE:=IKEv2 VPN for the Cortex UI
  DEPENDS:=+cortex-common +libopenssl +rpcd +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-socket +ucode-mod-ubus +ucode-mod-uci
endef

define Package/cortex-ikev2/description
 The IKEv2 VPN that iPhone, iPad, Mac, Windows and Android have built in: keys
 and a profile for each device, strongSwan's settings, and the rpcd object
 cortex.ikev2. Nothing runs before somebody sets it up in the web UI.
endef

define Package/cortex-ikev2/conffiles
$(IKEV2_DIR)
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Configure
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) -std=gnu99 -Wall -Wextra -Werror \
		-o $(PKG_BUILD_DIR)/ikev2-keys $(PKG_BUILD_DIR)/ikev2-keys.c $(TARGET_LDFLAGS) -lcrypto
endef

define Package/cortex-ikev2/install
	$(INSTALL_DIR) $(1)/usr/libexec $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/hotplug.d/iface $(1)/lib/netifd/proto \
		$(1)/usr/share/ucode/cortex $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/ikev2-keys $(1)/usr/libexec/ikev2-keys
	$(INSTALL_BIN) ./files/run.sh $(1)/usr/libexec/cortex-ikev2-run
	$(INSTALL_BIN) ./files/cortex-ikev2 $(1)/usr/sbin/cortex-ikev2
	$(INSTALL_BIN) ./files/ikev2.init $(1)/etc/init.d/ikev2
	$(INSTALL_BIN) ./files/ikev2.hotplug $(1)/etc/hotplug.d/iface/70-cortex-ikev2
	$(INSTALL_BIN) ./files/ikev2.proto $(1)/lib/netifd/proto/ikev2.sh
	$(INSTALL_DATA) ./files/lib/cortex/ikev2.uc $(1)/usr/share/ucode/cortex/ikev2.uc
	$(INSTALL_DATA) ./files/lib/cortex/ipsec.uc $(1)/usr/share/ucode/cortex/ipsec.uc
	$(INSTALL_DATA) ./files/lib/cortex/vici.uc $(1)/usr/share/ucode/cortex/vici.uc
	$(INSTALL_DATA) ./files/rpcd-cortex-ikev2.uc $(1)/usr/share/rpcd/ucode/cortex-ikev2.uc
	$(INSTALL_DATA) ./files/acl-cortex-ikev2.json $(1)/usr/share/rpcd/acl.d/cortex-ikev2.json
endef


define Package/cortex-ikev2/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/rpcd reload; /etc/init.d/network reload; }
exit 0
endef

$(eval $(call BuildPackage,cortex-ikev2))
