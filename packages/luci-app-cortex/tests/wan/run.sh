#!/bin/sh
# Host unit tests for cortex/wan.js: node, or gjs when node is missing (set NODE=/path/to/node to choose).
cd "$(dirname "$0")" || exit 1
if [ -n "$NODE" ] || command -v node >/dev/null; then exec ${NODE:-node} run.js "$@"; fi
exec gjs gjs-shim.js run.js "$@"
