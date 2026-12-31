#
# cortex-report: the "Report an issue" report for the Cortex LuCI UI.
#
# /usr/libexec/cortex-report collects, read-only, everything needed to
# debug the router (firmware, slots, memory, processes, interfaces, routes,
# firewall, Wi-Fi, hardware NAT, fibre and optics, OMCI, phone and Asterisk,
# TR-069, the Cortex services, packages, all UCI settings, the system,
# kernel and previous-boot logs) and redacts it on the router (cortex.report:
# addresses, MACs, phone numbers, user names, passwords, Wi-Fi names,
# serials and device names become tokens), because it goes into a PUBLIC
# GitHub issue. The rpcd object cortex.report starts it and reports its
# progress; the browser downloads the file through cgi-download.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-report
PKG_VERSION:=1.0
PKG_RELEASE:=10
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-report
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Redacted issue report (logs and status) for Cortex
  DEPENDS:=+ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +rpcd +rpcd-mod-ucode +cortex-common
  PKGARCH:=all
endef

define Package/cortex-report/description
 Makes a redacted report of the router's status and logs for a GitHub
 issue: Settings > Management > Report an issue.
endef

define Build/Compile
endef

define Package/cortex-report/install
	$(INSTALL_DIR) $(1)/usr/libexec $(1)/usr/share/ucode/cortex $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) ./files/cortex-report.uc $(1)/usr/libexec/cortex-report
	$(INSTALL_DATA) ./files/lib/cortex/report.uc $(1)/usr/share/ucode/cortex/report.uc
	$(INSTALL_DATA) ./files/rpcd-cortex-report.uc $(1)/usr/share/rpcd/ucode/cortex-report.uc
	$(INSTALL_DATA) ./files/acl-cortex-report.json $(1)/usr/share/rpcd/acl.d/cortex-report.json
endef

define Package/cortex-report/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || /etc/init.d/rpcd reload
exit 0
endef

$(eval $(call BuildPackage,cortex-report))
