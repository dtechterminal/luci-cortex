#
# cortex-sigverify: checks the hybrid release signature (Ed25519 and
# ML-DSA-65, both must verify) of a firmware release's SHA256SUMS, for
# cortex-update. Release signature format v1: see src/cortex-sigverify.c;
# the signer lives in the firmware repository (g2425g-openwrt).
#
include $(TOPDIR)/rules.mk

PKG_NAME:=cortex-sigverify
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Ankur Pandey <ankurpandeyvns@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/cortex-sigverify
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Post-quantum release signature check (Ed25519 + ML-DSA-65) for Cortex
  DEPENDS:=+libopenssl
endef

define Package/cortex-sigverify/description
 cortex-sigverify KEYDIR SIGFILE FILE exits 0 only when SIGFILE holds an
 Ed25519 and an ML-DSA-65 signature over FILE that verify under trusted
 public keys in KEYDIR (PEM, *.pem). cortex-update uses it to check a
 release's SHA256SUMS before it trusts any hash in it.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Configure
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) -std=c99 -Wall -Wextra -Werror \
		-o $(PKG_BUILD_DIR)/cortex-sigverify $(PKG_BUILD_DIR)/cortex-sigverify.c \
		$(TARGET_LDFLAGS) -lcrypto
endef

define Package/cortex-sigverify/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/cortex-sigverify $(1)/usr/bin/cortex-sigverify
endef

$(eval $(call BuildPackage,cortex-sigverify))
