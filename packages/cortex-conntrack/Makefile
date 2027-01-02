#
# cortex-conntrack: the ucode module cortex.conntrack. It reads the kernel's
# connection counters for the live activity of the Cortex UI (cortex-live,
# cortex.activity). In C, because a router may have thousands of connections
# and they are read every two seconds while a page is open.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-conntrack
PKG_VERSION:=1.0
PKG_RELEASE:=2
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-conntrack
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Connection counters per device for Cortex (ucode module)
  DEPENDS:=+libucode +kmod-nf-conntrack-netlink
endef

define Package/cortex-conntrack/description
 The ucode module cortex.conntrack: what each device on the LAN sends and
 receives through the router, from /proc/net/nf_conntrack; nlbwmon, which
 sets these counters to zero, is not disturbed. It also ends the single
 connections that a rule of the firewall refuses from now on.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Configure
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) $(FPIC) -std=gnu99 -Wall -Wextra -Werror \
		-shared -o $(PKG_BUILD_DIR)/conntrack.so $(PKG_BUILD_DIR)/conntrack.c $(TARGET_LDFLAGS)
endef

define Package/cortex-conntrack/install
	$(INSTALL_DIR) $(1)/usr/lib/ucode/cortex
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/conntrack.so $(1)/usr/lib/ucode/cortex/conntrack.so
endef

$(eval $(call BuildPackage,cortex-conntrack))
