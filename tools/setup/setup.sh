#!/usr/bin/env bash
# Builds the game from a clone of this repo: installs the packages (apt), fetches the submodules and the decomp, imports the ROM,
# generates the recompiled code and builds Release. Re-run it after a git pull; finished steps are redone or skipped as needed.
# On macOS it builds natively with the Xcode it finds (Xcode 13.2.1 on macOS 11 Big Sur); docs/guides/building-all-platforms.md lists what to install first.
#
# Usage: bash tools/setup/setup.sh [path/to/rom]
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DECOMP="$(dirname "$REPO")/rogue_squadron64"
PACKAGES=(build-essential cmake ninja-build git python3 zip libsdl2-dev libvulkan-dev libgtk-3-dev gcc-mips-linux-gnu binutils-mips-linux-gnu)
ROM_SHA1=ed42eed1ee2db646ff7ef94ba8c5421d164a4f0d

MACOS=0
[ "$(uname -s)" = Darwin ] && MACOS=1

# One compile job per 1.5 GB of RAM: the larger recompiled files need about 1 GB each, and a 2 GB Raspberry Pi freezes at nproc jobs.
if [ "$MACOS" = 1 ]; then
    JOBS=$(( $(sysctl -n hw.memsize) / 1536000000 ))
    CPUS="$(sysctl -n hw.ncpu)"
else
    JOBS=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo 2> /dev/null || echo 0) / 1500000 ))
    CPUS="$(nproc)"
fi

[ "$JOBS" -ge 1 ] || JOBS=1
[ "$JOBS" -le "$CPUS" ] || JOBS="$CPUS"

sha1() { if command -v sha1sum > /dev/null; then sha1sum; else shasum -a 1; fi; }

step() { printf '\n== %s\n' "$*"; }
fail() { printf '\nSetup stopped: %s\n' "$*" >&2; exit 1; }

cd "$REPO"

step "Checking packages"

MIPS_ARGS=()
MAC_ARGS=()
TOOL_ARGS=()

if [ "$MACOS" = 1 ]; then
    for c in cmake ninja git python3 curl; do
        command -v "$c" > /dev/null || fail "$c is not installed"
    done

    xcrun -sdk macosx metal --version > /dev/null 2>&1 || fail "Xcode's Metal compiler was not found; install the full Xcode (not only the Command Line Tools) and run: sudo xcode-select -s /Applications/Xcode.app"

    # No current MIPS GCC is packaged for macOS 11, so without one on PATH Ubuntu's runs in Docker.
    if ! command -v mips64-elf-gcc > /dev/null && ! command -v mips-linux-gnu-gcc > /dev/null; then
        docker info > /dev/null 2>&1 || fail "no MIPS GCC is installed and Docker is not running; start Docker Desktop and run this again"
        MIPS_ARGS=(-DMIPS_GCC="$REPO/tools/release/macos/docker-mips/mips-linux-gnu-gcc" -DMIPS_LD="$REPO/tools/release/macos/docker-mips/mips-linux-gnu-ld")
    fi

    ARCH="$(uname -m)"
    PRELUDE="$REPO/include/macos/macos_libcxx_prelude.h"
    TOOL_ARGS=(-G Ninja -DCMAKE_OSX_ARCHITECTURES="$ARCH" -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 -DCMAKE_CXX_FLAGS="-include $PRELUDE")
    MAC_ARGS=(-DCMAKE_OSX_ARCHITECTURES="$ARCH" -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 -DCMAKE_PREFIX_PATH="$REPO/build-deps/macos-$ARCH")
