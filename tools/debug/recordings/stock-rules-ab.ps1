# Plays each level's solo recording twice in Release, once with its stock mission script and once with its stock mission rules
# (ROGUESQ_STOCK_RULES=1), and compares the ROGUESQ_LOG_MISSION lines. A level whose two logs match can be marked proven in stock_rules.h.
# Usage: .\tools\debug\recordings\stock-rules-ab.ps1 -Levels 3,1 [-Coop] [-Speed 16] [-Binary .\build\Release\RogueSquadron64Recomp.exe] [-Tag stockab]
# -Coop also runs run-mp-levels.ps1 -Mode sweep both ways and compares the host's and the client's logs.
param(
    [int[]]$Levels = 0..18,
    [switch]$Coop,
    [int]$Speed = 16,
    [string]$Binary = ".\build\Release\RogueSquadron64Recomp.exe",
    [string]$Tag = "stockab",
    [int]$Timeout = 240
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$exe = (Resolve-Path $Binary).Path
$outDir = Join-Path $root "dumps\$Tag"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$vars = "ROGUESQ_BOOT_TARGET", "ROGUESQ_LS_REPLAY", "ROGUESQ_FAKE_CONTROLLER", "ROGUESQ_SPEED", "ROGUESQ_AUDIO_GAIN", "ROGUESQ_UNFOCUSED", "ROGUESQ_LOG_MISSION", "ROGUESQ_STOCK_RULES"
$saved = @{}
foreach ($v in $vars) { $saved[$v] = [Environment]::GetEnvironmentVariable($v) }

# The level's solo recording: the newest <mission>_<yyyyMMdd_HHmmss>.rec, else one with a .hash baseline (as run-mp-levels.ps1 picks), else any
# (CHICKEN's agent-played run in ai/).
function Get-LevelRecording([int]$level) {
    $recordings = Join-Path $root "tools\debug\recordings"
    $folder = @(Get-ChildItem $recordings -Directory) + @(Get-ChildItem (Join-Path $recordings "ai") -Directory -ErrorAction SilentlyContinue) | Where-Object { $_.Name -match ("^{0:D2}-" -f $level) } | Select-Object -First 1
    if (-not $folder) { return $null }
    $rec = Get-ChildItem $folder.FullName -Filter "*.rec" | Where-Object { $_.Name -match "_\d{8}_\d{6}\.rec$" -and $_.Name -notmatch "_coop_client_" } | Sort-Object Name | Select-Object -Last 1
    if (-not $rec) { $rec = Get-ChildItem $folder.FullName -Filter "*.rec" | Where-Object { Test-Path "$($_.FullName).hash" } | Select-Object -First 1 }
    if (-not $rec) { $rec = Get-ChildItem $folder.FullName -Filter "*.rec" | Select-Object -First 1 }
    return $rec
}

# The [mission] lines of a log, in order, with their frames: the two runs must make the same calls on the same frames.
function Get-MissionLines([string]$log) {
    return @(Get-Content $log | Where-Object { $_.StartsWith("[mission] ") })
}

# The first line where two lists differ, or $null when they match.
function Get-FirstDifference($a, $b) {
    $n = [Math]::Max($a.Count, $b.Count)
    for ($i = 0; $i -lt $n; $i++) {
        $x = if ($i -lt $a.Count) { $a[$i] } else { "(end)" }
        $y = if ($i -lt $b.Count) { $b[$i] } else { "(end)" }
        if ($x -ne $y) { return "line $($i + 1): stock '$x' / rules '$y'" }
    }
    return $null
}

function Invoke-Replay($rec, [int]$level, [int]$craft, [string]$log, [bool]$rules) {
    $env:ROGUESQ_BOOT_TARGET = "level:$level,$craft"
    $env:ROGUESQ_LS_REPLAY = $rec.FullName
    $env:ROGUESQ_FAKE_CONTROLLER = "1"
    $env:ROGUESQ_SPEED = "$Speed"
    $env:ROGUESQ_AUDIO_GAIN = "0"
    $env:ROGUESQ_UNFOCUSED = "1"
    $env:ROGUESQ_LOG_MISSION = "1"
    $env:ROGUESQ_STOCK_RULES = if ($rules) { "1" } else { $null }
    $p = Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe) -RedirectStandardError $log -RedirectStandardOutput "$log.out" -PassThru
    $deadline = (Get-Date).AddSeconds($Timeout)

    # Only this instance is closed, by its PID: when the replay ends, or when the mission ends early (the menu overlay loads after it).
    while (-not $p.HasExited) {
        Start-Sleep -Milliseconds 1500
        $text = Get-Content $log -Raw -ErrorAction SilentlyContinue
        $inMission = if ($text) { $text.IndexOf("state=mission") } else { -1 }
        $menu = if ($inMission -ge 0) { $text.IndexOf("load_overlays(rom=0x0010C2D0", $inMission) } else { -1 }
        $why = if ($menu -ge 0) { "(mission ended before the recording)" } elseif ((Get-Date) -gt $deadline) { "(timed out)" } else { $null }

        # The game holds its log open, so it is closed first and the note written after it exits.
        if ($why) {
            Stop-Process -Id $p.Id -ErrorAction SilentlyContinue
            $p.WaitForExit(10000) | Out-Null
            Add-Content $log $why -ErrorAction SilentlyContinue
            break
        }
    }

    Remove-Item "$log.out" -ErrorAction SilentlyContinue
}

