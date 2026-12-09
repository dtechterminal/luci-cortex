#!/bin/sh
# Equality check: the largest release signature file. cortex-update caps
# its download at cortex.update SIG_MAX, cortex-sigverify refuses a larger
# file (SIG_MAX in cortex-sigverify.c); ucode and C cannot share a file.
# $1: the top of the luci-cortex checkout.
top=${1:?usage: signature.sh TOP}
a=$(sed -n 's/^export const SIG_MAX = \([0-9]*\);.*/\1/p' "$top/packages/cortex-update/files/lib/cortex/update.uc")
b=$(sed -n 's/^#define SIG_MAX \([0-9]*\)\([^0-9].*\)\{0,1\}$/\1/p' "$top/packages/cortex-sigverify/src/cortex-sigverify.c")
if [ -z "$a" ] || [ "$a" != "$b" ]; then
	echo "signature size limit differs: update.uc SIG_MAX '$a', cortex-sigverify.c SIG_MAX '$b'"
	exit 1
fi
exit 0
