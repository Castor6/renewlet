#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
swift build -c release
binary="$(swift build -c release --show-bin-path)/Renewlet"
app="$PWD/.build/Renewlet.app"
icons="$PWD/.build/Renewlet.iconset"
mkdir -p "$app/Contents/"{MacOS,Resources} "$icons"
cp Info.plist "$app/Contents/"
install -m 755 "$binary" "$app/Contents/MacOS/Renewlet"
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" ../web/public/icon-512.png --out "$icons/icon_${size}x${size}.png" >/dev/null
    if [[ $size -lt 512 ]]; then
        sips -z "$((size*2))" "$((size*2))" ../web/public/icon-512.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
    fi
done
iconutil -c icns "$icons" -o "$app/Contents/Resources/Renewlet.icns"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
echo "$app"
