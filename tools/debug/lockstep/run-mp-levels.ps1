# Ghost co-op pair (run-mp.ps1) on every level's solo recording, both sides flying it, then a summary of how each mission ended.
# Usage: .\tools\debug\lockstep\run-mp-levels.ps1 [-Mode sweep|deaths|complete|lobby] [-Levels 0,16] [-Tag mplv] [-Speed 4] [-Port 27064] [-Binary .\build\Release\RogueSquadron64Recomp.exe]
#   sweep:    both sides invincible; the host ends the mission (success) when its recording runs out, in case co-op drift kept it from finishing.
#   deaths:   the host invincible, the client shot down at 20/35/50% of the recording (the host's puppet dies and respawns each time), then the host fails the mission at 65%;
#             passes only when each death was ruled on (a life spent, or out on a level without lives), nothing faulted and the client ends on the host's result.
#   complete: the host replays its recording as a solo replay does and ignores the client's world messages (run-mp.ps1 -HostReplay -HostSolo), the client invincible, no scripted end;
#             passes only when the host's mission ends in success, so a level that fails shows where the puppet alone still changes the mission.
#   lobby:    through the real menus, nobody pressing anything after the craft picks: hangar, mission, a scripted success at frame 200, both continue the debrief;
#             passes only when both sides flew the mission, ended it in success and are back on mission select.
# Runs side by side need their own -Tag and -Port.
# Otherwise a side passes when its mission end reaches a front-end screen; writes logs\mp\<tag>-<mode>-summary.csv and exits 1 if any level fails.
param(
    [ValidateSet("sweep", "deaths", "complete", "lobby")][string]$Mode = "sweep",
    [int[]]$Levels = 0..18,
    [string]$Tag = "mplv",
    [int]$Speed = 4,
    [int]$Port = 27064,
    [string]$Binary = ".\build\Release\RogueSquadron64Recomp.exe",
    [int]$Timeout = 900,
    # Each side's frame rate (run-mp.ps1 -HostHz / -ClientHz); runs at 1x. Not for complete, whose host replays at its recording's rate.
    [int]$HostHz = 0,
    [int]$ClientHz = 0
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$recs = Join-Path $root "tools\debug\recordings"
$rows = @()
foreach ($level in $Levels) {
    $folder = Get-ChildItem $recs -Directory | Where-Object { $_.Name -match ("^{0:D2}-" -f $level) } | Select-Object -First 1
    # The level's solo recording: the newest <mission>_<yyyyMMdd_HHmmss>.rec, named after the level's folder where there is one, else one with a .hash baseline.
    $own = ($folder.Name -replace '^\d+-', '') -replace '-', '_'
    # A recording above 30 Hz only works for complete, where the host replays it at its own rate: elsewhere its input would play one line per 30 Hz frame.
    $dated = Get-ChildItem $folder.FullName -Filter "*.rec" | Where-Object { $_.Name -match "_\d{8}_\d{6}\.rec$" -and $_.Name -notmatch "_coop_client_" }
    $fast = @($dated | Where-Object { (Get-Content $_.FullName -TotalCount 40) -match "^hz=(?!30$)" } | ForEach-Object FullName)
    $rec = $dated | Where-Object { $Mode -eq "complete" -or $_.FullName -notin $fast } | Sort-Object { $_.Name -like "${own}_*" }, Name | Select-Object -Last 1
    if (-not $rec) { $rec = Get-ChildItem $folder.FullName -Filter "*.rec" | Where-Object { Test-Path "$($_.FullName).hash" } | Select-Object -First 1 }
    $frames = [int]((Get-Content $rec.FullName -Tail 1) -split " ")[0] + 1
    $pad = $rec.FullName.Substring($root.Length + 1)
    # The client follows the clock while a high-rate host is held back by its frame rate, so those run at 1x to keep the two worlds close.
    $runSpeed = if ($rec.FullName -in $fast -or $HostHz -gt 0 -or $ClientHz -gt 0) { 1 } else { $Speed }
    $run = "$Tag-$Mode-{0:D2}" -f $level
    $runArgs = @{ Tag = $run; HostPad = $pad; ClientPad = $pad; Speed = $runSpeed; Binary = $Binary; Timeout = $Timeout; Port = $Port; HostInvincible = $true; TestLives = 9; HostHz = $HostHz; ClientHz = $ClientHz }
    if ($Mode -eq "complete") {
        $runArgs.Remove("HostInvincible")
        $runArgs.ClientInvincible = $true
        $runArgs.HostReplay = $true
        $runArgs.HostSolo = $true
    } elseif ($Mode -eq "lobby") {
        $runArgs += @{ Lobby = $true; Level = $level; TestUnlock = 18; HostWatch = $true; ClientWatch = $true; HostSkipCrawl = $true; ClientInvincible = $true; TestEnd = "200:1"; HostContinue = 60; ClientContinue = 120 }
    } elseif ($Mode -eq "sweep") {
        $runArgs.ClientInvincible = $true
        $runArgs.TestEnd = "${frames}:1"
    } else {
        $runArgs.ClientDie = (20, 35, 50 | ForEach-Object { [int]($frames * $_ / 100) }) -join ","
        $runArgs.TestEnd = "$([int]($frames * 0.65)):2"
    }
    "== level $level ($($rec.Name), $frames frames)"
    $lines = & (Join-Path $PSScriptRoot "run-mp.ps1") @runArgs 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $lines | Select-Object -Last 12
    $end = @{}
    foreach ($role in "host", "client") {
        $m = $lines | Select-String "^$role mission end: (.*)$" | Select-Object -Last 1
        $end[$role] = if ($m) { $m.Matches[0].Groups[1].Value } else { "no result" }
    }
    $ended = Select-String -Path (Join-Path $root "logs\mp\$run\host\run.log") -Pattern "\[ghost\] mission ended: result (\d+)" -ErrorAction SilentlyContinue | Select-Object -Last 1
    $hostResult = if ($ended) { [int]$ended.Matches[0].Groups[1].Value } else { -1 }
    $clientLog = Join-Path $root "logs\mp\$run\client\run.log"
    $clientEnded = Select-String -Path $clientLog -Pattern "\[ghost\] mission ended: result (\d+)" -ErrorAction SilentlyContinue | Select-Object -Last 1
    $clientResult = if ($clientEnded) { [int]$clientEnded.Matches[0].Groups[1].Value } else { -1 }
    $ok =if ($Mode -eq "complete") { $code -ne 2 -and $hostResult -eq 1 -and $end.client -like "menu.*" } else { $code -ne 2 -and $end.host -like "menu.*" -and $end.client -like "menu.*" }
    # deaths: each client death is ruled on (a life sent to the host, or out on a level without lives, such as Beggar's Canyon) and the client ends on the host's result.
    if ($Mode -eq "deaths") {
        $faulted = Select-String -Path (Join-Path $root "logs\mp\$run\*\run.log") -Pattern "SEH caught|Access violation" -Quiet
        $handled = Select-String -Path $clientLog -Pattern "life lost \(sent to host\)|out, spectating" -Quiet
        $ok = $ok -and -not $faulted -and $handled -and $clientResult -eq $hostResult
    }
    if ($Mode -eq "lobby") {
        $back = "host", "client" | Where-Object { (Get-Content (Join-Path $root "logs\mp\$run\$_\run.log") -Raw) -match "(?s)\[ghost\] mission ended.*\[gamestate\] -> menu\.level_select" }
        $ok = $ok -and $hostResult -eq 1 -and $clientResult -eq 1 -and @($back).Count -eq 2
    }
    $rows += [pscustomobject]@{ level = $level; recording = $rec.Name; host_result = $hostResult; client_result = $clientResult; host = $end.host; client = $end.client; result = $(if ($ok) { "ok" } else { "FAIL" }) }
}
$summary = Join-Path $root "logs\mp\$Tag-$Mode-summary.csv"
$rows | Export-Csv -NoTypeInformation -Path $summary
$rows | Format-Table -AutoSize | Out-String
"summary: $summary"
if ($rows | Where-Object { $_.result -ne "ok" }) { exit 1 }
exit 0
