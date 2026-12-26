#!/bin/sh
# Adds Hatkela to your app list, running from this folder. --remove undoes it.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
id=io.github.kushalshah0.Hatkela
share=${XDG_DATA_HOME:-$HOME/.local/share}
desktop=$share/applications/$id.desktop
icons=$share/icons/hicolor
if [ "$1" = --remove ]; then
    rm -f "$desktop" "$icons"/*/apps/"$id".png
    echo "Removed Hatkela from your app list"
    exit
fi
mkdir -p "$(dirname "$desktop")"
rm -f "$icons/scalable/apps/$id.svg" # The first, temporary icon
for file in "$root"/data/icons/*.png; do
    size=$(basename "$file" .png)
    install -Dm644 "$file" "$icons/${size}x$size/apps/$id.png"
done
sed "s|^Exec=.*|Exec=\"$root/hatkela\"|" "$root/data/$id.desktop" > "$desktop"
echo "Added Hatkela to your app list"