$rows = @()
try {
    foreach ($level in $Levels) {
        $rec = Get-LevelRecording $level
        if (-not $rec) { $rows += [pscustomobject]@{ level = $level; solo = "no recording"; coop = "" }; continue }
        $head = Get-Content $rec.FullName -TotalCount 20
        $craft = [int](($head | Where-Object { $_ -match '^craft=(\d+)$' } | ForEach-Object { $Matches[1] }) | Select-Object -First 1)
        $stockLog = Join-Path $outDir ("lv{0:D2}-stock.log" -f $level)
        $rulesLog = Join-Path $outDir ("lv{0:D2}-rules.log" -f $level)
        Invoke-Replay $rec $level $craft $stockLog $false
        Invoke-Replay $rec $level $craft $rulesLog $true
        $a = Get-MissionLines $stockLog
        $b = Get-MissionLines $rulesLog
        $diff = Get-FirstDifference $a $b
        $solo = if ($diff) { $diff } elseif ($a.Count -eq 0) { "no mission lines" } else { "ok ($($a.Count) lines)" }
        $coopResult = ""
        if ($Coop -and -not $diff) {
            $runs = @{}
            foreach ($mode in "stock", "rules") {
                $env:ROGUESQ_LOG_MISSION = "1"
                $env:ROGUESQ_STOCK_RULES = if ($mode -eq "rules") { "1" } else { $null }
                & (Join-Path $root "tools\debug\lockstep\run-mp-levels.ps1") -Mode sweep -Levels $level -Tag "$Tag-$mode" -Binary $Binary | Out-Null
                $runs[$mode] = ("{0}-sweep-{1:D2}" -f "$Tag-$mode", $level)
            }
            $coopResult = "ok"
            foreach ($role in "host", "client") {
                $x = Get-MissionLines (Join-Path $root "logs\mp\$($runs.stock)\$role\run.log")
                $y = Get-MissionLines (Join-Path $root "logs\mp\$($runs.rules)\$role\run.log")
                $d = Get-FirstDifference $x $y
                if ($d) { $coopResult = "$role $d"; break }
            }
        }
        $rows += [pscustomobject]@{ level = $level; solo = $solo; coop = $coopResult }
        Write-Host ("lv {0}: solo {1}{2}" -f $level, $solo, $(if ($coopResult) { "; co-op $coopResult" } else { "" }))
    }
} finally {
    foreach ($v in $vars) { [Environment]::SetEnvironmentVariable($v, $saved[$v]) }
}

$rows | Format-Table -AutoSize | Out-String -Width 400 | Write-Host
