#!/bin/sh
# build.sh DIR: the module for the host's ucode, as DIR/cortex/conntrack.so
set -e
here=$(cd "$(dirname "$0")" && pwd)
top=$(cd "$here/../../.." && pwd)
mkdir -p "$1/cortex"
# shellcheck disable=SC2086
${CC:-cc} -std=gnu99 -O2 -g -Wall -Wextra -Werror -fPIC -shared $SANITIZE \
	-isystem "${UCODE_HOST:-$top/openwrt/staging_dir/hostpkg}/include" -o "$1/cortex/conntrack.so" "$here/../src/conntrack.c"
