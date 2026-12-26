#!/bin/sh
# Rebuilds helper/icons.jar, the small program that reads app icons on the
# phone. Only needed after changing helper/src. Downloads about 140 MB of tools.
set -e
cd "$(dirname "$0")/.."
tools=$(mktemp -d)
trap 'rm -rf "$tools"' EXIT
get() { curl -fsSL -o "$tools/$1" "$2"; }
get r8.jar https://dl.google.com/dl/android/maven2/com/android/tools/r8/8.7.18/r8-8.7.18.jar
get ecj.jar https://repo1.maven.org/maven2/org/eclipse/jdt/ecj/3.38.0/ecj-3.38.0.jar
get platform.zip https://dl.google.com/android/repository/platform-35_r02.zip
get jre.tgz https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jre/hotspot/normal/eclipse
mkdir "$tools/jre" "$tools/out"
tar -xzf "$tools/jre.tgz" -C "$tools/jre" --strip-components=1
unzip -qoj "$tools/platform.zip" '*/android.jar' -d "$tools"
java=$tools/jre/bin/java
"$java" -jar "$tools/ecj.jar" -nowarn -source 1.8 -target 1.8 -proc:none \
    -bootclasspath "$tools/android.jar" -d "$tools/out" helper/src/Icons.java
"$java" -cp "$tools/r8.jar" com.android.tools.r8.D8 --release --min-api 29 \
    --lib "$tools/android.jar" --output helper/icons.jar "$tools/out/Icons.class"
