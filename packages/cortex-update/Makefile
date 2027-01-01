#
# cortex-update: updates of Cortex and of the firmware, UniFi style.
#
# Cortex (the web UI and its services) is a signed bundle of packages from
# this repository's releases that installs without a restart
# (files/lib/cortex/bundle.uc). The firmware is an image:
#
# A ucode CLI asks GitHub for the project's latest release once a day
# (cron, cached, within the unauthenticated rate limit), downloads the
# sysupgrade image into /tmp on request, checks it against the release's
# SHA256SUMS (whose hybrid Ed25519 + ML-DSA-65 release signature
# cortex-sigverify checks first, against the keys in files/keys) and with
# sysupgrade -T, and starts sysupgrade (settings kept).
# The image's own platform code makes the first boot a trial that falls
# back to the previous firmware if it does not come up healthy.
#
# Dev builds (the owner's, with an SSH key in the image) never install by
# themselves, and a manual install needs an explicit flavour confirmation.
# rpcd object "cortex.update" serves the web UI's popup and Firmware tab.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-update
PKG_VERSION:=1.0
PKG_RELEASE:=10
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-update
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Cortex and firmware updates from GitHub releases
  DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci \
	+curl +ca-bundle +fwtool +rpcd +rpcd-mod-ucode +cortex-common +cortex-sigverify
  PKGARCH:=all
endef

define Package/cortex-update/description
 Checks the project's latest GitHub release daily, shows its changelog in
 the Cortex web UI, and downloads, verifies (release signature, SHA-256,
 fwtool metadata, sysupgrade -T) and installs it with sysupgrade, keeping
 the settings. Automatic installation is opt-in, only for release builds
 and only for signed releases.
endef

# the files kept over sysupgrade (the only list: no keep.d file repeats it)
define Package/cortex-update/conffiles
/etc/config/cortex-update
endef

define Build/Compile
endef

define Package/cortex-update/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d $(1)/etc/config \
		$(1)/usr/share/ucode/cortex $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d \
		$(1)/etc/uci-defaults $(1)/usr/share/cortex-update/keys
	$(INSTALL_BIN) ./files/cortex-update.uc $(1)/usr/sbin/cortex-update
	$(INSTALL_BIN) ./files/cortex-update.init $(1)/etc/init.d/cortex-update
	$(INSTALL_CONF) ./files/cortex-update.config $(1)/etc/config/cortex-update
	$(INSTALL_DATA) ./files/lib/cortex/update.uc $(1)/usr/share/ucode/cortex/update.uc
	$(INSTALL_DATA) ./files/lib/cortex/bundle.uc $(1)/usr/share/ucode/cortex/bundle.uc
	$(INSTALL_DATA) ./files/rpcd-cortex-update.uc $(1)/usr/share/rpcd/ucode/cortex-update.uc
	$(INSTALL_DATA) ./files/acl-cortex-update.json $(1)/usr/share/rpcd/acl.d/cortex-update.json
	$(INSTALL_BIN) ./files/uci-defaults/50-cortex-update-repo $(1)/etc/uci-defaults/50-cortex-update-repo
	$(INSTALL_DATA) ./files/keys/*.pem $(1)/usr/share/cortex-update/keys/
endef

define Package/cortex-update/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/cortex-update enable; /etc/init.d/cortex-update restart; /etc/init.d/rpcd reload; }
exit 0
endef

define Package/cortex-update/prerm
#!/bin/sh
# drop our crontab line (update.uc knows its marker and takes the crontab
# lock every cortex package takes)
[ -n "$${IPKG_INSTROOT}" ] || {
	ucode -e "import { crontab_update } from 'cortex.update'; crontab_update(null);" >/dev/null 2>&1
	/etc/init.d/cortex-update disable
}
exit 0
endef

$(eval $(call BuildPackage,cortex-update))
