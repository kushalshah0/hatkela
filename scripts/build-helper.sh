#!/bin/sh
# Rebuilds helper/icons.jar, the small programs that read app icons and share
# the clipboard on the phone. Only needed after changing helper/src. Downloads
# about 180 MB of tools once.
set -e
cd "$(dirname "$0")/.."
. scripts/android-tools.sh
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
"$java" -jar "$tools/ecj.jar" -nowarn -source 1.8 -target 1.8 -proc:none \
    -bootclasspath "$tools/android.jar:$bt/core-lambda-stubs.jar" -d "$out" helper/src
"$java" -cp "$bt/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 29 \
    --lib "$tools/android.jar" --output helper/icons.jar "$out"/*.class
