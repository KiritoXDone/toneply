#requires -Version 7.2
# Exercise the packaging wrapper with a temporary PowerShell command, never NSH.
[CmdletBinding()]
param([string] $Script = (Join-Path $PSScriptRoot '..\scripts\windows\package-win.ps1'))
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$base = Join-Path $PSScriptRoot ('package proof ' + [Guid]::NewGuid().ToString('N'))
$project = Join-Path $base 'Toneply work'
$target = Join-Path $project 'scripts\windows\package-win.ps1'
$sdk = Join-Path $base 'custom SDK'
$fake = Join-Path $sdk 'bin\nsh.ps1'
$out = Join-Path $base 'portable build'
$start = (Get-Location).ProviderPath
$encoded = '-C', 'link-arg=/LIBPATH:folder with spaces' -join [char]31
$gnu = 'CFLAGS_x86_64-pc-windows-gnu'
$ccKeys = @('CC_SHELL_ESCAPED_FLAGS', $gnu, 'CFLAGS_x86_64_pc_windows_gnu', 'CFLAGS',
    'HOST_CFLAGS', 'TARGET_CFLAGS', 'CPPFLAGS', 'CXXFLAGS', 'ARFLAGS', 'RANLIBFLAGS',
    'CFLAGS_x86_64-pc-windows-msvc')
$saved = @{}
foreach ($key in @('NSH','NSH_HOME','HOME','USERPROFILE','CARGO_HOME','RUSTUP_HOME','CARGO_TARGET_DIR',
        'TEMP','TMP','TMPDIR','CARGO_NET_OFFLINE','CARGO_ENCODED_RUSTFLAGS','RUSTFLAGS','CARGO_BUILD_RUSTFLAGS') + $ccKeys) {
    $saved[$key] = [Environment]::GetEnvironmentVariable($key)
}

function Invoke-PackageProof {
    param([string] $Nsh, [string] $OutDir, [switch] $Offline)
    $before = @{}
    foreach ($key in $ccKeys) { $before[$key] = [Environment]::GetEnvironmentVariable($key) }
    try { & $target @PSBoundParameters }
    finally {
        foreach ($key in $ccKeys) {
            if ([Environment]::GetEnvironmentVariable($key) -cne $before[$key]) { throw "Packaging changed $key." }
        }
    }
}

function Assert-PackageRestored($Flags, $Offline) {
    if ($env:CARGO_ENCODED_RUSTFLAGS -cne $Flags -or $env:CARGO_NET_OFFLINE -cne $Offline -or
        (Get-Location).ProviderPath -cne $start) { throw 'Packaging changed the caller environment or directory.' }
}

