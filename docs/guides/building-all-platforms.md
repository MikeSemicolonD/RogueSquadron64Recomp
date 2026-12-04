# Building every platform

What each release target needs installed, and how it is built. Two hosts cover everything: **Windows** (Windows builds, Android) and **Ubuntu 24.04**, native or WSL2 (every Linux build). `tools/release/bundle-release.ps1` (VS Code task **Package: Release bundle**) drives both from Windows and writes the packages to `build/packages/<version>/` (the VS Code task asks for a folder, default your Desktop).

All targets compile the same generated game code, so every host needs the shared inputs first.

## Targets

| Package | Host | Script / task | Status |
| --- | --- | --- | --- |
| `RogueSquadron64Recomp-windows-x64-<ver>.zip` | Windows | `bundle-release.ps1 -Only windows-x64` | Release CI |
| `RogueSquadron64Recomp-windows-x86-<ver>.zip` | Windows | `bundle-release.ps1 -Only windows-x86` | Release CI; replay-verified |
| `RogueSquadron64Recomp-android-arm64-<ver>.apk` | Windows | `bundle-release.ps1 -Only android` | Device-tested |
| `RogueSquadron64Recomp-linux-x64-<ver>.tar.xz` + `.AppImage` + `.flatpak` | Ubuntu | `bundle-release.ps1 -Only linux-x64` | Release CI (tarball); Flatpak boots to the menus |
| `RogueSquadron64Recomp-linux-arm64-<ver>.tar.xz` + `.AppImage` + `.flatpak` | Ubuntu | `tools/release/linux/cross-build.sh arm64` | Runs on a Raspberry Pi 4 (Ubuntu 26.04) |
| `RogueSquadron64Recomp-linux-armhf-<ver>.tar.xz` + `.AppImage` | Ubuntu | `tools/release/linux/cross-build.sh armhf` | Runs on a Raspberry Pi 4 (32-bit libraries on Ubuntu 26.04 arm64) |
| `RogueSquadron64Recomp-linux-i386-<ver>.tar.xz` + `.AppImage` | Ubuntu | `tools/release/linux/cross-build.sh i386` | Runs to the menus on an x64 PC (WSL, 32-bit libraries, software Vulkan); untested with a GPU driver |

Windows ARM is not built: Windows on ARM runs the x64 build under emulation. Flatpak only exists for x86_64 and aarch64 (the Flathub runtimes have no 32-bit builds).

`LiveRecompDiffTest` (in the N64Recomp tree) runs every instruction LiveRecomp handles with random inputs and prints a hash per case; build it per architecture (under qemu for the cross targets) and diff the outputs against x64. x86 and i386 match x64 exactly; arm64 and armhf match each other and differ from x86 only in `sqrt` and `trunc.w` of NaN or out-of-range values, which is ARM's float hardware.

## Shared inputs (every host)

