#!/bin/sh
# Turns a folder of .deb files into a signed apt repository.
# Usage: build-apt-repo.sh <folder with .deb files> <new folder>
# Signs with the only secret key in the current GnuPG home.
set -e
mkdir -p "$2/pool" "$2/dists/stable/main/binary-amd64"
cp "$1"/*.deb "$2/pool/"
cd "$2"
apt-ftparchive packages pool > dists/stable/main/binary-amd64/Packages
gzip -9nk dists/stable/main/binary-amd64/Packages
apt-ftparchive \
    -o APT::FTPArchive::Release::Origin=PalmDeck \
    -o APT::FTPArchive::Release::Label=PalmDeck \
    -o APT::FTPArchive::Release::Suite=stable \
    -o APT::FTPArchive::Release::Codename=stable \
    -o APT::FTPArchive::Release::Components=main \
    -o APT::FTPArchive::Release::Architectures=amd64 \
    release dists/stable > Release
mv Release dists/stable/Release
gpg --batch --yes --clearsign -o dists/stable/InRelease dists/stable/Release
gpg --batch --yes --armor --detach-sign -o dists/stable/Release.gpg dists/stable/Release
gpg --batch --export > palmdeck.gpg
