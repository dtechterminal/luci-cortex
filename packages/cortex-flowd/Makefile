#
# cortex-flowd - flow recorder daemon for Cortex Insights
#
# Subscribes to conntrack NEW/DESTROY events over netlink and reads
# fw4 zone log entries from /dev/kmsg.  Maintains a fixed-size ring
# buffer in RAM and exposes the data over ubus (cortex.flows).
#

include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-flowd
PKG_VERSION:=1.0.0
PKG_RELEASE:=3
PKG_LICENSE:=Apache-2.0

include $(INCLUDE_DIR)/package.mk

define Package/cortex-flowd
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Cortex flow recorder daemon
  DEPENDS:=+libmnl +libubus +libubox +kmod-nf-conntrack-netlink
endef

define Package/cortex-flowd/description
  A small daemon that listens to conntrack events over netlink and
  blocked-packet log lines from fw4 zone logging, recording each flow
  in a fixed-size ring buffer in RAM.  Exposes the ring over ubus
  (cortex.flows object) with server-side filtering and pagination.
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/cortex-flowd.c $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) \
		-Wall -Wextra -Wno-unused-parameter -Os -std=gnu11 \
		-o $(PKG_BUILD_DIR)/cortex-flowd \
		$(PKG_BUILD_DIR)/cortex-flowd.c \
		$(TARGET_LDFLAGS) -lmnl -lubus -lubox
endef

define Package/cortex-flowd/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/cortex-flowd $(1)/usr/sbin/cortex-flowd
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) files/cortex-flowd.init $(1)/etc/init.d/cortex-flowd
endef

$(eval $(call BuildPackage,cortex-flowd))