| What | Why |
| --- | --- |
| Git with submodules (`git clone --recurse-submodules`) | `lib/` forks, `syms/` |
| `rogue_squadron.z64` (USA v1.0) and the [rogue_squadron64](https://github.com/MikeSemicolonD/rogue_squadron64) decomp next to the repo | `regen_funcs` reads the decomp ELF; the generated `RecompiledFuncs/` is never committed |
| Python 3.11+ | Producing the decomp ELF, `ci/stage_inputs.py`, validation tools (not used by the build itself) |
| A MIPS GCC: `mips64-elf-gcc` on Windows ([gcc-toolchain-mips64](https://github.com/n64-tools/gcc-toolchain-mips64/releases)), `gcc-mips-linux-gnu` on Ubuntu | Patches ELF (`patches/`) and `.nrm` code mods |
| Steamworks SDK in `lib/steamworks/sdk` (optional) | The `steam-relay` mod; skipped with a warning without it |
| Discord Social SDK 1.10+ `discord_partner_sdk.aar` in `android/app/libs/` (optional, from the Discord developer portal) | Discord status on Android and its `discord-status` mod in the APK; desktop needs nothing |

## Windows host

| Install | Used by |
| --- | --- |
| Visual Studio 2022 with **Desktop development with C++**, **C++ Clang Compiler for Windows** and **MSBuild support for LLVM (clang-cl)** | Windows x64 and x86 (`-T ClangCL`) |
| CMake 3.20+ | All |
| Android Studio (SDK, bundled JDK 17 or newer, `adb`) with **NDK 29.0.14206865**; compile/target SDK 34, min SDK 28 | Android. Gradle 9.6 (Android Gradle Plugin 9.4.1) fetches SDL 2.32.10 and its own CMake |
| WSL2 with Ubuntu-24.04 | Linux targets from `bundle-release.ps1` |

Downloaded at configure time (no install): SDL2 2.30.3 VC zip (x64 and x86 libs), and Microsoft's DXC v1.9.2609 zip (shader compiler and its runtime DLLs).

D3D11 shader cache: Windows packages carry `d3d11_shader_cache/`, built by `RogueSquadron64Recomp.exe --precompile-d3d11-shaders tools/d3d11/shader_combos.txt` (no ROM; `PLUME_D3D11_SHADER_CACHE` sets the output folder; WARP is used without a GPU). It compiles the list twice into the same folder, for feature level 11 (shader model 5) and feature level 10 (shader model 4, plus the raw-TMEM variant of each textured combination), about 5 minutes and 4 MB. Release CI and `tools/release/bundle-release.ps1` run it. The list was collected by playing the mission recordings, the other levels, the demos and the cutscenes on D3D11 and D3D10; to extend it, merge new lines from a play session's `d3d11_shader_cache/rt64_combos.txt`.

Configure once per architecture: `cmake -B build -T ClangCL` (x64), `cmake -B build-x86 -A Win32 -T ClangCL` (x86). Android reuses `RecompiledFuncs/`, `src/game/state_table.inl` and `build/factor5_ucode/*.c` from a Windows Debug build.

## Ubuntu 24.04 host (native or WSL2)

### Linux x64

```sh
sudo apt install build-essential cmake ninja-build git curl libsdl2-dev libvulkan-dev libgtk-3-dev gcc-mips-linux-gnu binutils-mips-linux-gnu
```

Keep build trees on the Linux filesystem (`~/rs64-build`, `~/rs64-build-release`), not under `/mnt`. The Debug tree also provides the host `N64Recomp` and `RecompModTool` that the cross builds below reuse.

### Linux arm64 (cross)

Adds arm64 packages from `ports.ubuntu.com` beside the amd64 ones (about 300 packages, mostly arm64 copies of GTK, SDL and Mesa):

```sh
sudo dpkg --add-architecture arm64
sudo sed -i 's/^Types: deb$/Types: deb\nArchitectures: amd64/' /etc/apt/sources.list.d/ubuntu.sources
sudo tee /etc/apt/sources.list.d/arm64-ports.sources > /dev/null <<'EOF'
Types: deb
URIs: http://ports.ubuntu.com/ubuntu-ports
Suites: noble noble-updates noble-security
Components: main universe
Architectures: arm64
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
sudo apt update
sudo apt -o Dpkg::Options::="--force-overwrite" install g++-aarch64-linux-gnu binutils-aarch64-linux-gnu qemu-user \
    libsdl2-dev:arm64 libvulkan-dev:arm64 libgtk-3-dev:arm64
```

- `--force-overwrite`: Ubuntu's `libpango1.0-dev` ships an arch-specific `Pango-1.0.gir`, so the amd64 and arm64 copies clash. The build never reads it.
- The installs bring 30-odd amd64 updates with them (systemd, udev): multiarch keeps every architecture's copy of a library at the same version.
- `qemu-user` runs the arm64 build-time tools (state table, ucode fixup); `tools/release/linux/cross-build.sh` builds a host `file_to_c` into `~/rs64-host-tools` on first use.
- Undo: delete `arm64-ports.sources`, drop the `Architectures: amd64` lines, `sudo apt remove '*:arm64'`.

### Linux armhf and i386 (cross)

After the arm64 setup, armhf comes from the same ports mirror and i386 from the regular Ubuntu mirror (Ubuntu still publishes i386 libraries for Steam and Wine):

```sh
sudo dpkg --add-architecture armhf
sudo dpkg --add-architecture i386
sudo sed -i 's/^Architectures: amd64$/Architectures: amd64 i386/' /etc/apt/sources.list.d/ubuntu.sources
sudo sed -i 's/^Architectures: arm64$/Architectures: arm64 armhf/' /etc/apt/sources.list.d/arm64-ports.sources
sudo apt update
sudo apt -o Dpkg::Options::="--force-overwrite" install \
    g++-arm-linux-gnueabihf binutils-arm-linux-gnueabihf libsdl2-dev:armhf libvulkan-dev:armhf libgtk-3-dev:armhf \
    g++-i686-linux-gnu binutils-i686-linux-gnu libsdl2-dev:i386 libvulkan-dev:i386 libgtk-3-dev:i386
```

- armhf builds in ARM mode (not Thumb) with NEON (`tools/release/linux/arm-linux-gnueabihf.cmake`): librecomp's patch trampolines need plain function addresses, and the RSP vector code goes through sse2neon. That needs ARMv7 with NEON, i.e. a Raspberry Pi 2 or newer.
- i386 builds with `-msse4.1 -mfpmath=sse` (`tools/release/linux/i686-linux-gnu.cmake`): x87 math would round differently from every other build.

### AppImage

Nothing to install on the build host: `tools/release/linux/make-appimage.sh` downloads appimagetool 1.9.1 and the type-2 runtime 20251108 into `~/.cache/rs64-appimage`. On WSL it runs them with `APPIMAGE_EXTRACT_AND_RUN=1` (no FUSE). Players need `libfuse2t64` (or the same variable) to run it.

### Flatpak

```sh
sudo apt install flatpak flatpak-builder
```

`tools/release/linux/make-flatpak.sh` adds Flathub for the current user and installs `org.freedesktop.Platform` and `org.freedesktop.Sdk` 26.08 for the target architecture on first use, a few hundred MB each. aarch64 bundles also need `sudo apt install qemu-user-static`: its emulator registrations carry the `F` (fix-binary) flag, without which the arm64 SDK's `/bin/sh` can't start inside Flatpak's sandbox (`bwrap: execvp /bin/sh: No such file or directory`).

## macOS host (native, Intel on macOS 11 Big Sur)

Written for the oldest Mac the game supports: Intel, macOS 11 Big Sur, where Xcode 13.2.1 is the newest Xcode. Not yet run end to end on a Mac.

| Install | Why |
| --- | --- |
| Full **Xcode 13.2.1** (not only the Command Line Tools), selected with `sudo xcode-select -s /Applications/Xcode.app` | Its `metal` compiles the Metal shaders; `xcrun -sdk macosx metal --version` must print a version |
| CMake, Ninja and Python 3.11+ (the python.org universal2 installer) | Big Sur's own Python is too old for `make_elf_from_syms.py` |
| Docker Desktop, running (on Big Sur, an older release that lists macOS 11) | MIPS GCC for the patches ELF and code mods. Without `mips64-elf-gcc` or `mips-linux-gnu-gcc` on `PATH`, `tools/release/macos/docker-mips/` runs Ubuntu 24.04's `mips-linux-gnu-gcc` and `ld` in a container, built on first use. MacPorts' `mips-elf-gcc` is GCC 3.4.6 and failed to build on Big Sur with Xcode 13.2.1. Through the wrapper, `patches.elf` came out byte-identical to a native Ubuntu build |

Then `bash tools/setup/setup.sh path/to/rom.z64`. On macOS it also applies `tools/release/macos/patches/N64ModernRuntime-xcode13.patch` to `lib/N64ModernRuntime` (skipped when already applied), and builds SDL 2.32.10 into `build-deps/`. Play from `build/Release`, or package it: `bash tools/release/macos/package.sh dist/RogueSquadron64Recomp-macos.zip build/Release` writes a zip holding a `RogueSquadron64Recomp.app` for this Mac's architecture, with SDL beside the exe (the script points the exe at it with `install_name_tool` and signs both again ad hoc). Tested on an Intel Mac with macOS 11.7: it opens, asks for the ROM on first launch and plays with the N64-shaped pad. On a first launch (no save) the game does not let the intros be skipped, so the pad seems dead until they end.

What is different on macOS. All of it is only compiled for Apple targets, so the cross-build gets it too:

| Change | Where | Why | Turn it off |
| --- | --- | --- | --- |
| Standard headers are pre-included in every C++ file | `include/macos/macos_libcxx_prelude.h`, `CMakeLists.txt` | Xcode 13's libc++ includes fewer headers indirectly; RT64 (`std::acos` in `rt64_rigid_body.cpp`) and N64Recomp rely on them | — |
| `<cuchar>` only where it exists, and `string_view` built from pointer and length instead of an iterator pair, `path::string()` instead of `u8string()` | `N64ModernRuntime-xcode13.patch` | Xcode 13's libc++ has no `<cuchar>`, no iterator-pair `string_view` constructor, and no `char8_t` overloads in toml++'s `parse_file` | — |
| The game-start wait in `librecomp/src/recomp.cpp` uses a mutex and condition variable instead of `std::atomic::wait` / `notify_all` | `N64ModernRuntime-xcode13.patch` | Xcode 13's libc++ marks them unavailable whatever the deployment target (the same change Beetle Adventure Racing needed) | — |
| Code mods patch recompiled functions after `mach_vm_protect` with `VM_PROT_COPY` instead of `mprotect` | `N64ModernRuntime-xcode13.patch` (`librecomp/src/mods.cpp`) | The executable's `__TEXT` has a maximum protection of r-x on macOS, so `mprotect` to read-write failed silently and the first patch write crashed with `KERN_PROTECTION_FAILURE` in `resolve_code_dependencies` while loading mods (seen on the Intel Big Sur Mac) | — |
| `jsNum` formats with the shortest exact `%g` instead of floating-point `std::to_chars` | `src/game/mod_content/stock_rules.h` | `std::to_chars(double)` needs macOS 13.3. Over 2 million random non-integers the two gave the same text except one-digit values such as `0.0005`, which stay fixed-point, as JavaScript writes them | — |
| 30 fixes to plume's Metal backend (and one clear trace) and one to RT64's raster shader, compiled from build-tree copies | `tools/release/macos/macos-rt64-patches.cmake`, `include/macos/plume_depth_debug.h` | Patch 1 is the crash in the 1.0.1 release on macOS 11 (`-[MTLIGSampler gpuResourceID]: unrecognized selector`, an API from macOS 13). The rest are from the Tetrisphere and Beetle Adventure Racing ports on an Intel Mac with this same `plume_metal.cpp`: lost depth testing, clear-only passes the Intel driver skips, Metal objects released once too often (crashes at quit), descriptor writes after a window resize going into the wrong set | `RT64_NO_DUAL_SOURCE_WORKAROUND=1`, `PLUME_NO_EMPTY_CLEAR_WORKAROUND=1`; `PLUME_DEBUG_CLEARS=1` prints each colour clear and each render pass's colour load action; `PLUME_CAPTURE_AT=<seconds> MTL_CAPTURE_ENABLED=1` saves a few frames as an Xcode GPU trace (`rs64_frame.gputrace`) where Metal allows it (on macOS 11 with Iris Plus it reports trace files unsupported for the bare executable, and under Xcode with GPU Frame Capture on, both a device and a queue capture fail with `Unsupported API usage`; Xcode's own capture button says the Metal counters API, which plume uses for timestamps, blocks capturing; `PLUME_NO_COUNTERS=1` turns plume's use off and logs `plume: Metal counters off`, yet Xcode's button still reports the same block, so on that Mac no capture route works); the file lists the depth probes |
| RT64 "idle work" defaults to off on Intel Macs | `src/video/rt64_render_context.cpp` | The Intel driver crashed inside that background dispatch in the other ports | `"idleWorkActive": true` under `advanced` in `roguesq_video.json` |
| The ImGui panels (controls rebinding window, mods list, notices, FPS counter, shader-compile indicator) are off | `src/main/main.cpp` | RT64's inspector has no Metal ImGui backend, so its frame crashed in `ImGui::NewFrame` (null font texture) on the first graphics task. The developer inspector (F1, developer mode) would crash the same way | Not yet: needs a Metal backend in `lib/rt64/src/gui/rt64_inspector.cpp` |
| SDL's HIDAPI controller drivers are off | `src/main/main.cpp` | In the Tetrisphere port on an Intel Mac, a generic USB pad made macOS write past SDL's HIDAPI report buffer and crash at random. macOS's own controller support does not. Inference: DualSense and DualShock 4 rumble, which SDL sends through HIDAPI, may be lost | `SDL_JOYSTICK_HIDAPI=1` |
| SDL loads SDL_GameControllerDB (commit `c1d5289a`, 2026-10-02, sha256 `e6061346…ad18f`), copied beside the executable and into the app's `Resources` | `tools/release/macos/controllers/gamecontrollerdb.txt`, `src/main/main.cpp`, `CMakeLists.txt`, `tools/release/macos/package.sh` | Without it, the N64-shaped "Generic USB Joystick" was not a game controller in the first Mac run (`[input] ... axes=5 buttons=12 hats=1 ... PC-style defaults bound`), so it got the raw-joystick layout instead of the gamepad one. The same pad works as a gamepad in the Beetle Adventure Racing port, which loads this same file | `SDL_GAMECONTROLLERCONFIG_FILE` |
| An N64-shaped DragonRise pad (0079:0006, "Generic USB Joystick") opens as a raw joystick with each button on its N64 namesake | `src/input/input_bindings.cpp`, `src/input/input_host.cpp` | The controller database matched it to the PS-style "Marvo GT-004", which shares the chip, so through the shared gamepad layout its buttons landed on the wrong N64 buttons, and the menus' fixed pad A/B could not agree with a layout that fixes gameplay. The raw button numbers (A 6, B 8, Z 7, Start 9, L 4, R 5, C-Up 0, C-Down 2, C-Left 3, C-Right 1) come from the Blocksphere port's mapping of the same pad. Not limited to macOS. Inference: other DragonRise pads with that name and ID (PS-style ones too) get this layout as well, so it applies only when a pad is first seen and can be rebound | rebind in the Controls screen |
| `poll_input` takes events with `SDL_PeepEvents` instead of pumping them with `SDL_PollEvent`, and fullscreen changes are applied from `update_gfx` | `src/input/input_host.cpp`, `src/main/main.cpp` | `poll_input` runs on the game's controller thread (`siServiceThread`, from `osContStartReadData`), and Cocoa only allows the event pump and window changes on the main thread. On the first run that got past the ImGui crash, the thread died with `[Thread] UNKNOWN EXCEPTION on thread id=0 entry=0x80002E10` and the window stayed black. Inference: that was Cocoa's `NSInternalInconsistencyException` from `nextEventMatchingMask`, which `catch (...)` catches. Not yet confirmed by a run. `SDL_StartTextInput` (typing in the co-op lobby) still runs off the main thread | — |

The libc++ changes were found by building on the Mac, and by compiling every hand-written C++ file in the tree with clang against LLVM 12's libc++ headers, with `_LIBCPP_AVAILABILITY_SYNC` marked unavailable and toml++'s `TOML_INT_CHARCONV` / `TOML_FLOAT_CHARCONV` at 0 as on Apple. That check reproduces the two errors Xcode 13 gave and passes with the fixes. LLVM 13's headers missed the `<charconv>` one. Objective-C++ and Metal sources are not covered by it.

Open on macOS (the flight part is fixed, see the end of this paragraph): in flight, black patches with stepped edges sit where distant land meets the sky, and the snow level's sky is black. In flight the black starts at a level line across the screen, where the sky stops; below it the far terrain's fog-clip fade (meant to show the sky behind it) shows the mission's black fill (`0x00010001`) instead. Ruled out on the Mac, none of which changed the black: `RT64_NO_DUAL_SOURCE_WORKAROUND=1`, `PLUME_NO_EMPTY_CLEAR_WORKAROUND=1`, `PLUME_DEPTH_ALWAYS=1` (the black is drawn over, not depth-rejected), `PLUME_SKIP_DEPTH_DRAWS=1`, `ROGUESQ_MSAA=1`, `ROGUESQ_RES_SCALE=1` (the steps scale with the render resolution), `ROGUESQ_F5_DOME_NEAR_DROP=0`, `ROGUESQ_F5_PRIM_FLATTEN=0`, `ROGUESQ_SKIP_NATIVE_RENDER=1` (the Windows default), `ROGUESQ_SKIP_COLOR_READBACK=1`, `ROGUESQ_UMA_UPLOADS=0`, and making the window's `CAMetalLayer` opaque. The boot logo shows as the N logo's white square on black; other emulators show it, and the LucasArts logo after it, on full white. A refuted lead: `ROGUESQ_LOG_FILL=1` shows a whole-target fill of `0xFFFCFFFC` during the logo, and `PLUME_DEBUG_CLEARS=1` shows it reaching a Metal clear pass, but `ROGUESQ_LOG_VI=1 ROGUESQ_LOG_VI_CHANGES=1` shows that fill goes to `0x76A000`, the 600 KB ending at 8 MB that is never scanned out; `0xFFFC` is the N64 maximum-depth value, so it is the depth-buffer clear, not a white background. The logo itself is scanned out of `0x62B800` / `0x695C00` (640x336), inside the black-filled `0x5D4000` / `0x66A000`. `ROGUESQ_LOG_TRANSITION=1` shows those buffers presented from RT64's own target (`black=0`, so the transition blank is not what blacks them) while their RDRAM holds black (`white=0/768`). An earlier inference, that the white came from an RDP draw that RT64 renders differently on Metal, is refuted: `ROGUESQ_NO_FULLSCREEN_FILLRECT=1` leaves stale memory everywhere around the logo, so nothing else is drawn there and the white on hardware has to be the fill's own colour. `ROGUESQ_UBERSHADER=0`, `ROGUESQ_VI_FOLLOW_DRAW=0`, `ROGUESQ_FB_COPY_GPU=0`, `ROGUESQ_FB_GUARDS=0` and `ROGUESQ_F5_NOFILLERGUARD=1` left the logo on black. In a mission the black turns to the right colour the moment the end-of-stage fade starts (seen in motion, not captured). The flight black was the `setActiveRenderListPtr` hook, which replaced the camera's clear list with a whole-screen clear in black: with the hook off, a play-through on the Mac showed the fog and the distance right, with one brief flicker to black in the distance in one level, "Search for the Nonnah", during a hard turn (it fits the fast-roll strip the hook was added for; too brief to capture). The hook is now off unless `ROGUESQ_WHOLE_SCREEN_CLEAR=1` is set. This is not Mac-specific. The boot logo stays on black with the hook off, so its fill comes from another path, still open.

Open on macOS: one crash, seen once on the level select screen (Intel Iris Plus, macOS 11.7). The `RT64 Present` thread faulted in the Intel driver (`IGRenderStateBindless::generateFixedBindlessHeap`, a `memmove` reading past the end of a malloc region) while drawing the quad clear from `MetalCommandList::handlePendingClears`; at the same moment the `Gfx Thread` was creating a render encoder in the same driver, also from `handlePendingClears` (during `NativeTarget::copyFromRAM`). Inference, not confirmed: a race inside the driver between two threads encoding at once, since plume's own clear pipeline cache is locked. Not reproduced yet.

## Browser (Windows host, untested)

Plays with WebGPU graphics and sound in Chrome or Edge; data-only mods ship with it; code mods, co-op and ray tracing are still to come. It reuses `src/game/state_table.inl`, `build/factor5_ucode/*.c` and the host tools from a Windows Release build, and compiles `RecompiledFuncsWeb/` (the co-op relocation recompiled in), which the Windows build makes with `cmake --build build --config Debug --target regen_funcs_web`.

Install [emsdk](https://github.com/emscripten-core/emsdk) and activate Emscripten 6.0.13 (`emsdk install 6.0.13`, `emsdk activate 6.0.13`), then from an `emsdk_env` shell:

```bat
emcmake cmake -S . -B build-web -G Ninja -DCMAKE_BUILD_TYPE=Release -DRT64_HOST_FILE_TO_C=build/Release/file_to_c.exe -DN64RECOMP_EXE=build/Release/N64Recomp.exe -DRECOMP_MOD_TOOL=build/Release/RecompModTool.exe -DMIPS_TOOLCHAIN_DIR=<mips toolchain>
cmake --build build-web --target RogueSquadron64Recomp
```

`build-web/` then holds the page (`index.html`), so serve that folder over HTTPS or `localhost` and open it in Chrome or Edge. The `-DRS64_DAWN_DIR=<Dawn release package>` option on the Windows build adds `rs64_web_shaders`, which converts the renderer's shaders to WGSL.

## What players need

| Platform | Requirement |
| --- | --- |
| Windows x64 / x86 | Windows 10+, SSE4.1 CPU, GPU with a D3D12, Vulkan or D3D11 driver (x86: 32-bit driver) |
| Linux x64 / arm64 | glibc 2.38+ (Ubuntu 24.04, Raspberry Pi OS Trixie; not Bookworm), a Vulkan driver (Mesa `v3dv` on a Raspberry Pi) |
| Linux armhf | As above, on a 32-bit OS; ARMv7 with NEON (Raspberry Pi 2 or newer) |
| Linux i386 | As above; SSE4.1 CPU |
| Flatpak | Flatpak with Flathub; the runtime installs with the bundle |
| Android | Android 9+, arm64, Vulkan 1.1 (expected on phones launched with Android 10; optional on Android 9, untested there) |
| macOS arm64 | macOS 11+ on Apple Silicon (untested) |
| macOS x86_64 | macOS 11+ on an Intel Mac (every Mac that runs macOS 11 has a Metal GPU and an SSE4.1 CPU; untested) |

The Linux tarball and AppImage bundle the game's own libraries (SDL2, GTK and their dependencies) but take glibc, `libstdc++` and everything GPU drivers load into the process (Vulkan, Wayland, X11/xcb, `libdrm`, `libz`, fonts) from the host: a bundled older copy would shadow the host's and the drivers would fail to load. The Flatpak also drops every library the runtime provides.

The AppImage keeps saves, configs and mods in a `RogueSquadron64Recomp-data` folder next to it if you create one, otherwise in `~/.local/share/RogueSquadron64Recomp` (`RS64_DATA_DIR` overrides both), and links a `rogue_squadron.z64` placed next to the AppImage on first launch. The Flatpak (`io.github.MikeSemicolonD.RogueSquadron64Recomp`) uses `~/.var/app/io.github.MikeSemicolonD.RogueSquadron64Recomp/data`; copy the ROM there before the first launch.

The macOS zip holds one universal `RogueSquadron64Recomp.app` for both Mac architectures. It isn't notarized: clear the download quarantine once with `xattr -dr com.apple.quarantine RogueSquadron64Recomp.app`, then open it. It keeps saves, configs and mods in `~/Library/Application Support/RogueSquadron64Recomp` and asks for the ROM on first launch.

**Raspberry Pi** (and other slow Linux GPUs): on a Pi the game starts at the N64's native resolution and with `"framebufferWriteback": false` in `roguesq_video.json`, which skips copying each rendered frame back to the emulated RAM (the game never reads it) and raises the frame rate there by about half. It also starts with `"legacyTerrain": true`, the game's own terrain, which runs faster on a Pi than the whole-map terrain renderer and draws the ground there without blocky patches. A `roguesq_video.json` from an older version keeps its own setting, so add that line by hand. Setting it to `false` can help any GPU-limited machine. Resolution matters most: on a Pi 4 at a 1080p window, Auto resolution costs about three times the GPU time of 1x, so keep Resolution at 1x unless the GPU has headroom. The first runs compile shaders in the background ("Compiling shaders" panel); later runs reuse them.

**Fullscreen** (DISPLAY SETTINGS, Alt+Enter, or `"fullscreen": true` in `roguesq_video.json`) is borderless: a window covering the screen at the desktop's resolution and refresh rate, with no display mode change, so switching away is instant. There is no exclusive fullscreen mode.

**Video presets:** [video-presets/](../../video-presets/README.md) holds ready-made display settings from low to ultra, plus original and vr. Launch with `--preset <name>` to use one without replacing your own `roguesq_video.json`.

**VR headsets** (Windows, a build with VR): `--vr` or `--preset vr` uses the system's active OpenXR runtime, chosen in the Meta Horizon app or in SteamVR under Settings > OpenXR. To use another runtime for one launch, set `XR_RUNTIME_JSON` to its manifest, such as `C:\Program Files (x86)\Steam\steamapps\common\SteamVR\steamxr_win64.json`.

- **Quest** (Link or Air Link): the Meta Horizon Link runtime. Tested on a Quest 2.
- **SteamVR headsets** (Vive, Index; untested): with the Meta Horizon app installed, SteamVR loads its oculus drivers and starts Horizon Link instead of finding the headset. With SteamVR closed, add `"driver_oculus" : { "enable" : false }` and `"driver_oculus_legacy" : { "enable" : false }` to `C:\Program Files (x86)\Steam\config\steamvr.vrsettings`. With a Vive Wireless Adapter, start the VIVE Wireless app and connect the headset before SteamVR. The controllers are drawn as simple stand-ins, since SteamVR doesn't supply controller models.
- **Index and Vive controllers**: Index's left A/B act as X/Y and pressing the left trackpad is Menu. On Vive wands the left trackpad steers, the right trackpad click is A, the right menu button is B, the left trackpad click is X, the left menu button is Menu and the right trackpad sets your size, and the stick clicks have no button.

**No monitor attached** (a headless Pi): the desktop then shows one frame a second and the game stalls with it. Set `"vsync": false` in `roguesq_video.json` to run at full speed.

**Android** (and other phone GPUs): MSAA 8X and SSAA 4X are can be heavy for mobile devices, dropping the game below 30 fps. Use a lower setting or FXAA.

**Touchscreens** (Windows, Linux): set `"enabled": true` in `roguesq_touch.json` (written next to the saves on first launch) to get the Android touch controls. The mouse pointer then acts as a finger and its game bindings are off, since many desktops deliver touches as mouse input (Raspberry Pi OS does for every touchscreen).

**Controller settings** live in `roguesq_input.json` (written next to the saves on first launch). Rebind in-game under OPTIONS > CONTROLLER SETTINGS; the other keys:

| Key | Default | Meaning |
| --- | --- | --- |
| `keyboard_enabled` | `true` | Read the keyboard |
| `joystick_enabled` | `true` | Read joysticks and HOTAS |
| `stick_range` | `80` | N64 stick value at full deflection |
| `pad_deadzone` | `0.15` | Gamepad stick deadzone (0-1) |
| `throttle_cruise` | `0.5` | Throttle position for cruise speed (0-1) |
| `trigger_resistance` | `0.25` | DualSense adaptive trigger strength (0-1); `0` turns it off |
| `mouse` | | `sensitivity`, `smoothing`, `curve`, `invert_x`, `invert_y` |
| `rumble` | | `enabled`, `strength`, `scale_hits_by_damage`, `sustain_death_spiral`, and per-effect on/off under `effects` |
| `lightbar` | | `enabled`, `health`, `hit_flash` (DualSense / DualShock 4) |
| `hotkeys` | | `enabled` (`false` leaves the function keys to your game bindings; `--hotkeys` / `--no-hotkeys` sets it for one run) and the key for each shortcut by SDL key name, `""` to unbind one: `inspector`, `ray_tracing`, `view_rdram`, `texture_packs`, `profiler`, `controls`, `fps`, `vr_look`, `rt_debug_view`, `pause`, `step`, `dump` (F1 to F12) |
| `joysticks` | | One entry per joystick: `guid`, `name`, `deadzone`, `invert_axes` (bit n flips axis n) |
| `binds` | | N64 input name to a list of sources, below |

`binds` keys are the N64 inputs (`A`, `B`, `Z`, `Start`, `LTrig`, `RTrig`, `CUp`/`CDown`/`CLeft`/`CRight`, `DpadUp`..., `StickUp`/`StickDown`/`StickLeft`/`StickRight`, `LookUp`..., `Throttle`, `RollLeft`, `RollRight`). Each source has a `kind` and `name`:

| `kind` | `name` | Extra |
| --- | --- | --- |
| `key` | SDL key name (`Space`, `W`, `Left Shift`) | |
| `padbutton` | `a`, `b`, `x`, `y`, `leftshoulder`, `start`, ... | |
| `padaxis` | `leftx`, `lefty`, `rightx`, `righty`, `triggerleft`, `triggerright` | `dir`: `1` or `-1` |
| `mousebutton` | `left`, `right`, `middle`, `x1`, `x2` | |
| `mouseaxis` | `x`, `y` | `dir` |
| `joybutton` / `joyaxis` / `joyhat` | `button3`, `axis1`, `hat0` | `device` (index into `joysticks`), `dir` for axes, `up`/`down`/`left`/`right` for hats |
| `vrbutton` / `vraxis` | `a`, `b`, `x`, `y`, `menu`, `trigger-left`, `grip-right`, ... / `x`, `y` | `dir` for axes |

Add `"with": { ... }` (another source) to make a combo that fires only while that input is held. A missing key keeps its default bindings, and deleting the file restores them all:

```json
"binds": {
  "A": [ { "kind": "key", "name": "Space" }, { "kind": "padaxis", "name": "triggerright", "dir": 1 } ],
  "Z": [ { "kind": "padbutton", "name": "leftshoulder" } ]
}
```

**D3D11** is for GPUs with a D3D11 driver but no D3D12 or Vulkan one (NVIDIA GTX 400/500, AMD HD 5000/6000, Intel Ivy Bridge). Select it with `--gfx-api d3d11` or `"graphicsAPI": "d3d11"` in `roguesq_video.json`; automatic mode uses it only when neither D3D12 nor Vulkan starts. It needs `d3dcompiler_47.dll` (part of Windows 10), and ray-traced effects are off. MSAA isn't available on D3D11 (RT64 needs programmable sample positions); use SSAA or FXAA instead. D3D10-class GPUs (feature level 10_0/10_1: NVIDIA GeForce 8/9/200, AMD HD 2000-4000) get the same backend at feature level 10, with vertex processing on the CPU and without SSAA; `--gfx-api d3d10` or `"graphicsAPI": "d3d10"` forces that path on any GPU; this is tested only on a modern GPU capped at feature level 10, not on real hardware. Its shaders ship precompiled in `d3d11_shader_cache/` next to the exe; keep that folder. A render state the shipped list doesn't cover compiles the first time it appears (the affected objects are missing until then, up to about 18 s for some texture modes, and a "Compiling shaders" progress panel shows in the bottom-right corner meanwhile) and is cached for later runs.

### Frame rate

TARGET FPS (Display Settings, Advanced) sets how many frames a second the game runs. Pick a row by what matters most to you:

| Goal | TARGET FPS | Result |
| --- | --- | --- |
| Most responsive | Display rate | Every frame is a real game frame: about 210-220 fps at 240 |
| Steady 60 | 60 | A steady 60 real frames a second |
| Original game | 30 | The N64's 30 fps |

- TARGET FPS offers 30, 60, 72, 90, 120, 144, 165 and 240, up to the monitor's highest rate. A saved rate between those (`"targetFramerate": 100`) loads as the next one up.
- The game runs real frames at the target. Frame interpolation applies only up to a target of 60, where 30 real frames a second are smoothed to 60; above 60 (or at Display rate) it is ignored.
- Busy levels run fewer real frames: Battle of Calamari reaches about 110 at 240.
