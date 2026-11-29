#!/bin/sh
# Put the addon zip and the uploader exe where the website serves them from.
set -e
cd "$(dirname "$0")/.."
mkdir -p web/public/download
rm -f web/public/download/NeverwhereRoster.zip
(cd addon && zip -qr ../web/public/download/NeverwhereRoster.zip NeverwhereRoster)
[ -f uploader/dist/NeverwhereUploader.exe ] || (cd uploader && ./build.sh)
cp uploader/dist/NeverwhereUploader.exe web/public/download/