try {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($fake))
    Copy-Item -LiteralPath $Script -Destination $target
    [IO.File]::WriteAllText($fake, @'
if ($args[-1] -like '*fail test') { exit 23 }
[pscustomobject]@{
    Command = $args -join '|'
    Directory = (Get-Location).ProviderPath
    Flags = $env:CARGO_ENCODED_RUSTFLAGS.Split([char]31)
    Offline = $env:CARGO_NET_OFFLINE
    Shell = $env:CC_SHELL_ESCAPED_FLAGS
    Gnu = [Environment]::GetEnvironmentVariable('CFLAGS_x86_64-pc-windows-gnu')
    Msvc = [Environment]::GetEnvironmentVariable('CFLAGS_x86_64-pc-windows-msvc')
    Plain = $env:CFLAGS
    Other = @($env:HOST_CFLAGS, $env:TARGET_CFLAGS, $env:CFLAGS_x86_64_pc_windows_gnu,
              $env:CPPFLAGS, $env:CXXFLAGS, $env:ARFLAGS, $env:RANLIBFLAGS)
}
exit 0
'@)
    $env:NSH = $fake
    $env:HOME = $env:USERPROFILE = $base
    $env:CARGO_HOME = Join-Path $project 'cargo home'
    $env:RUSTUP_HOME = Join-Path $base 'rustup home'
    $env:NSH_HOME = Join-Path $base 'NSH home'
    $env:CARGO_TARGET_DIR = Join-Path $project "O'Brien target"
    $env:TMPDIR = $env:TMP = $env:TEMP = Join-Path $base 'temp files'
    $env:CARGO_BUILD_RUSTFLAGS = '-C debug-assertions=no'
    $env:RUSTFLAGS = " -C   opt-level=2 "
    $env:CARGO_ENCODED_RUSTFLAGS = $encoded
    $env:CARGO_NET_OFFLINE = 'false'
    foreach ($key in $ccKeys) { [Environment]::SetEnvironmentVariable($key, $null) }
    $result = Invoke-PackageProof -OutDir $out -Offline
    Assert-PackageRestored $encoded 'false'
    $expectedMap = "'-ffile-prefix-map=" + $env:CARGO_TARGET_DIR.Replace("'", "'\''") + "=/target'"
    if ($result.Shell -cne '1' -or !$result.Gnu -or !$result.Gnu.Contains($expectedMap)) {
        throw 'Missing single-argument GNU mapping for a target directory with spaces and an apostrophe.'
    }
    if ($result.Plain -or $result.Msvc) { throw 'GNU mapping escaped the GNU x64 target.' }
    if ($result.Command -cne "--offline|package|--target|windows|--out|$out" -or
        $result.Directory -cne $project -or $result.Offline -cne 'true') { throw 'Incorrect offline NSH invocation.' }
    $flags = $result.Flags
    if (($flags[0..1] -join [char]31) -cne $encoded -or $flags[2] -notlike '--remap-path-prefix=*' -or
        $flags -contains 'opt-level=2' -or $flags -contains 'debug-assertions=no') { throw 'Encoded flags lost priority.' }
    if ($IsWindows -and $project -match '^[A-Za-z]:\\' -and
        $flags -cnotcontains "--remap-path-prefix=\\?\$project=/toneply") { throw 'Missing verbatim project path.' }
    $last = -1
    foreach ($root in ([ordered]@{
        $base = 'home'; $project = 'toneply'; $env:CARGO_HOME = 'cargo'; $env:RUSTUP_HOME = 'rustup'
        $env:CARGO_TARGET_DIR = 'target'; $sdk = 'nsh'; $env:NSH_HOME = 'nsh'; $env:TEMP = 'tmp'
    }).GetEnumerator()) {
        $index = [Array]::IndexOf($flags, "--remap-path-prefix=$($root.Key)=/$($root.Value)")
        if ($index -lt 0) { throw "Missing remapping for $($root.Value)." }
        $ccMap = "'-ffile-prefix-map=" + $root.Key.Replace("'", "'\''") + "=/$($root.Value)'"
        if (!$result.Gnu.Contains($ccMap)) { throw "Missing GNU remapping for $($root.Value)." }
        if ($root.Value -in 'home','toneply','cargo') {
            if ($index -le $last) { throw 'Nested remapping must follow its parent.' }
            $last = $index
        }
    }

    $env:NSH = Join-Path $base 'not installed'
    $caught = ''
    try { Invoke-PackageProof } catch { $caught = $_.Exception.Message }
    if ($caught -notmatch 'Cannot find the NSH CLI') { throw 'Missing CLI diagnostic.' }
    Assert-PackageRestored $encoded 'false'
    $env:CARGO_ENCODED_RUSTFLAGS = $null
    # cc normally splits these literally on ASCII whitespace, even on Windows.
    $env:CC_SHELL_ESCAPED_FLAGS = '0'
    $env:CFLAGS = '-IC:\include -DNAME="raw"'
    $env:HOST_CFLAGS = $env:TARGET_CFLAGS = $env:CFLAGS_x86_64_pc_windows_gnu = '-Iwindows\headers'
    $env:CPPFLAGS = $env:CXXFLAGS = $env:ARFLAGS = $env:RANLIBFLAGS = '-Iwindows\headers'
    [Environment]::SetEnvironmentVariable('CFLAGS_x86_64-pc-windows-msvc', '/DWIN32')
    [Environment]::SetEnvironmentVariable($gnu, "-O2 -DNAME=O'Brien")
    $result = Invoke-PackageProof -Nsh $fake
    Assert-PackageRestored $null 'false'
    if ($result.Shell -cne '1' -or !$result.Gnu.StartsWith("'-O2' '-DNAME=O'\''Brien' ") -or
        !$result.Gnu.Contains($expectedMap) -or $result.Plain -cne "'-IC:\include' '-DNAME=""raw""'" -or
        $result.Msvc -cne '/DWIN32' -or @($result.Other | Where-Object { $_ -cne "'-Iwindows\headers'" }).Count) {
        throw 'Changing cc parsing lost a literal flag or propagated the GNU mapping to other tools.'
    }
    if ($result.Command -cne 'package|--target|windows|--out|dist' -or $result.Offline -cne 'false' -or
        ($result.Flags[0..1] -join '|') -cne '-C|opt-level=2') { throw 'Invalid defaults or RUSTFLAGS.' }
    $env:RUSTFLAGS = $null
    $env:CARGO_NET_OFFLINE = $null
    $env:CC_SHELL_ESCAPED_FLAGS = 'true'
    $env:CFLAGS = "'-IC:\prequoted directory' -O2"
    $existing = "'-IC:\GNU SDK' -DFLAG=1 # preserve this comment"
    [Environment]::SetEnvironmentVariable($gnu, $existing)
    $result = Invoke-PackageProof -Nsh $fake
    if ($result.Plain -cne $env:CFLAGS -or !$result.Gnu.StartsWith($existing + [char]10) -or
        !$result.Gnu.Contains($expectedMap)) { throw 'A shlex comment swallowed the mappings or flags were quoted twice.' }
    if (($result.Flags[0..1] -join '|') -cne '-C|debug-assertions=no') { throw 'Missing build flags fallback.' }

    $caught = ''
    $env:CC_SHELL_ESCAPED_FLAGS = 'no'
    try { Invoke-PackageProof -Nsh $fake -OutDir (Join-Path $base 'fail test') -Offline }
    catch { $caught = $_.Exception.Message }
    Assert-PackageRestored $null $null
    if ($caught -notmatch 'exit code 23') { throw "Expected the NSH exit code, got '$caught'." }
    Write-Host 'PASS Windows package arguments, Rust and GNU C source remapping, flag precedence and failure recovery'
} finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    Remove-Item -LiteralPath $base -Recurse -Force
}
