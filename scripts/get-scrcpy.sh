#!/bin/sh
# Downloads the official scrcpy build (which includes adb) into vendor/scrcpy.
set -e
VERSION=5.2
SHA256=b5a13b73dd82d39dd2816b68e28c2f1ef8944d116b29b21b7f0ffd4cda174a9d
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fL -o "$tmp/scrcpy.tar.gz" "https://github.com/Genymobile/scrcpy/releases/download/v$VERSION/scrcpy-linux-x86_64-v$VERSION.tar.gz"
echo "$SHA256  $tmp/scrcpy.tar.gz" | sha256sum -c
mkdir -p vendor/scrcpy
tar -xzf "$tmp/scrcpy.tar.gz" -C vendor/scrcpy --strip-components=1
