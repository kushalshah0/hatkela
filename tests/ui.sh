#!/bin/sh
# Tests the window on an off-screen display, with its own settings folder.
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
mkdir "$tmp/cache"
export XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" PALMDECK_TEST_LOG="$tmp/log"
export PALMDECK_SCRCPY_DIR="$PWD/tests/fake" PALMDECK_SHOTS="${PALMDECK_SHOTS:-$tmp}"
# After the exports: without a login session, its socket is in the cache folder.
gtk4-broadwayd --address 127.0.0.1 --port 8097 :7 >/dev/null 2>&1 & server=$!
trap 'kill $server; rm -rf "$tmp"' EXIT
sleep 1
GDK_BACKEND=broadway BROADWAY_DISPLAY=:7 timeout 50 gjs -m tests/ui.js
