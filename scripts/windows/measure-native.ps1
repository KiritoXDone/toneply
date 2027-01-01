#requires -Version 7.0
# .\scripts\windows\measure-native.ps1 [-Nsh C:\tools\nsh.exe]
# .\scripts\windows\measure-native.ps1 -Extended [-OutputPath .\win-perf.json]
# Run from a desktop session with the NSH 0.12.0 Windows dependencies cached.
# Leave the windows alone. Default ~47 s. Extended builds once and runs three
# fresh processes (~10 min total), emitting JSON to a new file or stdout.
# Windows working set and private bytes are separate. CPU 100% = one core.
[CmdletBinding()]
param([string] $Nsh = $env:NSH, [switch] $Extended, [string] $OutputPath)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This measurement requires Windows and Media Foundation.' }
if ($OutputPath) {
    if (-not $Extended) { throw 'Use -Extended with -OutputPath.' }
    $OutputPath = [IO.Path]::GetFullPath($OutputPath, (Get-Location).ProviderPath)
    if ($OutputPath -notmatch '^[A-Za-z]:\\' -or
        [IO.DriveInfo]::new([IO.Path]::GetPathRoot($OutputPath)).DriveType -eq 'Network' -or
        -not [IO.Directory]::Exists([IO.Path]::GetDirectoryName($OutputPath)) -or
        (Test-Path -LiteralPath $OutputPath)) {
        throw 'Choose a new output file in an existing local directory.'
    }
}
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not $Nsh) {
    $Nsh = Join-Path $repo '.tools\nsh\bin\nsh.exe'
    if (-not (Test-Path -LiteralPath $Nsh -PathType Leaf)) { $Nsh = 'nsh.exe' }
}
$cli = (Get-Command -Name $Nsh -CommandType Application).Source
$version = (& $cli --offline --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^nsh 0\.12\.0(\s|$)') {
    throw "Expected NSH 0.12.0, got '$version'."
}

function Write-ToneplyPerformanceLog([string] $Message) {
    if ($Extended) { [Console]::Error.WriteLine($Message) }
    else { Write-Host $Message }
}

function New-ToneplyPerformanceAssets([string] $Dir, [int] $Seconds) {
    # Stereo PCM16, 44.1 kHz. Every sample is zero.
    $silence = [byte[]]::new(44100 * 4)
    $bytes = $Seconds * $silence.Length
    $stream = [IO.File]::Open((Join-Path $Dir 'fixture.wav'), [IO.FileMode]::CreateNew)
    $out = [IO.BinaryWriter]::new($stream)
    try {
        $out.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
        $out.Write([int](36 + $bytes))
        $out.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
        $out.Write([int]16)
        $out.Write([int16]1)
        $out.Write([int16]2)
        $out.Write([int]44100)
        $out.Write([int]176400)
        $out.Write([int16]4)
        $out.Write([int16]16)
        $out.Write([Text.Encoding]::ASCII.GetBytes('data'))
        $out.Write([int]$bytes)
        for ($i = 0; $i -lt $Seconds; $i++) { $out.Write($silence) }
    } finally { $out.Dispose() }

    $text = '静音校准节拍测试'
    $rows = for ($i = 0; $i -lt $Seconds / 4; $i++) {
        $at = [TimeSpan]::FromSeconds(4 * $i)
        $stamp = $at.ToString('mm\:ss\.ff')
        $words = for ($j = 0; $j -lt $text.Length; $j++) {
            '<' + $at.Add([TimeSpan]::FromMilliseconds(500 * $j)).ToString('mm\:ss\.ff') + '>' + $text[$j]
        }
        "[$stamp]" + ($words -join '')
        "[$stamp]Silent timing check · $($i + 1)"
    }
    [IO.File]::WriteAllLines((Join-Path $Dir 'tide.lrc'), [string[]]$rows)
}

