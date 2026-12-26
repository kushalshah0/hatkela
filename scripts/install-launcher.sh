#!/bin/sh
# Adds Hatkela to your app list, running from this folder. --remove undoes it.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
id=io.github.kushalshah0.Hatkela
share=${XDG_DATA_HOME:-$HOME/.local/share}
desktop=$share/applications/$id.desktop
icon=$share/icons/hicolor/scalable/apps/$id.svg
if [ "$1" = --remove ]; then
    rm -f "$desktop" "$icon"
    echo "Removed Hatkela from your app list"
    exit
fi
mkdir -p "$(dirname "$desktop")" "$(dirname "$icon")"
cp "$root/data/$id.svg" "$icon"
sed "s|^Exec=.*|Exec=\"$root/hatkela\"|" "$root/data/$id.desktop" > "$desktop"
echo "Added Hatkela to your app list"
