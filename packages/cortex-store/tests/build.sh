# store_build DIR: cortex.store for this computer, as DIR/cortex/store.so, for
# its own tests and those of the packages that use it (-L "DIR/*.so"; every
# store is then below CORTEX_STORE_ROOT). Not zero when something is missing,
# STORE_WHY says what. To be sourced, with "here" the folder of the test
# (or STORE_TOP the top of the repository).
# STORE_SRC=FILE: another store.c (run.sh: the one of a later firmware).
# SQLITE_PREFIX=DIR: the SQLite there (include, lib), not the system's.
STORE_TOP=${STORE_TOP:-$(cd "$here/../../.." && pwd)}
H=${UCODE_HOST:-$STORE_TOP/openwrt/staging_dir/hostpkg}
[ -d "$H/include/ucode" ] || [ -n "$UCODE_HOST" ] || ! command -v ucode >/dev/null 2>&1 || H=$(dirname "$(dirname "$(command -v ucode)")")

store_build() {
	local cc=${CC:-cc}

	STORE_WHY="no C compiler"
	command -v "$cc" >/dev/null 2>&1 || return 1
	STORE_WHY="no sqlite3.h, or no headers of ucode"
	printf '#include <sqlite3.h>\n#include <ucode/module.h>\n' | "$cc" ${SQLITE_PREFIX:+-I"$SQLITE_PREFIX/include"} -I"$H/include" -fsyntax-only -xc - 2>/dev/null || return 1
	STORE_WHY="it does not build"
	mkdir -p "$1/cortex"
	"$cc" -O1 -g -fPIC -shared -std=gnu99 -Wall -Wextra -Werror -DSTORE_TEST ${SQLITE_PREFIX:+-I"$SQLITE_PREFIX/include"} -I"$H/include" \
		-o "$1/cortex/store.so" "${STORE_SRC:-$STORE_TOP/packages/cortex-store/src/store.c}" ${SQLITE_PREFIX:+-L"$SQLITE_PREFIX/lib" -Wl,-rpath,"$SQLITE_PREFIX/lib"} -lsqlite3
}
