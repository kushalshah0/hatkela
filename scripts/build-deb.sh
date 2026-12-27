#!/bin/sh
# Builds dist/palmdeck_<version>_amd64.deb with scrcpy and adb inside.
set -e
cd "$(dirname "$0")/.."
version=${1:-0.0.0~dev}
id=io.github.kushalshah0.PalmDeck
[ -x vendor/scrcpy/scrcpy ] || scripts/get-scrcpy.sh

root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
chmod 755 "$root"
app=$root/usr/lib/palmdeck
mkdir -p "$app/vendor" "$app/helper" "$app/phone" "$root/usr/bin" "$root/DEBIAN" dist
cp -r src palmdeck "$app/"
sed -i "s/VERSION = 'dev'/VERSION = '$version'/" "$app/src/config.js"
cp helper/icons.jar "$app/helper/"
cp phone/palmdeck.apk phone/version "$app/phone/"
cp -r vendor/scrcpy "$app/vendor/"
ln -s ../lib/palmdeck/palmdeck "$root/usr/bin/palmdeck"
install -Dm644 "data/$id.desktop" "$root/usr/share/applications/$id.desktop"
for file in data/icons/*.png; do
    size=$(basename "$file" .png)
    install -Dm644 "$file" "$root/usr/share/icons/hicolor/${size}x$size/apps/$id.png"
done
install -Dm644 LICENSE "$root/usr/share/doc/palmdeck/copyright"
install -Dm644 vendor/scrcpy/LICENSE "$root/usr/share/doc/palmdeck/scrcpy-LICENSE"
chmod -R u=rwX,go=rX "$root/usr"

cat > "$root/DEBIAN/control" <<END
Package: palmdeck
Version: $version
Architecture: amd64
Maintainer: Kushal Shah <kushalshah0@users.noreply.github.com>
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: gjs (>= 1.80), gir1.2-gtk-4.0, gir1.2-adw-1 (>= 1.5), glib-networking
Conflicts: hatkela
Replaces: hatkela
Recommends: android-sdk-platform-tools-common, pkexec, libgtk-4-media-gstreamer, gir1.2-gnomedesktop-4.0, pipewire-bin, pulseaudio-utils, sound-theme-freedesktop, xdg-utils, avahi-daemon
Section: utils
Priority: optional
Homepage: https://github.com/kushalshah0/palmdeck
Description: See and control your Android phone
 Opens the phone's screen, or single phone apps in their own windows, over USB
 or Wi-Fi. Includes scrcpy, adb and an optional app for the phone.
END
dpkg-deb --root-owner-group --build "$root" "dist/palmdeck_${version}_amd64.deb"
