# Builds every release package locally into <OutDir>/<version>/ (default build/packages): Windows x64 and x86 zips, Linux x64, arm64, armhf and i386 tarballs plus AppImages and Flatpaks (WSL), the universal macOS .app zip (WSL), the Android APK, and RecompModTool and the relay server for Windows x64 and Linux x64, then a SHA256SUMS.txt over the folder. The full output goes to <OutDir>/<version>.log.
# Usage: .\tools\release\bundle-release.ps1 [-Version v1.2] [-OutDir %USERPROFILE%\Desktop\rs64-release] [-Only windows-x64,windows-x86,linux-x64,linux-arm64,linux-armhf,linux-i386,macos,android,modtool,relay] [-WslDistro Ubuntu-24.04] [-ShaderCache fresh|reuse] [-PreRelease]
# -PreRelease builds a test package to hand to one person: named v<VERSION>-pre-release.<commit> (-dirty with uncommitted changes) in build/packages/pre-release, Windows x64 and a reused shader cache unless given.
# Windows zips are staged fresh (exe, DLLs, mods from mods/platforms.json), so ROMs, saves and stale mods in build*/dist never ship.
param(
    [string]$Version = "",
    [string]$OutDir = "",
    [string[]]$Only = @("windows-x64", "windows-x86", "linux-x64", "linux-arm64", "linux-armhf", "linux-i386", "macos", "android", "modtool", "relay"),
    [string]$WslDistro = "Ubuntu-24.04",
    [ValidateSet("fresh", "reuse")][string]$ShaderCache = "fresh",
    [switch]$PreRelease
)
$ErrorActionPreference = "Stop"
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Set-Location $repo
if ($PreRelease) {
    if (-not $PSBoundParameters.ContainsKey("Only")) { $Only = @("windows-x64") }
    if (-not $PSBoundParameters.ContainsKey("ShaderCache")) { $ShaderCache = "reuse" }
    if ($OutDir -eq "") { $OutDir = "build\packages\pre-release" }
    if ($Version -eq "") {
        $dirty = if (git status --porcelain --ignore-submodules=none) { "-dirty" } else { "" }
        $Version = "v" + (Get-Content VERSION -TotalCount 1).Trim() + "-pre-release." + (git rev-parse --short HEAD).Trim() + $dirty
    }
}
if ($Version -eq "") { $Version = "v" + (Get-Content VERSION -TotalCount 1).Trim() }
# A single comma-separated string from a VS Code prompt arrives as one element.
$Only = $Only -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" }
if ($OutDir -eq "") { $OutDir = Join-Path $repo "build\packages" }
$OutDir = [Environment]::ExpandEnvironmentVariables($OutDir)
if (-not [IO.Path]::IsPathRooted($OutDir)) { $OutDir = Join-Path $repo $OutDir }
$out = Join-Path $OutDir $Version
New-Item -ItemType Directory -Force -Path $out | Out-Null

# Beside the version folder, so the log is neither checksummed nor uploaded with the packages.
$log = "$out.log"
Start-Transcript -Path $log -Force | Out-Null

$results = @()
$shaderCacheDir = Join-Path $env:TEMP "rs64-bundle-shader-cache"
# Reuse keeps the compiled shaders and still runs the precompile, which skips what is cached and finishes an interrupted cache.
Remove-Item -Force "$shaderCacheDir.done" -ErrorAction SilentlyContinue
if ($ShaderCache -eq "fresh") { Remove-Item -Recurse -Force $shaderCacheDir -ErrorAction SilentlyContinue }

function Invoke-Checked([string]$what, [scriptblock]$block) {
    # Windows PowerShell turns native stderr (progress, warnings) into errors under Stop, so only the exit code decides; Out-Host keeps tool output out of callers' return values.
    $ErrorActionPreference = "Continue"
    & $block 2>&1 | ForEach-Object { "$_" } | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" }
}

function Invoke-Wsl([string]$script) {
    # Windows PowerShell mangles quotes in native arguments, so the script travels base64-encoded.
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script))
    wsl.exe -d $WslDistro -e bash -lc "echo $b64 | base64 -d | bash -l"
}

