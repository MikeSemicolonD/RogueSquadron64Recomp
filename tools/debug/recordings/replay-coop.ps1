# Replays each side of a recorded co-op pair alone, without the other player, and compares its state hashes with the ones saved while it was recorded.
# Usage: .\tools\debug\lockstep\run-mp.ps1 -Tag a -Record ...; .\tools\debug\recordings\replay-coop.ps1 -Tag a [-Side host] [-Binary .\build\Release\RogueSquadron64Recomp.exe] [-Speed 4] [-Timeout 300]
# Each side replays from its own folder under logs\mp\<tag>, so it gets the settings, save and gameplay mods it was recorded with. Exits 1 when a side differs.
param(
    [Parameter(Mandatory = $true)][string]$Tag,
    [ValidateSet("both", "host", "client")][string]$Side = "both",
    [string]$Binary = ".\build\Release\RogueSquadron64Recomp.exe",
    [int]$Speed = 4,
    [int]$Timeout = 300
)

$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$bin = (Resolve-Path $Binary).Path
$compare = Join-Path $PSScriptRoot "compare_hashes.py"
$sides = if ($Side -eq "both") { "host", "client" } else { @($Side) }
$vars = "ROGUESQ_BOOT_TARGET", "ROGUESQ_FAKE_CONTROLLER", "ROGUESQ_AUDIO_GAIN", "ROGUESQ_LS_REPLAY", "ROGUESQ_LS_HASH_OUT", "ROGUESQ_SPEED", "ROGUESQ_UNFOCUSED", "ROGUESQ_FULLSCREEN", "ROGUESQ_TRUST_MODS", "ROGUESQ_MP_TEST"
$saved = @{}
foreach ($v in $vars) { $saved[$v] = [Environment]::GetEnvironmentVariable($v) }

$procs = @{}
$failed = $false

try {
    foreach ($s in $sides) {
        $dir = Join-Path $root "logs\mp\$Tag\$s"
        $rec = Join-Path $dir "session.rec"
        if (-not (Test-Path $rec)) { Write-Host "$s  no recording ($rec)"; $failed = $true; continue }
        # The co-op mod comes from the exe's folder, so a replay tests the build it runs.
        Copy-Item (Join-Path (Split-Path $bin) "mods\multiplayer-native") (Join-Path $dir "mods") -Recurse -Force
        $head = @{}
        Get-Content $rec -TotalCount 40 | ForEach-Object { if ($_ -match '^(\w+)=(.*)$') { $head[$Matches[1]] = $Matches[2] } }
        $env:ROGUESQ_BOOT_TARGET = "level:$($head.level),$($head.craft)"
        $env:ROGUESQ_FAKE_CONTROLLER = "1"
        $env:ROGUESQ_AUDIO_GAIN = "0"
        $env:ROGUESQ_LS_REPLAY = $rec
        $env:ROGUESQ_LS_HASH_OUT = Join-Path $dir "session.replay.hash"
        $env:ROGUESQ_SPEED = "$Speed"
        $env:ROGUESQ_UNFOCUSED = "1"
        $env:ROGUESQ_FULLSCREEN = "0"
        $env:ROGUESQ_TRUST_MODS = "1"

        # A scripted pair's events (a forced win, a death) come from outside the game, so they are not in the recording. Its quit is: the link's end.
        $steps = Join-Path $dir "test_steps.txt"
        $env:ROGUESQ_MP_TEST = if (Test-Path $steps) { ((Get-Content $steps -Raw).Trim() -split "," | Where-Object { $_ -and $_ -notmatch "^quit@" }) -join "," } else { $null }
        $procs[$s] = Start-Process -FilePath $bin -WorkingDirectory $dir -PassThru -RedirectStandardError (Join-Path $dir "replay.log") -RedirectStandardOutput (Join-Path $dir "replay.stdout.log")
    }

    $until = (Get-Date).AddSeconds($Timeout)

    foreach ($s in $procs.Keys) {
        $left = [Math]::Max(1, [int]($until - (Get-Date)).TotalMilliseconds)
        if (-not $procs[$s].WaitForExit($left)) { Write-Host "$s  timed out"; Stop-Process -Id $procs[$s].Id; $failed = $true }
    }
} finally {
    foreach ($v in $vars) { [Environment]::SetEnvironmentVariable($v, $saved[$v]) }
}

foreach ($s in $procs.Keys) {
    $dir = Join-Path $root "logs\mp\$Tag\$s"
    $result = python -I $compare (Join-Path $dir "session.rec.hash") (Join-Path $dir "session.replay.hash") | Select-Object -Last 1
    Write-Host "$s  $result"
    if ($result -notmatch "^IDENTICAL") { $failed = $true }
}

exit $(if ($failed) { 1 } else { 0 })
