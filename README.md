<div align="center">

  [![Rogue Squadron 64 Recompiled icon](./favicon.ico)](https://mikesemicolond.github.io/RogueSquadron64Recomp/)

# Rogue Squadron 64 Recompiled

<a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-blue" alt="License: GPLv3"></a>
<a href="https://github.com/MikeSemicolonD/RogueSquadron64Recomp/releases/latest"><img src="https://img.shields.io/github/v/release/MikeSemicolonD/RogueSquadron64Recomp?label=Release&logo=github&color=green" alt="Latest release"></a>
<a href="https://github.com/MikeSemicolonD/RogueSquadron64Recomp/releases"><img src="https://img.shields.io/github/downloads/MikeSemicolonD/RogueSquadron64Recomp/total?label=Downloads&color=red" alt="Downloads"></a>

<a href="https://mikesemicolond.github.io/RogueSquadron64Recomp/"><img src="https://img.shields.io/badge/Platform-Windows%2010%2B%20x64%2Fx86%20%7C%20Linux%20x86__64%2Fx86%2FARM64%2Farmhf%20%7C%20Steam%20Deck%20%7C%20macOS%2011%2B%20Apple%20Silicon%2FIntel%20%7C%20Android%209%2B%20ARM64%20%20-orange" alt="Platform: Windows 10+ x64 and x86, Linux x86_64, x86, ARM64 and armhf, Steam Deck, macOS 11+ on Apple Silicon and Intel, Android 9+ ARM64"></a>

</div>

</br>

A static recompilation of **Star Wars: Rogue Squadron** (USA v1.0) for the N64 built with [N64Recomp](https://github.com/N64Recomp/N64Recomp) and [N64ModernRuntime](https://github.com/N64Recomp/N64ModernRuntime), rendering through a forked [RT64](https://github.com/MikeSemicolonD/rt64) that understands Factor 5's custom display-list format.

> [!IMPORTANT]
> **Heavily AI-assisted.**
>
> Most of the debugging, architectural decisions, and code here were produced with Claude.

<div hidden align="center">

---
  
[<picture title="Available on Recomp. Launcher">
    <source
      srcset="./docs/recomp-launcher/badge-dark.svg"
      media="(prefers-color-scheme: dark)"
    />
    <img src="./docs/recomp-launcher/badge-light.svg" alt="Available on Recomp. Launcher" />
</picture>](https://recomplauncher.com/game/roguesquadron64recomp)
[<picture title="Available on Quiver Launcher">
    <source
      srcset="./docs/quiver-launcher/available-on-quiver.png"
      media="(prefers-color-scheme: dark)"
    />
    <img height="64" src="./docs/quiver-launcher/available-on-quiver.png" alt="Available on Quiver Launcher"/>
  </picture>](https://quiverlauncher.com/apps/star-wars-rogue-squadron-rogue-squadron-64-recompiled)

</div>

---

<div align="center">

### Screenshots

| ![Recomp screenshot](./screenshots/Capture1.png) | ![Recomp screenshot](./screenshots/Capture2.png) | ![Recomp screenshot](./screenshots/Capture3.png) | ![Recomp screenshot](./screenshots/Capture4.png) |
| --- | --- | --- | --- |
| ![Recomp screenshot](./screenshots/Capture5.png) | ![Recomp screenshot](./screenshots/Capture6.png) | ![Recomp screenshot](./screenshots/Capture7.png) | ![Recomp screenshot](./screenshots/Capture8.png) |

</div>

## Minimum Requirements

<div align="center">

| Requirement | Details |
| --- | --- |
| **ROM** | Star Wars: Rogue Squadron (USA v1.0) `.z64`, `.v64` or `.n64` (xxHash3-64 `0x6B66A44153594DEA`) |

| OS / Platform | Graphics Backend |
| --- | --- |
| **Windows 10+ x64** | Vulkan, D3D12, D3D11, D3D10 |
| **[Windows 10+ x86 (32-bit)](#4-build)** | Vulkan, D3D12, D3D11, D3D10 |
| **[Linux x64](#linux)** (glibc 2.38+) | Vulkan |
| **[Linux arm64 / armhf](docs/guides/building-all-platforms.md#what-players-need)** (glibc 2.38+) | Vulkan |
| **[Linux x86 (32-bit)](docs/guides/building-all-platforms.md)**** (glibc 2.38+) | Vulkan |
| **[Android 9+ arm64](#android)** | Vulkan 1.1 |
| **[macOS 11+ arm64 (Apple Silicon)](#macos)*** | Metal |
| **[macOS 11+ x86_64 (Intel)](#macos)*** | Metal |
| **[Web browser](https://github.com/n64hub/RogueSquadron64Recomp-web)**† | WebGPU |

</div>

*macOS builds but hasn't been run on a Mac yet (see [macOS](#macos))

**The 32-bit x86 Linux build has only been tested on a 64-bit PC with software Vulkan.

†A separate [fork](https://github.com/n64hub/RogueSquadron64Recomp-web) by [n64hub](https://github.com/n64hub/)/[amazingalek](https://github.com/amazingalek)

[Per-platform minimum requirements](docs/guides/building-all-platforms.md#what-players-need).

## Features

#### Graphics

- **High resolutions:** high resolution options, with optional MSAA, SSAA or FXAA anti-aliasing & HDR.
- **Widescreen:** extends the screen (and camera FOV) beyond the old 4:3 aspect ratio.
- **Longer draw distance:** see much farther away by up to 8x the original, set with the DRAW DISTANCE slider in Display Settings. [Has some caveats](#draw-distance-caveats).
- **Frame Interpolation:** smooths the game's native ~30 fps to match your monitor's refresh rate.
- **Support for Texture packs:** pick an RT64 texture-replacement pack in Game Settings or drag one onto the window ([how to use or make one](docs/guides/modding.md#texture-packs)).
- **Ray Tracing Support:** reflections, shadows, dynamic lights from lasers and explosions, and light shafts through fog. [Has some caveats](#ray-tracing-caveats).
- **60+ FPS:** run the game beyond the original's *near* 30 FPS limitations and use Vulkan to take it even higher.
- **VR Support:** completely immerse yourself in the game, viewing it like never before using OpenXR.

#### Input

- **Keyboard and mouse:** fly with the mouse and fire with the mouse buttons.
  - **Menu navigation with the Mouse:** ability to seamlessly select and control menu navigation exclusively with the mouse via cursor placement, LMB (Start) & RMB (Back)
- **Gamepads:** any SDL-supported controller works, with gamepad lightbar support.
  - **Gyro aiming:** turn on **GYRO STEERING** in Flight Settings to aim by moving the controller. Tested on a DualSense; Steam Deck and Switch Pro are untested.
- **Flight sticks and H.O.T.A.S.:** use the throttle lever to set your speed, and twist or rudder roll.
- **Rumble:** the game's own Rumble Pak effects play on gamepads and force-feedback joysticks. Fully adjustable in `roguesq_input.json`.
- **Full rebinding:** press **F6** in-game to rebind actions, change sensitivity, adjust deadzones, and rumble settings OR use the [Controls Menu Mod](#mods). See [Controls](#controls).
- **Touch controls on Android:** tap menu and in-game buttons and fly with an on-screen stick. You can move and resize the buttons, and turn on 'gyro steering' to help fine-tune your aim.

#### Languages

- **English (en), German (de) and French (fr):** picked under **OPTIONS > LANGUAGE**. Affects menus, mission text and subtitles while voice acting remains in English.

#### Multiplayer (experimental)

- **Online two-player co-op:** host or join from a **MULTIPLAYER** page on the main menu. Your partner flies alongside you as a wingman, shares objectives, lives, and the mission result.
  - Multiplayer is shipped as a `multiplayer-native` mod. Uses [miniupnp](https://github.com/miniupnp/miniupnp) and a fork of [ENet](https://github.com/lsalzman/enet) called [ENet6](https://github.com/SirLynix/enet6).
  - See [docs/guides/multiplayer.md](docs/guides/multiplayer.md) for more details.
- **Ways to connect:** there is no official server. See [docs/guides/co-op-setup.md](docs/guides/co-op-setup.md) for more details.
  - **Direct:** works over LAN (with automatic discovery) and over the internet (with UPnP port forwarding).
  - **Wi-Fi Direct (Windows 10+, Linux, Android 10+):** play with no router. When there's no shared network, a nearby player who picks JOIN GAME joins the host's own Wi-Fi network automatically. (Android will ask to allow it) Linux needs NetworkManager and only hosts when it isn't already on a Wi-Fi network. macOS doesn't support Wi-Fi Direct (macOS uses 'Network Sharing').
  - **Steam, using the `steam-relay` mod (Desktop ONLY):** with Steam running, HOST GAME lists your game on Steam, and JOIN GAME shows the open games to pick from (locked ones ask for their password). Steam sees the game as Spacewar (app id 480).
  - **Self-hosted relay server:** anyone can run `rs64_relay`, a small console server for Windows and Linux, and players type its address into the MULTIPLAYER address box, just like a friend's IP. The game remembers the server, HOST GAME lists games there and JOIN GAME shows them. Setup is in [docs/guides/relay-server.md](docs/guides/relay-server.md).
- **Setup notes:**
  - **Windows Firewall asks to allow the game** the first time it runs. For co-op, tick **Private networks** (for home and LAN play) and press **Allow access**. If you press Cancel, co-op can't take incoming connections until you allow `RogueSquadron64Recomp.exe` under Windows Security > Firewall > Allow an app through firewall.
  - **Steam Relay OFF by default:** press F6 in the game, turn on **Steam Relay** in the Mods window OR toggle the mod in the in-game mod menu.
    - **The Steam API library is not included:** download the Steamworks SDK (version 1.65, from [partner.steamgames.com](https://partner.steamgames.com/downloads/list), any Steam login) and copy `redistributable_bin/win64/steam_api64.dll` (Windows), `redistributable_bin/linux64/libsteam_api.so` (Linux) or `redistributable_bin/osx/libsteam_api.dylib` (macOS) into `mods/steam-relay/`. Without it, or with Steam closed, MULTIPLAYER defaults to direct connections.
  - Linux needs the native Steam package (**Flatpak and Snap Steam are not supported**); on Steam Deck, add the Linux build as a non-Steam game; on macOS, remove the download quarantine with `xattr -d com.apple.quarantine mods/steam-relay/libsteam_api.dylib`.

> [!NOTE]
> Steam-Relay mod on Linux, Steam Deck and macOS is untested.

#### Mods

- **Mod support:** turn mods on and off in the **Mods** panel of the **F6** window OR the game's built-in Mod menu. (some might require resetting the game)
  - Developers can use [mods/platforms.json](mods/platforms.json) to automatically include mods in builds based on platform.
  - See [docs/guides/modding.md for modding info](docs/guides/modding.md).
- **Included mods:** on by default unless marked off.
  - **Display Settings:** 'Display Settings' UI in the main menu under 'Options' -> 'Game Settings' and in the pause menu. Also contains the Ray Tracing and Fullscreen toggle.
  - **Controls Menu:** new Controls UI allowing the adjustment of sensitivity, acceleration, deadzone, rumble and Input Bindings. *All while using in-game UI.*
  - **Multiplayer:** online co-op (see above).
  - **Larger Object Pool:** doubles the number of ships, lasers, and explosions the game can track at once, so busy missions stop resetting pooled objects.
  - **Long Tow Cable:** the snowspeeder's tow cable is long enough to wrap an AT-AT several times.
  - **Quit Prompt:** a prompt in the main menu asking if you want to quit.
  - **Extra Menu:** an EXTRA page in Game Settings with SKIP INTRO and SKIP ANY CUTSCENE.
  - **Sound Test:** SOUND TEST in Sound Settings. A TIE fighter circles a still camera for 5 minutes, to check mono, stereo or surround. START or B leaves to the main menu, as in any cutscene.
  - **Gyro Steering Toggle:** the GYRO STEERING switch in Flight Settings.
  - **AT-ST Crosshair:** the AT-ST on the bonus level aims with the ships' crosshair rings.
  - **Japanese:** the game's text in Japanese, from a Japanese cartridge.
  - **RetroAchievements:** earn the game's [RetroAchievements](https://retroachievements.org) set in softcore, with an ACHIEVEMENTS page on the main menu to sign in and see the list. Cheat, level and ship mods stop achievements counting while they are on ([which mods count](docs/guides/modding.md#mods-and-achievements)).
    - **Recomp Achievements** are separate and built into the game, no mod needed: started from [RecompLauncher](https://recompstore.com), the game sends the same achievements and its speedrun times to the launcher, which shows and keeps them.
  - **Discord Rich Presence:** shows the mission and craft you are flying on your Discord profile while Discord is running.
  - **Invincibility:** your craft takes no damage. (Off by default)
  - **Always Gold Medals:** every completed mission earns a gold medal. (Off by default)
  - **Any Craft, Any Mission:** fly any ship on any level. (Off by default)
  - **Infinite Secondary:** secondary weapons never run out. (Off by default)
  - **Extended Laser Range:** laser bolts fly twice as far. (Off by default)
  - **Laser Power:** set how much damage your lasers deal, up to 50 times the usual. (Off by default)
  - **Free Abort:** aborting a mission no longer costs a life. (Off by default)
  - **Medal Goals:** what the best medal still open to you asks for, and how you are doing, in a small panel on the HUD. (Off by default)
  - **Steam Relay:** co-op over Steam, desktop only (see above). (Off by default)

## Running

Put `rogue_squadron.z64` (or `rogue_squadron.v64` / `rogue_squadron.n64`) in the working directory (the executable's folder when you double-click it) and launch. The ROM hash is checked and the ROM is imported on first launch.

### Controls

Keyboard, mouse, gamepad, and flight sticks / H.O.T.A.S. all work; no controller is required. The keyboard and joystick defaults *for the most part* follow the PC version (*Rogue Squadron 3D*).

Actions are for the game's default **Luke** controller setting. The other controller presets in Options rearrange them.

<div align="center">

| Action | Keyboard | Mouse | N64 | Gamepad | Joystick / H.O.T.A.S. | VR Controller |
| --- | --- | --- | --- | --- | --- | --- |
| Steer | <kbd>↑</kbd>,<kbd>↓</kbd>,<kbd>←</kbd>,<kbd>→</kbd> (<kbd>A</kbd>/<kbd>D</kbd> turns) | Mouse X/Y | Analog stick | Left stick | Stick X/Y | LS |
| Fire blasters | <kbd>Space</kbd> | <kbd>LMB</kbd> | B | A (South) | Button 1 (trigger) | A |
| Fire secondary | <kbd>Alt</kbd> | <kbd>RMB</kbd> | C-Left | B (East) | Button 2 | B |
| Fire mode | <kbd>X</kbd> | — | C-Down | Y (North) | Button 6 | R1 |
| Thrust | <kbd>W</kbd> | — | A | Right trigger | Button 3 | R2 |
| Brake | <kbd>S</kbd> | — | Z | Left trigger | Button 4 | L2 |
| Speed (positional) | — | — | — | — | Throttle lever | — |
| Roll | <kbd>E</kbd> | — | R | Right shoulder | Button 7 + twist joystick | — |
| Special | <kbd>F</kbd> | — | C-Right | X (West) | Button 5 | X |
| Cockpit | <kbd>C</kbd> | — | D-Pad Up | D-Pad Up | — | — |
| Standard | <kbd>V</kbd> | — | D-Pad Down | D-Pad Down | — | — |
| Close view | <kbd>B</kbd> | — | D-Pad Right | D-Pad Right | — | — |
| Switch view | <kbd>N</kbd> | — | L | Back | Button 8 | L1 |
| Look around | <kbd>Q</kbd> | — | C-Up | Left shoulder | Hat | — |
| Drop camera | <kbd>Z</kbd> | — | D-Pad Left | D-Pad Left | — | — |
| View in (closer) | — | Wheel down | — | — | — | — |
| View out (farther) | — | Wheel up | — | — | — | — |
| Menu select | <kbd>Space</kbd> / <kbd>Enter</kbd> | <kbd>LMB</kbd> on an item | A | A (South) | Button 1 (trigger) | A |
| Menu back | <kbd>Alt</kbd> / <kbd>Backspace</kbd> / <kbd>Esc</kbd> | <kbd>RMB</kbd> | B | B (East) | Button 2 | B |
| Pause | <kbd>Esc</kbd> | — | Start | Start | — | Menu |

</div>

- **Mouse flight steering:** mouse cursor is automatically captured when the game window is focused.
  - Mouse motion steers the craft, left click fires blasters, right click fires the secondary weapon.
  - The cursor displays when the window loses focus, the (**F6**) Controls window is open, or when RT64's (**F1**) inspector is up.

- **Rumble:** the game's own Rumble Pak effects (hits, collisions, terrain scrapes, weapons, the death spiral, and crashing) play on gamepads and on joysticks supporting rumble or force feedback.
  - Hits get stronger with the damage taken, and the rumble keeps going through the death spiral.
  - Attract demos and recording replays play without rumble or trigger resistance.
  - Rumble and its individual effects can be tuned in the (**F6**) Controls window, or in the `rumble` section of `roguesq_input.json`.

- **Flight sticks and H.O.T.A.S.:** any devices named "joystick" will be bound as a joystick.
  - A stick with exactly three axes, or a device named "throttle", gets its lever bound to **Throttle**.
  - The throttle sets your speed by position: *full back* is the craft's slowest, *full forward* is fastest, and *middle* is normal speed.
  - Other axes can be bound from the Controls window (**F6**)
  
- **DualShock 4 & DualSense Lightbar Support:** lightbar color will change depending on the state of the game.
  - Colors configurable from the `lightbar` section in `roguesq_input.json`

- **DualSense Adaptive Trigger Support:** Ship speed affects the resistance of the Thrust & Brake triggers. Brake trigger becomes *resistive* if the speed is beyond cruising speed. Thrust trigger becomes *resistive* if at cruise speed or less.

> [!TIP]
> To bind a throttle, pull the lever all the way back, click **Rebind** next to **THROTTLE**, then push it all the way forward.
>
> Twist grip or rudder pedals can do one of two things depending on how you bind them. Bind them to **TURN LEFT/TURN RIGHT** and they'll add to `stick X` since inputs on the same stick direction add together.
>
> Bind them to **ROLL LEFT/ROLL RIGHT** and they'll give a dedicated roll axis. Hold the **ROLL** button then twist to roll.

#### Function Hotkeys

| Key | Action | Builds |
| --- | --- | --- |
| <kbd>F1</kbd> | RT64's ImGui overlay (configuration, texture dumping, per-call debugger, render-target view) | All (Release needs `--hle-dev-mode`) |
| <kbd>F2</kbd> | Toggle ray tracing | All |
| <kbd>F3</kbd> | ViewRDRAM mode | All |
| <kbd>F4</kbd> | Texture replacement | All |
| <kbd>F5</kbd> | In-game profiler HUD | All |
| <kbd>F6</kbd> | Controls window (rebinding, joysticks, rumble, mouse) | All |
| <kbd>F7</kbd> | FPS counter | All |
| <kbd>F8</kbd> | VR camera controls via Numpad + Mouse | All (with VR Mode ON) |
| <kbd>F9</kbd> / <kbd>Shift</kbd>+<kbd>F9</kbd> | Step forward / back through the ray tracing debug views | All |
| <kbd>F10</kbd> | Pause / resume the game on an exact frame | Debug |
| <kbd>F11</kbd> | Step one frame while paused | Debug |
| <kbd>F12</kbd> | Write a crash dump to `dumps/crash-dumps/` (Windows only) | All |
| <kbd>Print Screen</kbd> | RenderDoc frame capture (set `ROGUESQ_RENDERDOC=<path to renderdoc.dll>`, Windows only) | All |

- Can be be changed or turned off completely, under `hotkeys` in `roguesq_input.json` ([details](docs/guides/building-all-platforms.md)), can also be turned off for the session using `--no-hotkeys`.
- The current ray tracing debug view is named in a notice at the bottom right.
- Set `ROGUESQ_FULL_DUMP=1` for a full-memory crash dump.
- With RenderDoc loaded, **F12** also takes a capture alongside the crash dump. Launching from RenderDoc works too, without `ROGUESQ_RENDERDOC`.
- **F1** needs RT64 developer mode, on by default in Debug (`ROGUESQ_HLE_DEV_MODE=1` turns it on in Release).
- In Debug builds the RT64 inspector owns the ImGui overlay, so press **F1** before **F6**.

#### Rebinding controls

Rebind in-game under **Options > Controller Settings** (the **Controls Menu** mod, on by default), which lists the actions for the keyboard, gamepad, joystick or VR controller you open it with:

- Every action takes two bindings. Press left or right to pick a column; the selected one is shown in braces.
- Icons beside each action show its original control: the N64 controller's for a gamepad or VR controller, the 1999 PC version's keys and mouse for a keyboard or joystick.
- **Combos:** hold one input and press another while rebinding to bind the pair, shown as `A - B`. While both are held, the combo replaces the second input's own binding.
- **Delete**, **Backspace** or holding **A** for 2 seconds clears a binding.
- **Menu select** and **Menu back** pick the buttons that confirm and go back in menus, separate from flying. They start on fire blasters and fire secondary. **Esc** always goes back.

Or press **F6** for the **Controls** window:

- Click **Rebind** or **Add** on an action, then press a key or button or move an axis. **Clear** removes the selected binding.
- **Joysticks / H.O.T.A.S.** shows each joystick's axes live, with invert and deadzone settings.
- **Rumble** holds the rumble settings, plus mouse sensitivity and axis invert.

Bindings are saved to `roguesq_input.json` next to the executable.

## Status

> [!NOTE]
> The game is completely playable from beginning to end.

### Recomp. specific Issues

> [!IMPORTANT]
> **Recomp. Issues** are bugs involving rendering, input, hooks and added features like Frame Interpolation and Ray Tracing.
>
> All issues should be reported/tracked via the [issue tracker](https://github.com/MikeSemicolonD/RogueSquadron64Recomp/issues?q=is%3Aissue+is%3Aopen+label%3A"Recomp.+Issue").

- Shadows that are cast onto the new terrain renderer might not look 100% correct when compared with the look of the original's (Legacy) Terrain renderer. This is because of how shadow casting worked in the original along with how it did LOD. Terrain shadows are 'averaged' in the old one whereas the new one isn't, so shadows are cast more realistically.

#### Ray Tracing Caveats

- With Ray Tracing on, the following levels get light-shaft haze because I genuinely think they visually work better with it:
  - Search for the Nonnah
  - Imperial Construction Yard
  - Escape from Fest
  - Battle above Taloraan

- Stray/odd shadows in places mostly due to terrain or its edge geometry

- Not every object and laser can be lit at once because ray tracing has a light limit. Each kind of light (engine exhausts, explosions, lasers and so on) gets its own reserved share of slots, so a busy battle can't empty lights from the other categories of light. Within each kind the nearest lights come first.

- Shadows popping in and out because of geometry being culled when outside the camera's frustum. (Culling viewports have been increased/offset to alleviate this.)

- Reflections might not look completely accurate because of the nature of Screen Space Reflections
  - Battle for Calamari's intro cutscene doesn't reflect the explosion even though it is physically correct, since the explosion is near the camera's height and its mirror image falls below the screen. A potential solution would be an automated cubemap projection for each level done on the fly and have that be used as a fallback for when screen space reflections fall short.

#### Draw distance Caveats

- 'Search for the Nonnah' and 'Escape from Fest' keep their fog at a high draw distance. Every other level's fog moves out with the draw distance.
  - 'Search for the Nonnah' is intended to have heavy fog since the player is meant to search the level for the objective.
  - 'Escape from Fest' **needs it** because the AT-PTs for the mission spawn based on Player proximity.

- Nearby hills can show a sharp outline against the fog wall.

- Buildings, turrets and units the game hasn't woken yet show in their starting pose, frozen until you get within the game's own range (about `1.5x`).

- There will be situations where Ties or Bombers appear to be stationary or might even move a little before being 'activated' once you get close enough to them. Since spawning of NPCs occurs based on player proximity, extending that distance could negatively affect gameplay so 'imposters'/'stand-ins' are used to display structures and NPCs at a distance in order to perserve gameplay.

- With LEGACY TERRAIN on (Display Settings > ADVANCED), the draw distance is capped at `1.3x` for performance reasons. It'll enable by default for phones with 4 GB of RAM or less, whose GPUs can't keep up with the new (non-CPU) terrain renderer.

- Draw distance will change on the fly relative to the intro/outro cutscene being played. Fog works in the same way. This is to maintain the original look/vision for the cutscens. The same holds with mid-game cutscenes. (This can be disabled in the options menu)

### Game specific Issues

> [!IMPORTANT]
> **Game Issues** are issues that have been in the game since release.
>
> Game Issues are less of a priority since fixing them might take away the charm that those rough edges bring.
>
> Game Issues should be fixed with Mods instead of fixing it through the recomp. which can affect all users who play expecting the base experience.

- During cutscenes NPCs or ships might pop in and out or stop moving in general, which is very noticeable when in Widescreen since you can see beyond the game's original aspect ratio. This is normal cutscene behavior.

- Turrets and structures aren't always uniformly connected to the ground, showing a gap between the structure and the ground.

- Some CPU performance hitching and slowdown (~20fps) in spots (although not as bad as the real N64 game). This is expected since the game is very CPU heavy with a lot of systems running off of counters based on a variable timestep. *CPU heavy* in the sense that the game has its own internal scheduler meaning the majority of the time it's actually waiting on a counter or something to 'finish'. Raising the FPS limit and turning off frame interpolation alleviates this issue.

- Frame rate seems to drop temporarily when the game initially loads into the Profile Select menu (menu transition animations look choppy for a few ms) due to glyphs, graphics and sounds loading in on the fly when menus load.

- Cutscenes have screen sizes of varying widths with *some* cutscenes having black bars on the sides or additional padding.

- Some enemies pop in at a distance because the game spawns them in view whereas the original fog + draw distance would hide most of this.

- Shooting at the lava or colliding against the ground in Raid on Sullust produces fireballs that look dim/muted compared to the other bigger lava explosion effects in the level.

- Textures that are tiled or used in a gridlike form look smoother and lighter than the ones around them, almost like a faint shadow and/or they don't align perfectly. This is because of the textures themselves, not the recomp.

- Aborting a mission costs a life, and lives only refill after a completed mission. The Free Abort mod turns this off.

- The select craft text and description font changes when it fades in/out making the text look a little more aliased than the text that displays normally.

- Button doesn't respond to input during the first few frames when it is highlighted.

- The background images used during the credits sequence AND showroom menu really **is** *that* blurry with visible artifacts everywhere.

- Lasers + missiles popping out of existence due to the number of them being generated at once. This is the game's normal pooled object behavior. There's a larger-object-pool mod that extends this limit.

- During the end sequence a few firework effects (After 4 go off in sequence and are visible on screen) don't display.

- Camera jitter after the player dies, spirals out and hits the ground while the camera is over a sharp incline.

- A craft's ground shadow can show as a thin dark line stretching down the screen, when part of the shadow picks up the wrong ground height (e.g. the Beggar's Canyon ending near the landing pad).

- Objects (static blue units) on radar will pop in and out when out of view of the player.

- The first AT-AT seen during Imperial Ship Yard will only continue walking for as long as the player is in range and will reset it's position when the player gets far enough. (One of many cases where NPC behavior depends on player proximity)

### Roadmap

- RS64 Explorer Improvements/Fixes
  - Support for making racing maps like Beggar's canyon level.
  - Progress from Alpha to Beta after tooling/UI has settled

- Misc. Recomp fixes for platform issues and edges cases

- Multiplayer fixes

## Building

### Build Requirements

<div align="center">

| OS/Platform | Requirement |
| --- | --- |
| **Windows 10+** | CMake 3.20+, [MSVC with the ClangCL toolset](https://learn.microsoft.com/en-us/cpp/build/clang-support-msbuild) with a [MIPS Toolchain](https://github.com/n64-tools/gcc-toolchain-mips64/releases)* |
| **Linux** | CMake 3.20+, [Clang](https://github.com/llvm/llvm-project/releases) or [GCC](https://gcc.gnu.org/install/binaries.html) |

</div>

*Uses `mips64-elf-gcc.exe` and `mips64-elf-ld.exe` to compile the patches ELF (`patches/`).

### 1. Clone with submodules

```sh
git clone --recurse-submodules https://github.com/MikeSemicolonD/RogueSquadron64Recomp.git
cd RogueSquadron64Recomp
```

`lib/` holds forks of [N64ModernRuntime](https://github.com/MikeSemicolonD/N64ModernRuntime) and [rt64](https://github.com/MikeSemicolonD/rt64), forked because the upstream libraries don't support Factor 5's custom microcode. N64ModernRuntime also contains a forked/modified version of `N64Recomp`.

[enet6](https://github.com/SirLynix/enet6) and [miniupnp](https://github.com/miniupnp/miniupnp) are used exclusively for the multiplayer co-op mod.

> [!NOTE]
> **A *setup script* can do steps 2 - 4 for you.**
>
> It'll ask for the ROM, check for missing tools, then create a Release build.
>
> Re-run it after a `git pull`:
>
> ```sh
> powershell -ExecutionPolicy Bypass -File tools\setup\setup.ps1             # Windows
> ```
>
> ```sh
> bash tools/setup/setup.sh                                                  # Linux
> ```

### 2. Produce the decomp ELF

The recompiler needs an ELF of the game: the ROM's code with every function named and its bounds. You make it from your ROM with the companion [rogue_squadron64](https://github.com/MikeSemicolonD/rogue_squadron64) decomp, cloned next to this repo. From this repo (using Python 3.11+):

```sh
git clone https://github.com/MikeSemicolonD/rogue_squadron64.git ../rogue_squadron64
cp path/to/rogue_squadron.z64 ../rogue_squadron64/   # the ROM goes in the decomp's root
python tools/re/make_elf_from_syms.py                   # writes ../rogue_squadron64/build/roguesquadron.elf
```

`rogue_squadron.toml` reads the ROM and the ELF from exactly those two paths.

The script uses the decomp's `tools/make_elf.py` to write the ELF, but takes the function names from this repo's `syms/rogue_squadron.syms.toml`, so they match `rogue_squadron.toml` and the mods. Only data symbols and unnamed `func_` names come from the decomp.

The decomp's own build (`splat split roguesquadron.yaml && python tools/make_elf.py`) is only for renaming symbols in the decomp. If its names are behind this repo's, N64Recomp fails with this error:

```text
Function ... is stubbed out in the config file but does not exist!
```

### 3. Generate the recompiled C

The recomp's CMake needs `RecompiledFuncs/`, and the recompiled boot and audio microcode, so build `N64Recomp` and `RSPRecomp` first. Why is this needed? Because the game contains custom boot/audio microcode, requiring its own recompilation process.

```sh
cmake -S lib/N64ModernRuntime/N64Recomp -B build-tools -DCMAKE_BUILD_TYPE=Release # Configure the tools
cmake --build build-tools --config Release --target N64RecompCLI RSPRecomp        # Build N64Recomp and RSPRecomp

# From the repo root. Windows (Visual Studio puts the tools in build-tools/Release/)
build-tools/Release/N64Recomp.exe rogue_squadron.toml          # RecompiledFuncs/
build-tools/Release/RSPRecomp.exe rsp/factor5_boot_rsp.toml    # build/factor5_ucode/factor5_boot_recompiled.c
build-tools/Release/RSPRecomp.exe rsp/musyx_rsp.toml           # build/factor5_ucode/musyx_audio_recompiled.c

# Linux / macOS (Ninja or Make put them in build-tools/)
build-tools/N64Recomp rogue_squadron.toml
build-tools/RSPRecomp rsp/factor5_boot_rsp.toml
build-tools/RSPRecomp rsp/musyx_rsp.toml
```

The recomp's build process then fixes up both microcode files in place (`tools/fixup_factor5_ucode.cpp`). Re-run RSPRecomp only when a config under `rsp/` changes.

### 4. Build

Can specify 'Debug' in `config` when debugging. 'Release' provides MUCH better performance. 'Debug' builds also hitch and jitter with frame interpolation, depending on settings and the debug features in use, so check interpolation issues in 'Release'.

```sh
# Windows (Visual Studio + ClangCL)
cmake -B build -T ClangCL -DN64RECOMP_EXE=build-tools/Release/N64Recomp.exe
cmake --build build --config Release

# Windows 32-bit
cmake -B build-x86 -A Win32 -T ClangCL -DN64RECOMP_EXE=build-tools/Release/N64Recomp.exe
cmake --build build-x86 --config Release

# Linux / macOS
cmake -B build -DCMAKE_BUILD_TYPE=Release -DN64RECOMP_EXE=build-tools/N64Recomp
cmake --build build
```

After that, the `regen_funcs` target (`cmake --build build --config Debug --target regen_funcs`) regenerates `RecompiledFuncs/`. Re-run it when `rogue_squadron.toml`, the symbols, or the decomp ELF changes.

| CMake option | Default | Purpose |
| --- | --- | --- |
| `N64RECOMP_EXE=path` | `N64Recomp` in the build dir (`Debug/` for Visual Studio) | Recompiler used by `regen_funcs` and the patches build |
| `ROGUESQ_NO_ITER_DEBUG=ON` | OFF | Disable MSVC debug iterators across the whole build for faster Debug runs (Windows) |

Debug builds compile in the D3D12 debug layer; turn it on at runtime with `ROGUESQ_D3D12_DEBUG=1` (`ROGUESQ_D3D12_GPUVAL=1` adds GPU-based validation).

### Linux

Builds and can run on **Ubuntu 24.04**, **Linux Mint 22.3 Cinnamon** and under **WSL2** (GCC 13 / Ninja); native Linux should behave the same with a real Vulkan driver.

Install the dependencies, do steps 1-3 above, then configure and build the game target:

```sh
sudo apt install build-essential cmake ninja-build python3 zip libsdl2-dev libvulkan-dev libgtk-3-dev gcc-mips-linux-gnu binutils-mips-linux-gnu
cmake -B build -G "Ninja Multi-Config" -DN64RECOMP_EXE=build-tools/N64Recomp
cmake --build build --config Debug --target RogueSquadron64Recomp
```

`Ninja Multi-Config` puts the game in `build/Debug/` and `build/Release/` as on Windows, so the VS Code build, run and test tasks work on Linux too (`Configure (Linux)` runs the configure line). Copy the ROM next to the executable.

The MIPS GCC builds the patches ELF and `.nrm` code mods; CMake finds `mips-linux-gnu-gcc` on its own.

- **Wayland:** if the window stays black and the log shows `fault caught ... lib=.../libdecor-gtk.so`, SDL's GTK decoration plugin crashed. Run through XWayland with `SDL_VIDEODRIVER=x11`.

#### About WSL2

> [!NOTE]
> This section on WSL2 can be ignored **unless** you're looking to try to debug/run a Linux build on Windows.
>
> Do not use this method to profile and judge performance since a virtualized Linux machine will not run anywhere near as well as running on bare metal.

- Keep the build directory on the Linux filesystem (e.g. `~/rs64-build`), **not** under `/mnt/…` — CMake's compiler checks can fail with `Operation not permitted` on the Windows drive mount. Source can stay on `/mnt`.
- WSLg supplies the display, PulseAudio (sound), and keyboard/mouse, so the game runs directly. A physical gamepad needs `usbipd-win` to route the USB device to WSL; the keyboard works out of the box.
- WSL's default Vulkan is **llvmpipe (software)** — it runs but hitches. For GPU acceleration, build [Mesa's](https://gitlab.freedesktop.org/mesa/mesa) **[Dozen (`dzn`)](https://gitlab.freedesktop.org/mesa/mesa/-/tree/main/src/microsoft/vulkan?ref_type=heads)** driver (Vulkan → D3D12 → the real GPU via `/dev/dxg`). If the game doesn't detect `dzn` it'll default to software (CPU) rendering.
- The `tools/release/run-wsl-gpu.sh` helper and the `Configure` / `Build` / `Run (Linux/WSL, GPU via dzn)` VS Code tasks wrap this. (`dzn` has no ray-tracing extensions — irrelevant to the current raster path.)

### Android

Builds as an arm64 APK and runs on a **Snapdragon 8 Gen 3 (Adreno 750, Android 16)** phone; other arm64 phones with Vulkan 1.1 should work, but driver quality varies. The Gradle project in `android/` builds the same `CMakeLists.txt` with the NDK.

Needs **Android Studio** (for its SDK, bundled JDK and `adb`) with **NDK 29.0.14206865**; Gradle fetches SDL 2.32.10 and installs its CMake itself. Run the Windows Debug build first: the Android build reuses the generated `RecompiledFuncs/`, `src/game/state_table.inl` and `build/factor5_ucode/*.c`.

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
cd android
.\gradlew.bat assembleRelease   # app\build\outputs\apk\release\RogueSquadron64Recomp-release.apk
adb install -r app\build\outputs\apk\release\RogueSquadron64Recomp-release.apk
```

- **Use the Release APK.** The Debug APK compiles the recompiled game code at `-O0` and it stutters a lot. Release is signed with the debug key, so it installs over a Debug build and keeps your data. The VS Code tasks `Build (Android): APK (Release)` and `Install + Run (Android, Release)` wrap the commands above.
- **ROM:** on first launch the system file picker asks for `rogue_squadron.z64` (`.v64` and `.n64` also work); the ROM is checked and imported once. (Pushing it to `/sdcard/Android/data/com.rs64recomp.app/files/` with `adb push` also works.)
- **Touch Controls:** on by default, tap menu buttons directly, swipe carousels, and fly with a virtual stick and N64-style buttons. A paired gamepad will hide the touch overlay.
  - Move and resize the touch buttons by using the gear button in the bottom left corner of the screen when navigating menus or by selecting **TOUCH LAYOUT** (Requires [touch-layout](mods/touch-layout) mod) in the pause menu.
  - **GYRO STEERING** (Requires [gyro-toggle](mods/gyro-toggle) mod) in Flight Settings turns on tilt steering to allow for fine mouse-like aiming.
  - Touch settings live in `roguesq_touch.json`.
- **Mods:** the APK will build and include the mods listed under `android` in [mods/platforms.json](mods/platforms.json) installing them into the app's `mods/` folder.
- **Debugging:** logs go to logcat under the tag `RS64` (the `Logcat (Android)` task filters it) and to `rs64.log` in the app's files folder. Game Settings > EXTRA > SAVE LOG copies it to Downloads/RS64. A launch that closes before the menus show copies its log there on the next launch and offers to share it. A native crash writes its signal and stack to the log. Environment variables go one `NAME=VALUE` per line in `roguesq_env.txt` in the app's files folder. To send a player an APK with traces on, build it with `-Prs64Env="NAME=VALUE;NAME=VALUE"`.

- For debugging and fixing hardware issues, Samsung's [Remote Test Lab](https://developer.samsung.com/remote-test-lab) is instrumental for anything that requires a specific set of hardware that emulation itself can't provide.

### macOS

> [!IMPORTANT]
>
> The release has a universal `RogueSquadron64Recomp.app` (Apple Silicon and Intel, macOS 11+) cross-built from Windows with compiled Metal shaders.
>
> It isn't notarized: run `xattr -dr com.apple.quarantine RogueSquadron64Recomp.app` once before opening it.

On a Mac, the Linux / macOS commands above should apply (Xcode Command Line Tools + `brew install cmake ninja sdl2`)

Without a Mac, the game cross-compiles from **WSL2 / Linux** with [osxcross](https://github.com/tpoechtrager/osxcross):

1. Download **Command Line Tools for Xcode 16.4** (`.dmg`) from [developer.apple.com/download/all](https://developer.apple.com/download/all/)
2. Build the toolchain and its Darwin runtime (`libssl-dev cpio libxml2-dev` needed):

   ```sh
   git clone https://github.com/tpoechtrager/osxcross ~/osxcross && cd ~/osxcross
   ./tools/gen_sdk_package_tools_dmg.sh /path/to/Command_Line_Tools_for_Xcode_16.4.dmg
   mv MacOSX15.5.sdk.tar.xz tarballs/
   UNATTENDED=1 SDK_VERSION=15.5 OSX_VERSION_MIN=11.0 ./build.sh
   ./build_compiler_rt.sh   # no need to run the install commands it prints
   ```

3. Install Apple's **Metal Developer Tools for Windows** (search "Metal Developer Tools" at [developer.apple.com/download/all](https://developer.apple.com/download/all/?q=Metal%20Developer%20Tools)). The script compiles the Metal shaders with it; without it the build links but can't render. A different install folder than `C:\Program Files\Metal Developer Tools` goes in `METAL_TOOLS_DIR` (the WSL path of its `bin` folder).
   - **On native Linux** the tools run under Wine (`sudo apt install wine64`): copy the `Metal Developer Tools` folder from a Windows install and point `METAL_TOOLS_DIR` at its `bin` folder. Wine makes byte-identical metallibs, a few seconds per shader slower.
4. Run a native Windows or Linux build first: the cross-build can't run its own build tools, so it reuses that build's generated `state_table.inl` and fixed-up audio ucode.
5. Build the game with `tools/release/macos/cross-build.sh [arm64|x86_64] [Debug|Release]`, or the `Build (macOS cross, WSL/osxcross)` VS Code task. The script builds the host tools and SDL2 on first run. Output: `~/rs64-build-macos-<arch>/RogueSquadron64Recomp` for Debug, `~/rs64-build-macos-<arch>-<config>/` (lowercase, e.g. `-release`) otherwise.
6. Package with `tools/release/macos/package.sh <out.zip> <arm64-build-dir> [x86_64-build-dir]`, or the `Package (macOS .app, WSL/osxcross)` VS Code task: two build dirs make a universal `.app`.

- **Duplicate symbols:** Apple's `ld64` has no `--allow-multiple-definition`, so the runtime functions this game overrides are declared weak on Apple (`ULTRAMODERN_OVERRIDABLE` in the N64ModernRuntime fork).

### VR

> [!IMPORTANT]
> Tested on a Quest 2 over Meta Horizon Link.

- **Build:** the Windows x64, Windows x86 and Linux x64 releases include VR. To build it yourself, configure with `-DRS64_OPENXR=ON`. VR needs the Vulkan renderer.
- **Start:** launch with `--preset vr` to use the [vr video preset](video-presets/vr/roguesq_video.json), which starts in the headset with settings that hold the headset's frame rate. Without a headset or runtime the game starts flat.
- **Headsets:** choosing the OpenXR runtime, SteamVR and Vive setup, and the Index and Vive controller layouts are in [VR headsets](docs/guides/building-all-platforms.md#what-players-need).
- Missions, cutscenes and SELECT LEVEL are in stereoscopic 3D while the menus and results screens show on a virtual screen in front of you.

The [Meta VR CLI](https://github.com/meta-quest/agentic-tools) (`metavr`) is instrumental in fixing and debugging VR issues. Its `metavr xrsim` commands drive the **Meta XR Simulator**, a headset stand-in that runs the real OpenXR path on the desktop. An agent can start the simulator, pick a device and refresh rate, and launch the game against it, then capture frames and read logs without anyone wearing a headset.

```powershell
metavr xrsim app ensure-running
metavr xrsim device set --name "Meta Quest 2"
$env:XR_RUNTIME_JSON = "$env:APPDATA\metavr\tools\xrsim\meta_openxr_simulator.json"
.\RogueSquadron64Recomp.exe --vr
```

`ROGUESQ_LOG_VR=1` logs how each headset frame was filled every 2 seconds.

## Browser based tools

### [RS64 Explorer](https://mikesemicolond.github.io/RogueSquadron64Recomp/tools/web/rs64-explorer/)

*`tools/web/rs64-explorer`*: Using the original ROM, users and developers alike can view the game at a level never seen before.

A **MASSIVE** extension to the foundational work originally done by [Dávid Pethes](https://github.com/dpethes/rerogue) and [jrra](https://github.com/jrra/rerogue).

- View fully textured Models and sprites along with their animations.
- Fully view the makeup of whole Levels down to the individual triggers, paths and scripted events that make this game come to life.
- View all Visual Effects from complex explosions to simple animated sprites.
- Sound Effects and Voice lines including subtitles.
- MIDI Music Playback with timeline scrubbing allowing you to view the layers of instrument samples [Chris Huelsbeck](https://en.wikipedia.org/wiki/Chris_Huelsbeck) used to masterfully assemble and recreate the Star Wars score.
- [WebMCP Support](https://developer.chrome.com/docs/ai/webmcp) for agentic usage.

### [Save editor](https://mikesemicolond.github.io/RogueSquadron64Recomp/tools/web/save-editor/rs64_save_editor.html)

A save editor also exists in *`tools/web/save-editor`* as an HTML page, allowing a user to easily edit and export a save into any of the following formats: *`.bin`, `.eep`, `.srm`, `.sra` and `.raw`*

## 'Proper' AI Agent Usage

> [!IMPORTANT]
> **Please be involved in the loop when doing agentic coding.**
>
> An agent **does not know** what *looks* and what *feels* right for **any game**. When developing, verify bug fixes and play test to ensure consistency.
>
> If it can be helped, it'd be wise to create a 'unit test' to check the issue to ensure the bug remains fixed.

Using an AI Agent properly comes down to handing it the *right set of tools*, *the right resources/knowledge to perform the work* and *instructions*. **AGENTS.md** provides the baseline instructions for your agent to make changes to this project. In addition to that, **skill** files *(just like AGENTS.md)* are used to provide instructions for things like tools, specific tasks and/or processes. **MCP** servers/tools can further augment existing applications by giving handles/methods for agents to *better* perform tasks.

This repo already provides **AGENTS.md** and **skill** files. **MCP** servers are configured and set up by the user themselves and are something we can't force/mandate. Beyond MCP are things called **harnesses** which can be a tool to perform tasks or orchestrate agents to perform a set of tasks at once. This repo contains some harnesses in `tools` to perform tests, perform multiple runs to verify robustness or drive an agent to a particular menu to chase a bug.

Once your agent is set up, tasks that would've taken weeks/months/years to do can be done in a single day/week.

Here's a list of MCPs that could be useful for this project:

- [rs64-mcp](docs/engine/rt64-mcp.md): lets an agent launch the recomp, pause on an exact frame, and inspect draws, textures, framebuffers, RDRAM, take screenshots, and many more. Built into Debug by default. For Release, configure with `-DRS64_MCP=ON` or run the VS Code task "Build: RogueSquadron64Recomp (Release, MCP)"
- [renderdoc](https://github.com/Linkingooo/renderdoc-mcp): Requires [RenderDoc source code](https://github.com/baldurk/renderdoc) and [Python 3.11](https://www.python.org/downloads/) to compile the `renderdoc.pyd` that this MCP needs; the `.pyd` loads only in the Python version it was built with, so the MCP server must run on that same 3.11
- [windows-screenshot-mcp-server](https://github.com/MikeSemicolonD/windows-screenshot-mcp-server): Requires [Go 1.25.2](https://go.dev/dl/)
- [playwright](https://playwright.dev/): used to setup and perform e2e tests for any web/browser pages and tools.

> [!CAUTION]
> Screenshot usage using `windows-screenshot-mcp-server` or `rs64-mcp` can be finicky.
>
> While Claude (*as of **September 2026***) can view pixels in the screenshots, it can miss things that are visually obvious to a human like visual glitches or rapidly flickering artifacts.
>
> (Good enough to be useful, not good enough to trust blindly)

## Tooling

[RenderDoc](https://renderdoc.org/) to debug graphics/rendering issues.

[rizin](https://rizin.re/) to assist in validating/checking the game's assembly.

[pj64](https://www.pj64-emu.com/nightly-builds) to pull memory dumps for checks and comparisons. (Development builds are recommended since they provide more ways to debug/validate *even though it performs slower*)

## Contributors

- **[terminalcommand](https://github.com/terminalcommand)**: Assisted in improving the Linux build process, fixed missing tool calls in the CMakeLists, fixed Wayland crashes on Linux, added borderless fullscreen argument, fixed deadlocks and development tooling for MacOS 26.2 and fixed MacOS crash issues.

- **[nandologia](https://github.com/nandologia)**: Tested and verified that the recomp works in Batocera, tested the multiplayer co-op component with Batocera and Mint together and provided fixes for segfaults and black screens.

- **[OmskInfo](https://github.com/OmskInfo)**: For testing and bringing in MacOS Big Sur support with additional graphics fixes.

- **[Xarishark](https://github.com/Xarishark)**: One of the main developers of RecompLauncher. Made the launcher leave Discord status to the game, so players don't see two.

## Testers

- **[gpeter12](https://github.com/gpeter12)**: Helped to test and verify that the recomp. works on Linux Mint 22.3 - Cinnamon 64-bit in addition to testing and verifying the 'setup.sh' to improve the build process for both developers & non-developers.

- **[AdrienMariez](https://github.com/AdrienMariez)**: Field tested RS64 Explorer Web Tool, finding issues, suggesting QOL features and helping to improve the workflow overall.

- **[straightxedge09](https://github.com/straightxedge09)**: For testing on MacOS and reporting issues related to mod loading.

- **[guy0nAbuffal0](https://github.com/guy0nAbuffal0)**: For reporting and testing a fix for PowerVR that negatively affected Android users.

- **[MichelN86](https://github.com/MichelN86)**: For reporting and testing fixes for RetroAchievements.

- **[hosseakm](https://github.com/hosseakm)**: For reporting, and helping to debug and validate a fix for a startup issue experience by linux users.

- **[Vinnems](https://github.com/Vinnems)**: For reporting anti-aliasing crash issues and a recomp issue in the Death Star Trench level, and sending the recording that reproduced it.

- **[envyeleven22](https://github.com/envyeleven22)**: For reporting a crash issue related to HOTAS controller rebinding and validated a fix while also giving feedback to improve control rebinds screen.

- **[Vladabdf](https://github.com/Vladabdf)**: For reporting the Any Craft, Any Mission mod failing to load and verifying the fix.

- **[JoHElB](https://github.com/JoHElB)**: For reporting a black screen after skipping an attract demo and verifying the fix.

- **[jimmkind](https://github.com/jimmkind)**: For reporting white models and text on Android phones with Mali GPUs and verifying the fix.

- **[alexanderzzx](https://github.com/alexanderzzx)**: For reporting the Android build closing at startup on Huawei phones, helping to debug it by testing diagnostic builds and sending their logs, and verifying the fix.

## Acknowledgements

- **[Dávid Pethes](https://github.com/dpethes/rerogue)**: the rerogue tools and the [satd.sk write-up](https://satd.sk/pages/rs/) documenting the PC build's HOB, HMT, HMP, and MORT formats, which the N64 build shares.
- **[jrra](https://github.com/jrra/rerogue)**: a community fork of rerogue.
- **[Tmcg2](https://github.com/Tmcg2/rogue_squadron64)**: started the companion decomp project.

## Notable Forks

- **[amazingalek](https://github.com/amazingalek)**'s [Web implementation](https://github.com/n64hub/RogueSquadron64Recomp-web) playable right -> **[HERE](https://n64hub.com/star-wars-rogue-squadron/)**
- **[bkacjios](https://github.com/bkacjios)**'s [port for the PocketGo S30](https://github.com/bkacjios/rs64recomp-s30)
- **[fyreatwill](https://github.com/fyreatwill/RogueSquadron64Recomp)**'s [macOS Port working off of my first attempt (LLE) branch](https://github.com/fyreatwill/RogueSquadron64Recomp) created through an autonomous loop

## License

The code in this repository (the host runtime, patches, hooks, mods, tools and docs) is licensed under [GPL-3.0](LICENSE).

The license covers only that code. **The game itself is not part of this project and is not covered by it:** this repository contains no ROM data, no game code and no game assets. The recompiled code is generated from the ROM at build time and is never committed. Release builds include that compiled code but no ROM data or game assets. You need a legally obtained copy of the game.

Star Wars and Rogue Squadron are trademarks of Lucasfilm Ltd. This is an unofficial hobby project with **no** association with, sponsorship by or endorsement from Nintendo, Disney, Lucasfilm (including Lucasfilm Games, formerly LucasArts), "Factor 5, Inc."/"Factor5 GmbH" or "Eggebrecht, Engel, Schmidt GbR".