# Throws when a zip package (Windows zip, macOS zip, Android APK) ships the MCP bridge, a ROM, saves, settings or pending mods, or mods other than mods/platforms.json lists.
function Test-ZipPackage([string]$file, [string]$platform) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $modsAt = @{ windows = "mods/"; macos = ".app/Contents/Resources/mods/"; android = "assets/mods/" }[$platform]
    $exeAt = @{ windows = "RogueSquadron64Recomp.exe"; macos = ".app/Contents/MacOS/RogueSquadron64Recomp"; android = "lib/arm64-v8a/libmain.so" }[$platform]
    $zip = [IO.Compression.ZipFile]::OpenRead($file)
    try {
        $names = @($zip.Entries | ForEach-Object { $_.FullName -replace '\\', '/' })
        $problems = @()
        $shipped = @($names | ForEach-Object { $i = $_.IndexOf($modsAt); if ($i -ge 0) { $_.Substring($i + $modsAt.Length).Split('/')[0] } } | Where-Object { $_ -and $_ -ne "index.txt" } | Sort-Object -Unique)
        $listed = @((Get-Content mods\platforms.json -Raw | ConvertFrom-Json).($(if ($platform -eq "android") { "android" } else { "desktop" })) | Where-Object { $_ -ne "steam-relay" })

        # An APK built with the Discord SDK (app/libs/discord_partner_sdk.aar) adds the discord-status mod.
        if ($platform -eq "android" -and $names -contains "lib/arm64-v8a/libdiscord_bridge.so") { $listed += "discord-status" }
        $listed = @($listed | Sort-Object -Unique)
        $diff = Compare-Object $listed $shipped
        if ($diff) { $problems += "mods differ from platforms.json: " + (($diff | ForEach-Object { $(if ($_.SideIndicator -eq "<=") { "missing " } else { "unlisted " }) + $_.InputObject }) -join ", ") }
        $bad = @($names | Where-Object { $_ -match '(?i)\.(z64|n64|v64)$|(^|/)(saves|mods_pending)/|(^|/)mods\.json$' -or ($_ -match '(^|/)roguesq_[^/]*\.json$' -and $_ -notmatch '(^|/)(mods|video-presets)/') })
        if ($bad) { $problems += "must not ship: " + ($bad[0..2] -join ", ") }
        $exe = $zip.Entries | Where-Object { ($_.FullName -replace '\\', '/').EndsWith($exeAt) } | Select-Object -First 1
        if (-not $exe) {
            $problems += "no $exeAt"
        } else {
            $ms = New-Object IO.MemoryStream
            $s = $exe.Open()
            $s.CopyTo($ms)
            $s.Close()
            # The bridge's own method name, compiled in only with RS64_MCP.
            if ([Text.Encoding]::ASCII.GetString($ms.ToArray()).Contains("rdram_read")) { $problems += "the game was built with the MCP bridge" }
        }
        if ($platform -eq "windows" -and $names -notcontains "recomplauncher.json") { $problems += "no recomplauncher.json" }
        # The game asks the player before it loads a library this list doesn't have.
        if ($platform -ne "android") {
            $listAt = $modsAt -replace 'mods/$', 'shipped_libraries.txt'
            $entry = $zip.Entries | Where-Object { ($_.FullName -replace '\\', '/').EndsWith($listAt) } | Select-Object -First 1
            $text = if ($entry) { $r = New-Object IO.StreamReader($entry.Open()); $r.ReadToEnd(); $r.Close() } else { "" }
            $sha = [Security.Cryptography.SHA256]::Create()
            foreach ($lib in $zip.Entries | Where-Object { ($_.FullName -replace '\\', '/').Contains($modsAt) -and $_.FullName -match '\.(dll|dylib)$' }) {
                $s = $lib.Open()
                $hash = [BitConverter]::ToString($sha.ComputeHash($s)).Replace("-", "").ToLower()
                $s.Close()
                if (-not $text.Contains($hash)) { $problems += "$($lib.Name) is not in shipped_libraries.txt" }
            }
        }
        if ($problems) { throw "$(Split-Path $file -Leaf): $($problems -join '; ')" }
    }
    finally { $zip.Dispose() }
}

