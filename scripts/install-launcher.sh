#!/bin/sh
# Adds PalmDeck to your app list, running from this folder. --remove undoes it.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
id=io.github.kushalshah0.PalmDeck
share=${XDG_DATA_HOME:-$HOME/.local/share}
desktop=$share/applications/$id.desktop
icons=$share/icons/hicolor
if [ "$1" = --remove ]; then
    rm -f "$desktop" "$icons"/*/apps/"$id".png
    echo "Removed PalmDeck from your app list"
    exit
fi
mkdir -p "$(dirname "$desktop")"
rm -f "$icons/scalable/apps/$id.svg" # The first, temporary icon
for file in "$root"/data/icons/*.png; do
    size=$(basename "$file" .png)
    install -Dm644 "$file" "$icons/${size}x$size/apps/$id.png"
done
sed "s|^Exec=.*|Exec=\"$root/palmdeck\"|" "$root/data/$id.desktop" > "$desktop"

# GNOME keeps showing a replaced icon until its icon theme changes.
key="org.gnome.desktop.interface icon-theme"
if theme=$(gsettings get $key 2>/dev/null); then
    gsettings set $key hicolor
    sleep 1
    gsettings set $key "$theme"
fi
echo "Added PalmDeck to your app list"
