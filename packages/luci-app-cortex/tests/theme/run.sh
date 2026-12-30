#!/bin/sh
# Host test of the theme header's module loader (header.ut), with a made-up
# browser (needs node; skipped without it), and of what the sign-in page
# expects from luci-base's header (when its source is there: LUCI_BASE, or the
# OpenWrt tree of UCODE_HOST).
set -e
here=$(cd "$(dirname "$0")" && pwd)
top=$(cd "$here/../../../.." && pwd)
theme=$top/packages/luci-theme-cortex/ucode/template/themes/cortex
base=${LUCI_BASE:-${UCODE_HOST:+$UCODE_HOST/../../feeds/luci/modules/luci-base}}
if [ -f "$base/ucode/template/header.ut" ]; then
	# header.ut opens an inert script there, which this tag ends
	awk '/include\(`themes/ { on = 1; next } on && /%}/ { on = 2; next } on == 2 && NF { exit(index($0, "<script src=\"{{ resource }}/luci.js?v=") != 1) } END { if (on != 2) exit(1) }' "$base/ucode/template/header.ut" ||
		{ echo "FAIL luci-base's header does not go on with the luci.js tag: the sign-in page needs it (header.ut, cx_out.late)"; exit 1; }
	grep -q 'L = new LuCI(' "$base/ucode/template/header.ut" || { echo "FAIL luci-base's header does not start LuCI"; exit 1; }
else
	echo "skip luci-base's header (no source)"
fi
if ! command -v node >/dev/null 2>&1; then echo "skip the module loader (no node)"; exit 0; fi
node "$here/test.js" "$theme/header.ut"