elif command -v dpkg-query > /dev/null; then
    missing=()

    # Ubuntu packages MIPS GCC only for x86-64 hosts; elsewhere (arm64) Clang compiles MIPS, named so it picks the target itself.
    if ! apt-cache show gcc-mips-linux-gnu > /dev/null 2>&1; then
        PACKAGES=("${PACKAGES[@]/gcc-mips-linux-gnu/clang}")
        MIPS_ARGS=(-DMIPS_GCC="$REPO/build-tools/mips-linux-gnu-clang" -DMIPS_LD=/usr/bin/mips-linux-gnu-ld)
    fi

    arch="$(dpkg --print-architecture)"

    # Multiarch systems list one line per installed architecture.
    for p in "${PACKAGES[@]}"; do
        dpkg-query -W -f='${Status} ${Architecture}\n' "$p" 2> /dev/null | grep -Eqx "install ok installed ($arch|all)" || missing+=("$p")
    done

    if [ ${#missing[@]} -gt 0 ]; then
        echo "Installing ${missing[*]} (needs your password)"
        sudo apt-get update && sudo apt-get install -y "${missing[@]}" || fail "could not install ${missing[*]}"
    fi
else
    for c in cmake ninja git python3 c++; do
        command -v "$c" > /dev/null || fail "$c is not installed"
    done

    command -v mips-linux-gnu-gcc > /dev/null || command -v mips64-elf-gcc > /dev/null || fail "no MIPS GCC (mips-linux-gnu-gcc or mips64-elf-gcc) is installed"
    echo "Not an apt system: the SDL2, Vulkan and GTK 3 development packages must be installed too."
fi

python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' || fail "Python 3.11 or newer is needed"

step "Fetching submodules"
git submodule update --init --recursive || fail "a submodule could not be fetched; try again later, or report it on GitHub"

if [ "$MACOS" = 1 ]; then
    step "Applying the Xcode 13 fixes to N64ModernRuntime"
    patch_file="$REPO/tools/release/macos/patches/N64ModernRuntime-xcode13.patch"

    if ! git -C lib/N64ModernRuntime apply --reverse --check "$patch_file" 2> /dev/null; then

        # An earlier version of the patch may be applied: put the files it touches back to the submodule's commit first.
        if ! git -C lib/N64ModernRuntime apply --check "$patch_file" 2> /dev/null; then
            patched_files=()

            while IFS=$'\t' read -r _ _ f; do
                patched_files+=("$f")
            done < <(git -C lib/N64ModernRuntime apply --numstat "$patch_file")

            echo "Restoring ${patched_files[*]} in lib/N64ModernRuntime before patching"
            git -C lib/N64ModernRuntime checkout -- "${patched_files[@]}"
        fi

        git -C lib/N64ModernRuntime apply "$patch_file" || fail "the Xcode 13 patch no longer applies to lib/N64ModernRuntime"
    fi

    step "Building SDL2"
    sdl_ver=2.32.10
    sdl_prefix="$REPO/build-deps/macos-$ARCH"

    if [ ! -f "$sdl_prefix/lib/cmake/SDL2/SDL2Config.cmake" ]; then
        mkdir -p "$REPO/build-deps/src"
        [ -d "$REPO/build-deps/src/SDL2-$sdl_ver" ] || curl -fsSL "https://github.com/libsdl-org/SDL/releases/download/release-$sdl_ver/SDL2-$sdl_ver.tar.gz" | tar xz -C "$REPO/build-deps/src" || fail "could not download SDL2"
        cmake -S "$REPO/build-deps/src/SDL2-$sdl_ver" -B "$REPO/build-deps/sdl-$ARCH" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$sdl_prefix" \
            -DCMAKE_OSX_ARCHITECTURES="$ARCH" -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 -DSDL_SHARED=ON -DSDL_STATIC=OFF -DSDL_TEST=OFF || fail "configuring SDL2 failed"
        cmake --build "$REPO/build-deps/sdl-$ARCH" -j"$JOBS" && cmake --install "$REPO/build-deps/sdl-$ARCH" || fail "building SDL2 failed"
    fi
fi

step "Fetching the decomp"

if [ ! -d "$DECOMP/.git" ]; then
    git clone https://github.com/MikeSemicolonD/rogue_squadron64.git "$DECOMP" || fail "could not clone the decomp into $DECOMP"
fi

step "Importing the ROM"

if [ ! -f rogue_squadron.z64 ] || [ "$(sha1 < "$DECOMP/rogue_squadron.z64" 2> /dev/null | cut -d' ' -f1)" != "$ROM_SHA1" ]; then
    rom="${1:-}"

    if [ -z "$rom" ]; then
        read -r -p "Path to your Star Wars: Rogue Squadron ROM (USA 1.0; .z64, .v64 or .n64): " rom
    fi

    python3 -I tools/setup/import_rom.py "$rom" || fail "the ROM was not imported"
fi

step "Building the game ELF"
python3 tools/re/make_elf_from_syms.py || fail "make_elf_from_syms.py failed"

step "Building N64Recomp, RSPRecomp and RecompModTool"
cmake -S lib/N64ModernRuntime/N64Recomp -B build-tools -DCMAKE_BUILD_TYPE=Release ${TOOL_ARGS[@]+"${TOOL_ARGS[@]}"} || fail "configuring the tools failed"
cmake --build build-tools --target N64RecompCLI RSPRecomp RecompModTool -j"$JOBS" || fail "building the tools failed"

if [ ${#MIPS_ARGS[@]} -gt 0 ]; then
    ln -sf "$(command -v clang)" build-tools/mips-linux-gnu-clang
fi

step "Recompiling the game code"
build-tools/N64Recomp rogue_squadron.toml || fail "N64Recomp failed"

# The build fixes these up in place, so they are only generated once.
if [ ! -f build/factor5_ucode/musyx_audio_recompiled.c ]; then
    build-tools/RSPRecomp rsp/factor5_boot_rsp.toml || fail "RSPRecomp failed on the boot microcode"
    build-tools/RSPRecomp rsp/musyx_rsp.toml || fail "RSPRecomp failed on the audio microcode"
fi

step "Building the code mods"
cmake -DPLATFORM=desktop -DRECOMP_MOD_TOOL="$REPO/build-tools/RecompModTool" ${MIPS_ARGS[@]+"${MIPS_ARGS[@]}"} -P tools/mods/build_code_mods.cmake || fail "building the code mods failed"

step "Building the game (Release)"

if [ -f build/CMakeCache.txt ] && ! grep -qx 'CMAKE_GENERATOR:INTERNAL=Ninja Multi-Config' build/CMakeCache.txt; then
    echo "build/ was configured with another generator; reconfiguring it with Ninja Multi-Config"
    rm -rf build/CMakeCache.txt build/CMakeFiles
fi

cmake -B build -G "Ninja Multi-Config" -DN64RECOMP_EXE="$REPO/build-tools/N64Recomp" ${MIPS_ARGS[@]+"${MIPS_ARGS[@]}"} ${MAC_ARGS[@]+"${MAC_ARGS[@]}"} || fail "configuring the game failed"
cmake --build build --config Release --target RogueSquadron64Recomp -j"$JOBS" || fail "building the game failed"
cp rogue_squadron.z64 build/Release/

step "Done"
echo "Play with:  cd \"$REPO/build/Release\" && ./RogueSquadron64Recomp"
