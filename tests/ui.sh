#!/bin/sh
# Tests the window on an off-screen display, with its own settings folder.
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
mkdir "$tmp/cache" "$tmp/config" "$tmp/saved"
for dir in PICTURES VIDEOS DOWNLOAD; do echo "XDG_${dir}_DIR=\"$tmp/saved\""; done > "$tmp/config/user-dirs.dirs"
export XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" PALMDECK_TEST_LOG="$tmp/log"
export PALMDECK_WEBCAM=/dev/fake PALMDECK_LOOPBACK="$PWD/tests/fake/pw-loopback"
export PATH="$PWD/tests/fake:$PATH" XDG_RUNTIME_DIR="$tmp/cache"
export PALMDECK_SCRCPY_DIR="$PWD/tests/fake" PALMDECK_SHOTS="${PALMDECK_SHOTS:-$tmp}"
# The fake phone's certificate, and another one.
export PALMDECK_TEST_KEYS="$tmp"
for name in cert other; do
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 9 -subj /CN=Fake \
        -keyout "$tmp/$([ $name = cert ] && echo key || echo no).pem" -out "$tmp/$name.pem" 2>/dev/null
done
# After the exports: without a login session, its socket is in the cache folder.
gtk4-broadwayd --address 127.0.0.1 --port 8097 :7 >/dev/null 2>&1 & server=$!
trap 'kill $server; rm -rf "$tmp"' EXIT
sleep 1
GDK_BACKEND=broadway BROADWAY_DISPLAY=:7 timeout 240 gjs -m tests/ui.js
