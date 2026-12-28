#!/usr/bin/env bash
# Package macOS cross-builds (cross-build.sh) as a zip holding RogueSquadron64Recomp.app, README.txt and LICENSE.txt.
# Two build dirs (arm64 then x86_64) make a universal app with lipo; each slice keeps the ad-hoc signature sign_exe.cmake gave it.
# Not stripped: that would break the signature arm64 macOS needs. The build is not notarized, so players clear the quarantine flag (README).
# On a Mac it packages the native build from tools/setup/setup.sh instead (one build dir, this Mac's architecture, SDL from build-deps).
# Usage: tools/release/macos/package.sh <out.zip> <arm64-build-dir> [x86_64-build-dir]
#        tools/release/macos/package.sh <out.zip> build/Release   (on a Mac)
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
mkdir -p "$(dirname "$1")"
OUT="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
shift
BUILDS=("$@")
NATIVE=0
LIPO="${OSXCROSS:-$HOME/osxcross/target}/bin/lipo"
ARCHS=(arm64 x86_64)
SDL_ROOT="$HOME/mac-deps"

if [ "$(uname -s)" = Darwin ]; then
    NATIVE=1
    LIPO=lipo
    ARCHS=("$(uname -m)")
    SDL_ROOT="$REPO/build-deps/macos"
    [ "${#BUILDS[@]}" = 1 ] || { echo "error: on a Mac, pass the one native build dir (build/Release)" >&2; exit 1; }
fi

for b in "${BUILDS[@]}"; do
    [ -x "$b/RogueSquadron64Recomp" ] || { echo "error: exe not found in $b (build it first)" >&2; exit 1; }
done

top="$(basename "$OUT" .zip)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
app="$work/$top/RogueSquadron64Recomp.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources"

# merge <dst> <one file per build>: a plain copy for a single build, else a universal file.
merge() {
    local dst="$1"
    shift
    if [ "$#" = 1 ]; then
        cp "$1" "$dst"
    else
        "$LIPO" -create "$@" -output "$dst"
    fi
}

sdls=()
for i in "${!BUILDS[@]}"; do
    if [ "$NATIVE" = 1 ]; then
        sdls+=("$SDL_ROOT-${ARCHS[$i]}/lib/libSDL2-2.0.0.dylib")
    else
        sdls+=("$SDL_ROOT/${ARCHS[$i]}/lib/libSDL2-2.0.0.dylib")
    fi
done
merge "$app/MacOS/RogueSquadron64Recomp" "${BUILDS[@]/%//RogueSquadron64Recomp}"
merge "$app/MacOS/libSDL2-2.0.0.dylib" "${sdls[@]}"

# The native build finds SDL in build-deps through its build rpath; the app finds it beside the exe, and the edited exe is signed again.
if [ "$NATIVE" = 1 ]; then
    exe="$app/MacOS/RogueSquadron64Recomp"

    sdl_ref="$(otool -L "$exe" | awk '/libSDL2-2\.0\.0\.dylib/ { print $1; exit }')"

    if [ -n "$sdl_ref" ] && [ "$sdl_ref" != "@rpath/libSDL2-2.0.0.dylib" ]; then
        install_name_tool -change "$sdl_ref" @rpath/libSDL2-2.0.0.dylib "$exe"
    fi

    if ! otool -l "$exe" | grep -q 'path @executable_path '; then
        install_name_tool -add_rpath @executable_path "$exe"
    fi

    codesign --force --sign - "$app/MacOS/libSDL2-2.0.0.dylib"
    codesign --force --sign - --options runtime --entitlements "$REPO/tools/release/macos/entitlements.plist" "$exe"
fi

# The game finds Resources/mods through SDL_GetBasePath and copies them to Application Support on launch.
if [ -d "${BUILDS[0]}/mods" ]; then
    cp -r "${BUILDS[0]}/mods" "$app/Resources/mods"
    (cd "${BUILDS[0]}" && find mods -name '*.dylib') | while read -r lib; do
        merge "$app/Resources/$lib" "${BUILDS[@]/%//$lib}"
    done
    rm -rf "$app/Resources/mods/steam-relay"
    cmake -DMODS="$app/Resources/mods" -DOUT="$app/Resources/shipped_libraries.txt" -P "$REPO/tools/mods/list_libraries.cmake"
fi


# favicon.ico's 7th entry is the 256x256 PNG; an icns may hold it as-is under type ic08.
ico="$REPO/favicon.ico"
png_size=$(od -An -t u4 -j $((6 + 16 * 6 + 8)) -N 4 "$ico" | tr -d ' ')
png_offset=$(od -An -t u4 -j $((6 + 16 * 6 + 12)) -N 4 "$ico" | tr -d ' ')
be32() { printf '%08x' "$1" | xxd -r -p; }
{
    printf 'icns'
    be32 $((8 + 8 + png_size))
    printf 'ic08'
    be32 $((8 + png_size))
    tail -c +$((png_offset + 1)) "$ico" | head -c "$png_size"
} > "$app/Resources/rs64.icns"

version="$(head -1 "$REPO/VERSION" | tr -d '\r')"
cat > "$app/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key><string>RogueSquadron64Recomp</string>
    <key>CFBundleIdentifier</key><string>com.rs64recomp.app</string>
    <key>CFBundleName</key><string>Rogue Squadron 64</string>
    <key>CFBundleDisplayName</key><string>Rogue Squadron 64 Recompiled</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>$version</string>
    <key>CFBundleVersion</key><string>$version</string>
    <key>CFBundleIconFile</key><string>rs64.icns</string>
    <key>LSMinimumSystemVersion</key><string>11.0</string>
    <key>LSApplicationCategoryType</key><string>public.app-category.games</string>
    <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF

cp "$REPO/ci/release-readme.txt" "$work/$top/README.txt"
cp "$REPO/LICENSE" "$work/$top/LICENSE.txt"
cp "$REPO/NOTICES.txt" "$work/$top/NOTICES.txt"
cp -r "$REPO/licenses" "$work/$top/licenses"
cp -r "$REPO/video-presets" "$work/$top/video-presets"

rm -f "$OUT"
(cd "$work" && zip -qry "$OUT" "$top")
echo "wrote $OUT ($(du -h "$OUT" | cut -f1)); $("$LIPO" -archs "$app/MacOS/RogueSquadron64Recomp")"