function Get-ToneplyPerformanceResult(
    [string] $Stage, [object[]] $Samples, [double] $From, [double] $Until
) {
    # Samples are 0.5 s apart. Reject missing tails, long gaps and partial runs.
    $span = $Until - $From
    if ($Samples.Count -lt [math]::Floor($span * 1.4)) { throw "Too few settled samples for $Stage." }
    for ($i = 1; $i -lt $Samples.Count; $i++) {
        $gap = $Samples[$i].seconds - $Samples[$i - 1].seconds
        if ($gap -le 0 -or $gap -gt 1.6 -or $Samples[$i].cpuTicks -lt $Samples[$i - 1].cpuTicks) {
            throw "Invalid sample timing for $Stage."
        }
    }
    $wall = $Samples[-1].seconds - $Samples[0].seconds
    $cpu = ($Samples[-1].cpuTicks - $Samples[0].cpuTicks) / [TimeSpan]::TicksPerSecond
    if ($wall -lt ($span - 1.5) -or $cpu -lt 0) { throw "Invalid measurement interval for $Stage." }
    $working = @($Samples.workingBytes | Sort-Object)
    $privateBytes = @($Samples.privateBytes | Sort-Object)
    $lo = [int][math]::Floor(($Samples.Count - 1) / 2)
    $hi = [int][math]::Floor($Samples.Count / 2)
    $p95 = [int][math]::Ceiling($Samples.Count * .95) - 1
    return [ordered]@{
        stage = $Stage
        fromSeconds = $From
        untilSeconds = $Until
        firstIndex = $Samples[0].index
        lastIndex = $Samples[-1].index
        samples = $Samples.Count
        wallSeconds = [math]::Round($wall, 3)
        cpuSeconds = [math]::Round($cpu, 4)
        cpuPctOneCore = [math]::Round(100 * $cpu / $wall, 2)
        workingSetMedianMiB = [math]::Round(($working[$lo] + $working[$hi]) / 2MB, 2)
        workingSetP95MiB = [math]::Round($working[$p95] / 1MB, 2)
        privateBytesMedianMiB = [math]::Round(($privateBytes[$lo] + $privateBytes[$hi]) / 2MB, 2)
        privateBytesP95MiB = [math]::Round($privateBytes[$p95] / 1MB, 2)
    }
}

