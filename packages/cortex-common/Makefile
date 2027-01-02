#
# cortex-common: ucode helpers shared by the cortex-* packages.
#
# One home for facts several daemons need: the per-router seed (MAC) and
# the spread hash that keeps routers from running at the same minute, the
# HH:MM parser, the locked rewrite of root's crontab (cortex-speedtest and
# cortex-update share one lock) and the list of well-known public resolver
# addresses. Consumers add +cortex-common to their DEPENDS and
# import * as common from 'cortex.common'.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-common
PKG_VERSION:=1.0
PKG_RELEASE:=8
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-common
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Shared ucode helpers for the Cortex packages
  DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-ubus
  PKGARCH:=all
endef

define Package/cortex-common/description
 The ucode module cortex.common: router seed and schedule spread,
 HH:MM parsing, the shared crontab lock and writer, and the public
 resolver list, cortex.hwnat: what hardware NAT counts,
 cortex.day: 24 hours of a measurement in RAM,
 cortex.news: tells the open pages that something changed,
 and cortex.job: work that a page begins and waits for. Used by cortex-update, cortex-speedtest and others.
endef

define Build/Compile
endef

define Package/cortex-common/install
	$(INSTALL_DIR) $(1)/usr/share/ucode/cortex
	$(INSTALL_DATA) ./files/lib/cortex/common.uc $(1)/usr/share/ucode/cortex/common.uc
	$(INSTALL_DATA) ./files/lib/cortex/day.uc $(1)/usr/share/ucode/cortex/day.uc
	$(INSTALL_DATA) ./files/lib/cortex/hwnat.uc $(1)/usr/share/ucode/cortex/hwnat.uc
	$(INSTALL_DATA) ./files/lib/cortex/job.uc $(1)/usr/share/ucode/cortex/job.uc
	$(INSTALL_DATA) ./files/lib/cortex/news.uc $(1)/usr/share/ucode/cortex/news.uc
endef

$(eval $(call BuildPackage,cortex-common))
