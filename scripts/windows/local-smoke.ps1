#requires -Version 7.0
# .\scripts\windows\local-smoke.ps1 [-Nsh C:\tools\nsh.exe] [-Headless]
# Requires Windows Media Foundation, NSH 0.12.0 and the project's offline
# Rust dependencies. Set CARGO_TARGET_DIR to reuse a prepared Windows build.
[CmdletBinding()]
param(
    [string] $Nsh = $env:NSH,
    [switch] $Headless
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This probe needs Windows and Media Foundation.' }
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not $Nsh) {
    $Nsh = Join-Path $repo '.tools\nsh\bin\nsh.exe'
    if (-not (Test-Path -LiteralPath $Nsh -PathType Leaf)) { $Nsh = 'nsh.exe' }
}
$exe = (Get-Command -CommandType Application -Name $Nsh).Source
$version = (& $exe --offline --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^nsh 0\.12\.0(\s|$)') {
    throw "Expected NSH 0.12.0, got '$version'."
}
Write-Host "$version - native Windows local audio smoke test"

function New-ToneplySilentWave([string] $Path, [int] $Seconds) {
    # Stereo PCM16 at 44.1 kHz. No sound device or third-party encoder.
    $pcm = [byte[]]::new(44100 * 4 * $Seconds)
    $writer = [IO.BinaryWriter]::new([IO.File]::Open($Path, [IO.FileMode]::CreateNew))
    try {
        $writer.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
        $writer.Write([int](36 + $pcm.Length))
        $writer.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
        $writer.Write([int]16)
        $writer.Write([int16]1)
        $writer.Write([int16]2)
        $writer.Write([int]44100)
        $writer.Write([int]176400)
        $writer.Write([int16]4)
        $writer.Write([int16]16)
        $writer.Write([Text.Encoding]::ASCII.GetBytes('data'))
        $writer.Write([int]$pcm.Length)
        $writer.Write($pcm)
    } finally {
        $writer.Dispose()
    }
}

$work = Join-Path ([IO.Path]::GetTempPath()) ('tp-local-' + [Guid]::NewGuid().ToString('N'))
$project = Join-Path $work 'app'
$media = Join-Path $work 'media'
$base = [Uri]::new($media + '\').AbsoluteUri
if ($base -notmatch '^file:///[A-Za-z]:/' -or [IO.DriveInfo]::new([IO.Path]::GetPathRoot($work)).DriveType -eq 'Network') {
    throw 'Use a local drive for the temporary directory.'
}
$oldTarget = $env:CARGO_TARGET_DIR
$oldOffline = $env:CARGO_NET_OFFLINE
try {
    $env:CARGO_NET_OFFLINE = 'true'
    $env:CARGO_TARGET_DIR = if ($oldTarget) {
        [IO.Path]::GetFullPath($oldTarget, (Get-Location).ProviderPath)
    } else { Join-Path $work 'target' }
    foreach ($dir in @('src', 'tests', 'assets\FirstPlay', 'ext\toneply-native')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $project $dir))
    }
    [void][IO.Directory]::CreateDirectory($media)
    foreach ($file in @('tsconfig.json', 'nsh.lock', 'tests\WinLocalProbe.tsx',
        'assets\FirstPlay\tide.mp3', 'assets\FirstPlay\tide.lrc', 'src\local.ts', 'src\lyrics.ts',
        'src\media.ts', 'src\playback.ts', 'src\queue.ts', 'src\audioSource.ts',
        'ext\toneply-native\Cargo.toml', 'ext\toneply-native\Cargo.lock')) {
        Copy-Item -LiteralPath (Join-Path $repo $file) -Destination (Join-Path $project $file)
    }
    Copy-Item -Recurse -LiteralPath (Join-Path $repo 'ext\toneply-native\src') -Destination (Join-Path $project 'ext\toneply-native')
    # NSH gives each native test a fresh data directory. Only that directory
    # is readable/writable. Source files are outside it and outside the app.
    $manifest = @'
{
  "name": "Toneply Windows Local Probe",
  "id": "io.github.kiritoxdone.toneply.winlocalprobe",
  "version": "0.1.0",
  "application": { "quitMode": "platform" },
  "dependencies": { "toneply-native": { "path": "ext/toneply-native" } },
  "capabilities": {
    "application": true, "windows": { "kinds": ["normal"] }, "audio": true,
    "fs": { "read": ["${dataDir}"], "write": ["${dataDir}"] }
  }
}
'@
    [IO.File]::WriteAllText((Join-Path $project 'nsh.json'), $manifest)
    $urls = @()
    foreach ($n in 1, 2) {
        $name = "静音 #$n"
        $stem = Join-Path $media $name
        New-ToneplySilentWave "$stem.wav" (12 - 2 * $n)
        $original = @("[00:00.00]$n A", "[00:03.00]$n B", "[00:05.00]$n C")
        $translated = @("[00:00.08]$n 甲", "[00:03.08]$n 乙", "[00:05.08]$n 丙")
        [IO.File]::WriteAllLines("$stem.lrc", [string[]]$original)
        [IO.File]::WriteAllLines("$stem.zh.lrc", [string[]]$translated)
        foreach ($ext in 'wav', 'lrc', 'zh.lrc') { $urls += $base + [Uri]::EscapeDataString("$name.$ext") }
    }
    New-ToneplySilentWave (Join-Path $media 'unselected.wav') 1
    $hashes = Get-ChildItem -LiteralPath $media -File | Get-FileHash
    if ($hashes.Count -ne 7) { throw 'Expected six selected files and one unselected file.' }
    $paths = ConvertTo-Json -InputObject $urls -Compress -EscapeHandling EscapeNonAscii
    $sibling = ConvertTo-Json -InputObject ($base + 'unselected.wav') -Compress -EscapeHandling EscapeNonAscii
    $entry = @"
import { mount } from "nsh";
import { WinLocalProbe } from "./tests/WinLocalProbe";
mount(() => WinLocalProbe($paths, $sibling));
"@
    [IO.File]::WriteAllText((Join-Path $project 'App.tsx'), $entry)
    $steps = @"
const files = $paths;
const result = () => app.texts().find(text => /^(PASS|FAIL)/.test(text));
await app.waitUntil(() => app.texts().includes("DROP"), { timeout: 4500 });
await app.dropFiles("id:drop", files);
await app.waitUntil(() => !!result() || app.texts().includes("CLOSE"), { timeout: 12000 });
if (result()) throw Error(result());
if (!app.windowIds().includes("mini")) throw Error("Missing compact window");
await app.window("main").pressClose();
await app.waitUntil(() => !!result(), { timeout: 16000 });
console.log(result());
if (!result().startsWith("PASS")) throw Error(result());
if (app.windowIds().join() !== "main") throw Error("Main window did not reopen");
"@
    Push-Location -LiteralPath $project
    try {
        $testArgs = @('--offline', 'test', 'App.tsx', '--target', 'windows', '--release', '-v')
        if ($Headless) { $testArgs += '--headless' } else { $testArgs += @('--display', '1') }
        $steps | & $exe @testArgs
        if ($LASTEXITCODE -ne 0) { throw "Windows native audio test failed ($LASTEXITCODE)." }
    } finally {
        Pop-Location
    }
    foreach ($file in $hashes) {
        if ((Get-FileHash -LiteralPath $file.Path).Hash -ne $file.Hash) { throw 'A source file was modified.' }
    }
    Write-Host 'PASS Windows local playback. All seven source files are unchanged.'
} finally {
    $env:CARGO_NET_OFFLINE = $oldOffline
    $env:CARGO_TARGET_DIR = $oldTarget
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