function Invoke-ToneplyPerformanceRound(
    [IO.FileInfo] $Runner, [string] $Data, [int] $Round, [bool] $LongRun
) {
    # The 47 s minimized playback and 80 s minimized pause each have two
    # windows. Keep trimming and release transitions outside settled intervals.
    $bands = if ($LongRun) {
        [ordered]@{
            main = @(5, 19); mini = @(5, 17); paused = @(1, 7)
            minimized = @(3, 27); suspended = @(5, 14)
            idle = @(3, 56); released = @(2, 15); restored = @(5, 14)
        }
    } else { [ordered]@{ main = @(5, 13.5); mini = @(5, 13.5); paused = @(5, 13.5) } }
    $names = @($bands.Keys)
    $limit = if ($LongRun) { 240 } else { 60 }
    $samples = [Collections.Generic.List[object]]::new()
    $summaries = [Collections.Generic.List[object]]::new()
    $boundaries = [ordered]@{}
    $next = 0
    $start = [Diagnostics.ProcessStartInfo]::new($Runner.FullName)
    $start.WorkingDirectory = $Runner.DirectoryName
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $LongRun
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $child = [Diagnostics.Process]::Start($start)
    try {
        if ($LongRun) { $child.BeginOutputReadLine() }
        $ownedId = $child.Id
        $born = $child.StartTime.ToUniversalTime()
        if ($child.WaitForExit(150) -or $child.MainModule.FileName -ne $Runner.FullName) {
            throw 'The packaged process failed to start.'
        }
        if ($LongRun) { Write-ToneplyPerformanceLog "RUN $Round/3" }
        else { Write-Host "RUN pid=$ownedId startUTC=$($born.ToString('o')) stages=main/mini/paused" }

        # Only this handle. Keep the parent clock separate from the in-app
        # performance.now() clock. Marker detection lags the app by up to a poll.
        while (-not $child.WaitForExit(500)) {
            $child.Refresh()
            if ($child.HasExited) { break }
            if ($child.Id -ne $ownedId -or $child.StartTime.ToUniversalTime() -ne $born) { throw 'Process changed.' }
            $now = $timer.Elapsed.TotalSeconds
            if ($now -gt $limit) { throw "Round $Round exceeded $limit seconds." }
            if ($next -lt $names.Count -and [IO.File]::Exists((Join-Path $Data ($names[$next] + '.json')))) {
                $stage = $names[$next]
                $next++
                $boundaries[$stage] = $now
                Write-ToneplyPerformanceLog ("STAGE {0} at {1:F2}s" -f $stage, $now)
            }
            try {
                $samples.Add([pscustomobject]@{
                    index = $samples.Count
                    seconds = $now
                    cpuTicks = $child.TotalProcessorTime.Ticks
                    workingBytes = $child.WorkingSet64
                    privateBytes = $child.PrivateMemorySize64
                })
            } catch {
                if ($child.HasExited) { break }
                throw
            }
        }
        $timer.Stop()
        $failed = Join-Path $Data 'failed.json'
        if ([IO.File]::Exists($failed)) { throw ('Invalid run: ' + [IO.File]::ReadAllText($failed)) }
        $file = Join-Path $Data 'complete.json'
        if ($child.ExitCode -ne 0 -or $next -ne $names.Count -or -not [IO.File]::Exists($file)) {
            throw "Incomplete measurement (exit $($child.ExitCode), $next stages)."
        }
        $media = [IO.File]::ReadAllText($file) | ConvertFrom-Json
        if ($media.name -ne 'complete' -or $media.extended -ne $LongRun) { throw 'Unexpected measurement mode.' }
        if ($LongRun -and ($media.resume.latencyMs -le 0 -or $media.resume.ticks.Count -lt 4)) {
            throw 'Missing fresh-player progress.'
        }
        $clockOffset = $null
        foreach ($stage in $names) {
            $from, $until = $bands[$stage]
            $origin = $boundaries[$stage]
            $marker = @($media.events | Where-Object { $_.name -eq $stage })
            if ($marker.Count -ne 1) { throw "Missing or duplicate $stage marker." }
            $offset = $origin - $marker[0].ms / 1000
            if ($null -eq $clockOffset) { $clockOffset = $offset }
            if ([math]::Abs($offset - $clockOffset) -gt 0.9) { throw "Delayed sampling of $stage." }
            $settled = @($samples | Where-Object {
                $_.seconds -ge ($origin + $from) -and $_.seconds -le ($origin + $until)
            })
            $metric = Get-ToneplyPerformanceResult $stage $settled $from $until
            $summaries.Add($metric)
            if (-not $LongRun) { Write-Host ('STATE ' + [IO.File]::ReadAllText((Join-Path $Data "$stage.json"))) }
            Write-ToneplyPerformanceLog ('MEASURE ' + ($metric | ConvertTo-Json -Compress))
        }
        if (-not $LongRun) {
            Write-Host ('STATE ' + ($media | Select-Object -ExcludeProperty events -Property * | ConvertTo-Json -Compress))
            Write-Host 'Windows WorkingSet64 and PrivateMemorySize64 in MiB. CPU 100% = one logical core.'
        } else {
            Write-ToneplyPerformanceLog ("RESUME {0:F1} ms to advancing media position" -f $media.resume.latencyMs)
        }
        Write-ToneplyPerformanceLog ("PASS normal exit after {0:F2}s, build excluded" -f $timer.Elapsed.TotalSeconds)
        return [ordered]@{
            round = $Round
            wallSeconds = $timer.Elapsed.TotalSeconds
            stageStartSeconds = $boundaries
            measurements = $summaries.ToArray()
            samples = $samples.ToArray()
            media = $media
        }
    } finally {
        try {
            if (-not $child.HasExited) {
                # Interrupted run. Never look up a process by name or PID.
                [void]$child.CloseMainWindow()
                if (-not $child.WaitForExit(1500)) { $child.Kill(); [void]$child.WaitForExit(3000) }
            }
        } finally { $child.Dispose() }
    }
}

