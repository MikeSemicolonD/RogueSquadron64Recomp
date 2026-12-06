#!/usr/bin/env bash
# Builds the host-side RT64 tools (file_to_c, spirv_cross_msl) that a macOS cross-build runs on the Linux host.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
OUT="${1:-$HOME/mac-host-tools}"
TOOLS="$REPO/lib/rt64/src/tools"

mkdir -p "$OUT"
cmake -S "$TOOLS/file_to_c" -B "$OUT/file_to_c" -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build "$OUT/file_to_c"

# spirv_cross_msl's CMakeLists forces its binary dir into the source tree; build it from a copy instead.
rm -rf "$OUT/spirv_cross_msl_src"
mkdir -p "$OUT/spirv_cross_msl_src/tools" "$OUT/spirv_cross_msl_src/contrib"
cp -r "$TOOLS/spirv_cross_msl" "$OUT/spirv_cross_msl_src/tools/"
ln -sfn "$REPO/lib/rt64/src/contrib/spirv-cross" "$OUT/spirv_cross_msl_src/contrib/spirv-cross"
cmake -S "$OUT/spirv_cross_msl_src/tools/spirv_cross_msl" -B "$OUT/spirv_cross_msl" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DSPIRV_CROSS_CLI=OFF -DSPIRV_CROSS_ENABLE_TESTS=OFF
cmake --build "$OUT/spirv_cross_msl"

# rcodesign signs the exe with its entitlements (sign_exe.cmake), as Linux has no codesign.
RCS_VER=0.29.0
case "$(uname -m)" in
    x86_64) RCS_ARCH=x86_64; RCS_SHA=dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002 ;;
    aarch64) RCS_ARCH=aarch64; RCS_SHA=4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f ;;
    *) echo "no rcodesign build for $(uname -m)" >&2; exit 1 ;;
esac
RCS_TAR="apple-codesign-$RCS_VER-$RCS_ARCH-unknown-linux-musl.tar.gz"
curl -fsSL -o "$OUT/$RCS_TAR" "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/$RCS_VER/$RCS_TAR"
echo "$RCS_SHA  $OUT/$RCS_TAR" | sha256sum -c --quiet
mkdir -p "$OUT/rcodesign"
tar xzf "$OUT/$RCS_TAR" -C "$OUT/rcodesign" --strip-components=1
rm "$OUT/$RCS_TAR"

echo "file_to_c:       $(find "$OUT/file_to_c" -name file_to_c -type f -perm -u+x | head -1)"
echo "spirv_cross_msl: $(find "$OUT/spirv_cross_msl_src" "$OUT/spirv_cross_msl" -name spirv_cross_msl -type f -perm -u+x | head -1)"
