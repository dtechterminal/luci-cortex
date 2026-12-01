#
# cortex-speedtest: internet speed test for the Cortex LuCI UI.
#
# A ucode client for the speedtest.net (Ookla) TCP protocol with parallel
# streams: no extra binaries. Only the server list comes over HTTPS (curl).
# rpcd object "cortex.speedtest" starts, cancels and reports tests, keeps a
# history (/etc/cortex/speedtest.jsonl, last 100, kept across sysupgrade)
# and stages the schedule (uci cortex-speedtest), which the init script
# turns into a crontab entry.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-speedtest
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-speedtest
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Internet speed test (speedtest.net servers) for Cortex
  DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-socket +ucode-mod-ubus +ucode-mod-uci \
	+curl +rpcd +rpcd-mod-ucode
  PKGARCH:=all
endef

define Package/cortex-speedtest/description
 Measures latency, jitter, download and upload to the nearest
 speedtest.net server over parallel TCP streams, from ucode. Tests run at
 nice 10, one at a time, at most 60 s per phase. Results and the schedule
 are served by the rpcd object cortex.speedtest.
endef

define Package/cortex-speedtest/conffiles
/etc/config/cortex-speedtest
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/cortex-speedtest/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/config $(1)/lib/upgrade/keep.d \
		$(1)/usr/share/ucode/cortex $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) ./files/cortex-speedtest.uc $(1)/usr/sbin/cortex-speedtest
	$(INSTALL_BIN) ./files/cortex-speedtest.init $(1)/etc/init.d/cortex-speedtest
	$(INSTALL_CONF) ./files/cortex-speedtest.config $(1)/etc/config/cortex-speedtest
	$(INSTALL_DATA) ./files/lib/cortex/speedtest.uc $(1)/usr/share/ucode/cortex/speedtest.uc
	$(INSTALL_DATA) ./files/rpcd-cortex-speedtest.uc $(1)/usr/share/rpcd/ucode/cortex-speedtest.uc
	$(INSTALL_DATA) ./files/acl-cortex-speedtest.json $(1)/usr/share/rpcd/acl.d/cortex-speedtest.json
	$(INSTALL_DATA) ./files/cortex-speedtest.keep $(1)/lib/upgrade/keep.d/cortex-speedtest
endef

define Package/cortex-speedtest/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/cortex-speedtest enable; /etc/init.d/cortex-speedtest restart; /etc/init.d/rpcd reload; }
exit 0
endef

define Package/cortex-speedtest/prerm
#!/bin/sh
# drop our crontab line
[ -n "$${IPKG_INSTROOT}" ] || {
	f=/etc/crontabs/root
	if [ -f $$f ] && grep -q '# cortex-speedtest' $$f; then
		grep -v '# cortex-speedtest' $$f > /tmp/cortex-speedtest.cron
		crontab /tmp/cortex-speedtest.cron
		rm -f /tmp/cortex-speedtest.cron
	fi
}
exit 0
endef

$(eval $(call BuildPackage,cortex-speedtest))