$tag = [Guid]::NewGuid().ToString('N')
$work = Join-Path ([IO.Path]::GetTempPath()) "tp-perf-$tag"
if ($work -notmatch '^[A-Za-z]:\\' -or [IO.DriveInfo]::new([IO.Path]::GetPathRoot($work)).DriveType -eq 'Network') {
    throw 'Use a local temporary directory.'
}
$project = Join-Path $work 'app'
$data = Join-Path $work 'data'
$dist = Join-Path $project 'dist'
$name = 'ToneplyWinPerf'
$appId = "io.github.kiritoxdone.toneply.winperf.t$tag"
$duration = if ($Extended) { 180 } else { 96 }
$assets = Join-Path $project 'assets\FirstPlay'
try {
    Write-ToneplyPerformanceLog "BUILD $version Windows Release, isolated offline library, synthetic PCM and bilingual cues"
    [void][IO.Directory]::CreateDirectory($data)
    foreach ($dir in 'src\ui', 'src\themes', 'templates\theme', 'tests', 'assets\FirstPlay', 'ext\toneply-native\src') {
        [void][IO.Directory]::CreateDirectory((Join-Path $project $dir))
    }
    foreach ($file in 'tsconfig.json', 'nsh.lock', 'tests\WinPerformance.tsx', 'assets\FirstPlay\tide.png',
        'templates\theme\sdk.ts', 'src\themes\stock.js',
        'assets\toneply.svg', 'assets\toneply-template.svg', 'assets\toneply-ivory.svg',
        'assets\toneply-vermilion.svg', 'ext\toneply-native\Cargo.toml', 'ext\toneply-native\Cargo.lock') {
        Copy-Item -LiteralPath (Join-Path $repo $file) -Destination (Join-Path $project $file)
    }
    foreach ($dir in 'src', 'src\ui', 'src\themes', 'ext\toneply-native\src') {
        Get-ChildItem -LiteralPath (Join-Path $repo $dir) -File |
            Where-Object { $_.Name -match '\.(tsx?|rs)$' -and $_.Name -notmatch '\.test\.tsx?$' } |
            Copy-Item -Destination (Join-Path $project $dir)
    }
    $playback = Join-Path $project 'src\playback.ts'
    $source = [IO.File]::ReadAllText($playback)
    if ([regex]::Matches($source, 'FirstPlay/tide\.mp3').Count -ne 1) { throw 'Check the audio fixture entry point.' }
    [IO.File]::WriteAllText($playback, $source.Replace('FirstPlay/tide.mp3', 'FirstPlay/fixture.wav?url'))
    New-ToneplyPerformanceAssets $assets $duration
    $mode = if ($Extended) { 'true' } else { 'false' }
    $entry = 'import { mountPerformance } from "./tests/WinPerformance"; mountPerformance(' + $mode + ');'
    [IO.File]::WriteAllText((Join-Path $project 'App.tsx'), $entry)
    $manifest = [IO.File]::ReadAllText((Join-Path $repo 'nsh.json')) | ConvertFrom-Json -AsHashtable
    $manifest['name'] = $name
    $manifest['id'] = $appId
    $manifest['dataDir'] = $data
    $manifest['capabilities'] = @{
        application = $true
        windows = $manifest.capabilities.windows
        audio = $true
        mediaSession = $true
        fs = @{ read = @('${dataDir}'); write = @('${dataDir}') }
    }
    [IO.File]::WriteAllText((Join-Path $project 'nsh.json'), ($manifest | ConvertTo-Json -Depth 16))

    # Resolve relative target paths before switching projects. Restore the
    # caller's location and build environment before launching the package.
    $oldTarget = $env:CARGO_TARGET_DIR
    $oldOffline = $env:CARGO_NET_OFFLINE
    $target = if ($oldTarget) {
        [IO.Path]::GetFullPath($oldTarget, (Get-Location).ProviderPath)
    } elseif (Test-Path -LiteralPath (Join-Path $repo 'target\release')) {
        Join-Path $repo 'target'
    } else { Join-Path $work 'target' }
    Push-Location -LiteralPath $project
    try {
        $env:CARGO_TARGET_DIR = $target
        $env:CARGO_NET_OFFLINE = 'true'
        & $cli --offline package --target windows --out dist | ForEach-Object { [Console]::Error.WriteLine([string]$_) }
        if ($LASTEXITCODE -ne 0) { throw "NSH package failed ($LASTEXITCODE)." }
    } finally {
        $env:CARGO_TARGET_DIR = $oldTarget
        $env:CARGO_NET_OFFLINE = $oldOffline
        Pop-Location
    }

    $runners = @(Get-ChildItem -LiteralPath $dist -Recurse -File -Filter "$name.exe")
    if ($runners.Count -ne 1) { throw "Expected one packaged $name.exe in this run's output." }
    $runner = $runners[0]
    $metadata = Join-Path $runner.DirectoryName 'nsh\app.json'
    if ([IO.File]::Exists($metadata)) {
        $info = [IO.File]::ReadAllText($metadata) | ConvertFrom-Json -AsHashtable
        if ($info['id'] -ne $appId -or ($info.ContainsKey('dataDir') -and [IO.Path]::GetFullPath($info['dataDir']) -ne $data)) {
            throw 'Packaged identity or data directory mismatch.'
        }
    }
    $rounds = if ($Extended) { 3 } else { 1 }
    $reports = [Collections.Generic.List[object]]::new()
    $digest = (Get-FileHash -LiteralPath $runner.FullName -Algorithm SHA256).Hash
    for ($round = 1; $round -le $rounds; $round++) {
        if ($round -gt 1) {
            # This is the package's own unique dataDir. Never reuse markers,
            # application state or saved window placements from a prior run.
            Remove-Item -LiteralPath $data -Recurse -Force
            [void][IO.Directory]::CreateDirectory($data)
            if ((Get-FileHash -LiteralPath $runner.FullName -Algorithm SHA256).Hash -ne $digest) {
                throw 'The executable changed between rounds.'
            }
        }
        $reports.Add((Invoke-ToneplyPerformanceRound $runner $data $round $Extended.IsPresent))
    }
    if ($Extended) {
        $report = [ordered]@{
            schema = 'toneply.win-native.v1'
            nsh = '0.12.0'
            exe = [ordered]@{ name = $runner.Name; bytes = $runner.Length; sha256 = $digest }
            fixture = [ordered]@{
                seconds = $duration
                format = 'silent stereo PCM16 44100 Hz'
                wavSha256 = (Get-FileHash -LiteralPath (Join-Path $assets 'fixture.wav') -Algorithm SHA256).Hash
                lrcSha256 = (Get-FileHash -LiteralPath (Join-Path $assets 'tide.lrc') -Algorithm SHA256).Hash
            }
            samplePeriodMs = 500
            cpuTicksPerSecond = [TimeSpan]::TicksPerSecond
            rounds = $reports.ToArray()
        } | ConvertTo-Json -Compress -Depth 16
    }
} finally {
    for ($i = 0; (Test-Path -LiteralPath $work); $i++) {
        try {
            Remove-Item -LiteralPath $work -Recurse -Force
            break
        } catch {
            if ($i -ge 20) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}

# Do not publish a partial run. Keep build logs and diagnostics out of stdout.
if ($Extended) {
    if ($OutputPath) {
        $stream = [IO.File]::Open($OutputPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes($report)
            $stream.Write($bytes, 0, $bytes.Length)
        } finally { $stream.Dispose() }
    } else { Write-Output $report }
}