# Runs tools/release/linux/test-package.sh (no boot) on a Linux package in WSL.
function Test-LinuxPackage([string]$file) {
    $wslFile = (wsl.exe -d $WslDistro -e wslpath -a ($file -replace '\\', '/')).Trim()
    Invoke-Checked "test $(Split-Path $file -Leaf)" { Invoke-Wsl ('bash "$(wslpath -a ''' + ($repo -replace '\\', '/') + ''')/tools/release/linux/test-package.sh" ' + "'$wslFile'") }
}

function Build-Windows([string]$arch, [string]$buildDir, [string]$cmakeArch) {
    if (-not (Test-Path "$buildDir\CMakeCache.txt")) {
        Invoke-Checked "configure $arch" { cmake -B $buildDir -G "Visual Studio 17 2022" -A $cmakeArch -T ClangCL "-DN64RECOMP_EXE=$repo/build/Debug/N64Recomp.exe" }
    }

    # The "Release, MCP" task leaves RS64_MCP=ON in the cache; AUTO keeps the bridge out of Release. Releases ship with VR, which starts flat without a headset.
    Invoke-Checked "reset MCP $arch" { cmake -B $buildDir -DRS64_MCP=AUTO -DRS64_OPENXR=ON }
    Invoke-Checked "build $arch" { cmake --build $buildDir --config Release --target RogueSquadron64Recomp }
    $stage = Join-Path $env:TEMP "rs64-bundle-$arch"
    if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
    New-Item -ItemType Directory -Path $stage | Out-Null
    foreach ($f in "RogueSquadron64Recomp.exe", "SDL2.dll", "dxil.dll", "dxcompiler.dll") { Copy-Item "$buildDir\dist\$f" $stage }
    Invoke-Checked "stage mods $arch" { cmake -DSRC="$repo/mods" -DDST="$stage/mods" -DPLATFORM=desktop -DBUILT="$repo/$buildDir/built_mods/Release" -P "$repo/tools/mods/stage_mods.cmake" }
    Remove-Item -Recurse -Force "$stage\mods\steam-relay" -ErrorAction SilentlyContinue
    Invoke-Checked "list libraries $arch" { cmake -DMODS="$stage/mods" -DOUT="$stage/shipped_libraries.txt" -P "$repo/tools/mods/list_libraries.cmake" }
    # Shader bytecode doesn't depend on the CPU architecture, so the first Windows build of a run compiles the cache and the other reuses it.
    if (-not (Test-Path "$shaderCacheDir.done")) {
        $env:PLUME_D3D11_SHADER_CACHE = $shaderCacheDir
        Invoke-Checked "D3D11 shader cache $arch" { & "$stage\RogueSquadron64Recomp.exe" --precompile-d3d11-shaders "$repo\tools\d3d11\shader_combos.txt" 2>&1 | ForEach-Object {
            if ("$_" -match '^\[d3d11-precompile\] (\d+) / (\d+)$') { Write-Progress -Activity "D3D11 shader cache" -Status "$($Matches[1]) / $($Matches[2])" -PercentComplete (100 * [int]$Matches[1] / [int]$Matches[2]) } else { "$_" }
        } }
        Write-Progress -Activity "D3D11 shader cache" -Completed
        Remove-Item Env:PLUME_D3D11_SHADER_CACHE
        New-Item -ItemType File "$shaderCacheDir.done" -Force | Out-Null
    }

    Copy-Item -Path $shaderCacheDir -Destination "$stage\d3d11_shader_cache" -Recurse
    Copy-Item ci\release-readme.txt "$stage\README.txt"
    Copy-Item LICENSE "$stage\LICENSE.txt"
    Copy-Item NOTICES.txt "$stage\NOTICES.txt"
    Copy-Item recomplauncher.json "$stage\recomplauncher.json"

    # Tells RecompLauncher to install mods into the game's own mods folder, where this always-portable build loads them.
    New-Item -ItemType File "$stage\portable.txt" -Force | Out-Null
    Copy-Item -Recurse licenses "$stage\licenses"
    Copy-Item -Recurse video-presets "$stage\video-presets"
    $zip = Join-Path $out "RogueSquadron64Recomp-windows-$arch-$Version.zip"
    Compress-Archive -Path "$stage\*" -DestinationPath $zip -Force
    Remove-Item -Recurse -Force $stage
    Test-ZipPackage $zip "windows"
    return $zip
}

foreach ($target in $Only) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        switch ($target) {
            "windows-x64" { $file = Build-Windows "x64" "build" "x64" }
            "windows-x86" { $file = Build-Windows "x86" "build-x86" "Win32" }
            "linux-x64" {
                $file = Join-Path $out "RogueSquadron64Recomp-linux-x64-$Version.tar.xz"
                $wslOut = (wsl.exe -d $WslDistro -e wslpath -a ($file -replace '\\', '/')).Trim()
                # The smoke test configures this build with RS64_MCP=ON, and that sticks: AUTO keeps the bridge out, as on Windows.
                $script = 'set -e; cd "$(wslpath -a ''' + ($repo -replace '\\', '/') + ''')"; ' +
                    'cmake -S . -B "$HOME/rs64-build-release" -G Ninja -DCMAKE_BUILD_TYPE=Release -DRS64_OPENXR=ON -DRS64_MCP=AUTO; ' +
                    'cmake --build "$HOME/rs64-build-release" --target RogueSquadron64Recomp -j"$(nproc)"; ' +
                    "bash tools/release/package-linux.sh '$wslOut' `"`$HOME/rs64-build-release`"; " +
                    "bash tools/release/linux/make-appimage.sh '$wslOut' x86_64 '$($wslOut.Substring(0, $wslOut.LastIndexOf('/')))/RogueSquadron64Recomp-$Version-x86_64.AppImage'; " +
                    "if command -v flatpak-builder >/dev/null; then bash tools/release/linux/make-flatpak.sh '$wslOut' x86_64 '$($wslOut.Substring(0, $wslOut.LastIndexOf('/')))/RogueSquadron64Recomp-$Version-x86_64.flatpak'; fi"
                Invoke-Checked "linux-x64" { Invoke-Wsl $script }
                Test-LinuxPackage $file
                Test-LinuxPackage (Join-Path $out "RogueSquadron64Recomp-$Version-x86_64.AppImage")
            }
            { $_ -in "linux-arm64", "linux-armhf", "linux-i386" } {
                $arch = $target -replace '^linux-', ''
                $file = Join-Path $out "RogueSquadron64Recomp-linux-$arch-$Version.tar.xz"
                $wslOutDir = (wsl.exe -d $WslDistro -e wslpath -a ($out -replace '\\', '/')).Trim()
                $script = "RS64_VERSION='$Version' " + 'bash "$(wslpath -a ''' + ($repo -replace '\\', '/') + ''')/tools/release/linux/cross-build.sh" ' + "$arch Release '$wslOutDir'"
                Invoke-Checked $target { Invoke-Wsl $script }
                Test-LinuxPackage $file
                Test-LinuxPackage (Join-Path $out "RogueSquadron64Recomp-$Version-$(@{ arm64 = 'aarch64'; armhf = 'armhf'; i386 = 'i686' }[$arch]).AppImage")
            }
            "macos" {
                $file = Join-Path $out "RogueSquadron64Recomp-macos-$Version.zip"
                $wslOut = (wsl.exe -d $WslDistro -e wslpath -a ($file -replace '\\', '/')).Trim()
                $script = 'set -e; cd "$(wslpath -a ''' + ($repo -replace '\\', '/') + ''')"; ' +
                    'bash tools/release/macos/cross-build.sh arm64 Release; bash tools/release/macos/cross-build.sh x86_64 Release; ' +
                    "bash tools/release/macos/package.sh '$wslOut' `"`$HOME/rs64-build-macos-arm64-release`" `"`$HOME/rs64-build-macos-x86_64-release`""
                Invoke-Checked "macos" { Invoke-Wsl $script }
                Test-ZipPackage $file "macos"
            }
            "android" {
                Push-Location android
                try { Invoke-Checked "android" { .\gradlew.bat assembleRelease --console=plain } } finally { Pop-Location }
                $apk = Get-ChildItem android\app\build\outputs\apk\release\*.apk | Select-Object -First 1
                $file = Join-Path $out "RogueSquadron64Recomp-android-arm64-$Version.apk"
                Copy-Item $apk.FullName $file
                Test-ZipPackage $file "android"
            }
            "modtool" {
                & "$PSScriptRoot\package-modtool.ps1" -Version $Version -OutDir (Split-Path $out -Parent) -WslDistro $WslDistro | Out-Host
                Set-Location $repo
                $file = Join-Path $out "RecompModTool-windows-x64-$Version.zip"
            }
            "relay" {
                Invoke-Checked "configure relay" { cmake -S relay-server -B build-relay -G "Visual Studio 17 2022" -A x64 }
                Invoke-Checked "build relay" { cmake --build build-relay --config Release --target rs64_relay }
                $stage = Join-Path $env:TEMP "rs64-bundle-relay"
                if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
                New-Item -ItemType Directory -Path $stage | Out-Null
                Copy-Item build-relay\Release\rs64_relay.exe $stage
                Copy-Item docs\guides\relay-server.md "$stage\README.md"
                Copy-Item LICENSE "$stage\LICENSE.txt"
                Copy-Item mods\multiplayer-native\lib\enet6\LICENSE "$stage\LICENSE-enet6.txt"
                $file = Join-Path $out "rs64_relay-windows-x64-$Version.zip"
                Compress-Archive -Path "$stage\*" -DestinationPath $file -Force
                Remove-Item -Recurse -Force $stage
                $wslOut = (wsl.exe -d $WslDistro -e wslpath -a ($out -replace '\\', '/')).Trim()
                $script = 'set -e; cd "$(wslpath -a ''' + ($repo -replace '\\', '/') + ''')"; ' +
                    'cmake -S relay-server -B "$HOME/rs64-build-relay" -DCMAKE_BUILD_TYPE=Release; ' +
                    'cmake --build "$HOME/rs64-build-relay" --target rs64_relay -j"$(nproc)"; ' +
                    'stage="$(mktemp -d)"; cp "$HOME/rs64-build-relay/rs64_relay" "$stage/"; cp docs/guides/relay-server.md "$stage/README.md"; ' +
                    'cp LICENSE "$stage/LICENSE.txt"; cp mods/multiplayer-native/lib/enet6/LICENSE "$stage/LICENSE-enet6.txt"; ' +
                    "tar -czf '$wslOut/rs64_relay-linux-x64-$Version.tar.gz' -C `"`$stage`" .; rm -rf `"`$stage`""
                Invoke-Checked "relay linux-x64" { Invoke-Wsl $script }
            }
            default { throw "unknown target '$target'" }
        }
        $results += [PSCustomObject]@{ Target = $target; Outcome = "OK"; File = (Split-Path $file -Leaf); MB = [Math]::Round((Get-Item $file).Length / 1MB, 1); Min = [Math]::Round($sw.Elapsed.TotalMinutes, 1) }
    }
    catch {
        $results += [PSCustomObject]@{ Target = $target; Outcome = "FAILED"; File = $_.Exception.Message; MB = 0; Min = [Math]::Round($sw.Elapsed.TotalMinutes, 1) }
    }
}

# RecompLauncher reads the manifest from the release's own assets, not from inside the packages.
Copy-Item recomplauncher.json $out

# Same format as `sha256sum`, so `sha256sum -c SHA256SUMS.txt` verifies it.
Get-ChildItem $out -File | Where-Object { $_.Name -ne "SHA256SUMS.txt" } | Sort-Object Name |
    ForEach-Object { "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())  $($_.Name)" } |
    Set-Content (Join-Path $out "SHA256SUMS.txt") -Encoding ascii

$results | Format-Table -AutoSize
Write-Host "Packages in $out"
Write-Host "Log: $log"
Stop-Transcript | Out-Null
if ($results | Where-Object { $_.Outcome -ne "OK" }) { exit 1 }
