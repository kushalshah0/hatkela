#!/bin/sh
# Rebuilds phone/palmdeck.apk. Only needed after changing phone/; raise
# phone/version too, so that PalmDeck updates it on phones. Downloads about
# 180 MB of tools once. Phones only accept updates signed with the same key, so
# without PALMDECK_KEYSTORE a new one is made that can't update released apps.
set -e
cd "$(dirname "$0")/.."
key=${PALMDECK_KEYSTORE:-$HOME/.local/share/palmdeck-signing/phone-app.p12}
. scripts/android-tools.sh
if [ ! -e "$key" ]; then
    mkdir -p -m 700 "$(dirname "$key")"
    "$tools/jre/bin/keytool" -genkeypair -keystore "$key" -storetype PKCS12 -storepass palmdeck \
        -alias palmdeck -keyalg RSA -keysize 3072 -validity 20000 -dname CN=PalmDeck
    chmod 600 "$key"
fi

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
version=$(cat phone/version)
"$bt/aapt2" compile --dir phone/res -o "$out/res.zip"
"$bt/aapt2" link -o "$out/app.apk" -I "$tools/android.jar" --manifest phone/AndroidManifest.xml \
    --java "$out/gen" --min-sdk-version 29 --target-sdk-version 35 \
    --version-code "$version" --version-name "$version" "$out/res.zip"
mkdir "$out/classes"
"$java" -jar "$tools/ecj.jar" -nowarn -source 1.8 -target 1.8 -proc:none \
    -bootclasspath "$tools/android.jar:$bt/core-lambda-stubs.jar" -d "$out/classes" phone/src "$out/gen"
"$java" -cp "$bt/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 29 \
    --lib "$tools/android.jar" --output "$out" $(find "$out/classes" -name '*.class')
(cd "$out" && python3 -m zipfile -a app.apk classes.dex 2>/dev/null) || (cd "$out" && zip -q app.apk classes.dex)
"$bt/zipalign" -f 4 "$out/app.apk" "$out/aligned.apk"
"$java" -jar "$bt/lib/apksigner.jar" sign --ks "$key" --ks-pass pass:palmdeck --out phone/palmdeck.apk "$out/aligned.apk"
rm -f phone/palmdeck.apk.idsig
ls -l phone/palmdeck.apk
