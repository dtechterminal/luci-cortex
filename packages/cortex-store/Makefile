#
# cortex-store: the one place of Cortex that opens a database. A ucode module,
# cortex.store, over OpenWrt's libsqlite3 (its version and build options:
# DTTOS-wrt-main ci/sqlite.sh). What is in which store, how it is opened,
# limited, cleaned up and repaired: src/store.c.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-store
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-store
  SECTION:=libs
  CATEGORY:=Libraries
  TITLE:=Database module of Cortex (ucode, SQLite)
  DEPENDS:=+libucode +libsqlite3
endef

define Package/cortex-store/description
 The ucode module cortex.store keeps what Cortex collects over time: on a USB
 drive, or a few rows on the router itself. It has the only SQL of Cortex.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Configure
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) $(FPIC) -shared -std=gnu99 -Wall -Wextra -Werror \
		-o $(PKG_BUILD_DIR)/store.so $(PKG_BUILD_DIR)/store.c $(TARGET_LDFLAGS) -lsqlite3
endef

define Package/cortex-store/install
	$(INSTALL_DIR) $(1)/usr/lib/ucode/cortex $(1)/lib/upgrade/keep.d $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/store.so $(1)/usr/lib/ucode/cortex/store.so
	$(INSTALL_DATA) ./files/cortex-store.keep $(1)/lib/upgrade/keep.d/cortex-store
	$(INSTALL_DATA) ./files/cortex-store.upgrade $(1)/lib/upgrade/cortex-store.sh
	$(INSTALL_BIN) ./files/cortex-store.init $(1)/etc/init.d/cortex-store
endef

$(eval $(call BuildPackage,cortex-store))
