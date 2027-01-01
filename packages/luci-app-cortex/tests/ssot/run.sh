#!/bin/sh
# Single source of truth: each rule in rules.tsv and rules.d/*.tsv is a
# pattern that marks a copy of a fact, and where that fact lives.
# The guard is the same one every DTTOS repository has, ci/ssot.sh in
# DTTOS-wrt-main; the columns of the rules are described there.
#   DTTOS_MAIN   a checkout of it (default: beside this one)
top=$(cd "$(dirname "$0")/../../../.." && pwd)
guard=${DTTOS_MAIN:-$top/../DTTOS-wrt-main}/ci/ssot.sh
[ -f "$guard" ] || { echo "FAIL no $guard: set DTTOS_MAIN to a checkout of DTTOS-wrt-main"; exit 1; }
exec sh "$guard" "$top"
