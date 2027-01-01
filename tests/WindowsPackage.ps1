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
$saved = @{}
foreach ($key in 'NSH','NSH_HOME','HOME','USERPROFILE','CARGO_HOME','RUSTUP_HOME','CARGO_TARGET_DIR',
        'TEMP','TMP','TMPDIR','CARGO_NET_OFFLINE','CARGO_ENCODED_RUSTFLAGS','RUSTFLAGS','CARGO_BUILD_RUSTFLAGS') {
    $saved[$key] = [Environment]::GetEnvironmentVariable($key)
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
}
exit 0
'@)
    $env:NSH = $fake
    $env:HOME = $env:USERPROFILE = $base
    $env:CARGO_HOME = Join-Path $project 'cargo home'
    $env:RUSTUP_HOME = Join-Path $base 'rustup home'
    $env:NSH_HOME = Join-Path $base 'NSH home'
    $env:CARGO_TARGET_DIR = Join-Path $project 'custom target'
    $env:TMPDIR = $env:TMP = $env:TEMP = Join-Path $base 'temp files'
    $env:CARGO_BUILD_RUSTFLAGS = '-C debug-assertions=no'
    $env:RUSTFLAGS = " -C   opt-level=2 "
    $env:CARGO_ENCODED_RUSTFLAGS = $encoded
    $env:CARGO_NET_OFFLINE = 'false'
    $result = & $target -OutDir $out -Offline
    Assert-PackageRestored $encoded 'false'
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
        if ($root.Value -in 'home','toneply','cargo') {
            if ($index -le $last) { throw 'Nested remapping must follow its parent.' }
            $last = $index
        }
    }

    $env:NSH = Join-Path $base 'not installed'
    $caught = ''
    try { & $target } catch { $caught = $_.Exception.Message }
    if ($caught -notmatch 'Cannot find the NSH CLI') { throw 'Missing CLI diagnostic.' }
    Assert-PackageRestored $encoded 'false'
    $env:CARGO_ENCODED_RUSTFLAGS = $null
    $result = & $target -Nsh $fake
    Assert-PackageRestored $null 'false'
    if ($result.Command -cne 'package|--target|windows|--out|dist' -or $result.Offline -cne 'false' -or
        ($result.Flags[0..1] -join '|') -cne '-C|opt-level=2') { throw 'Invalid defaults or RUSTFLAGS.' }
    $env:RUSTFLAGS = $null
    $env:CARGO_NET_OFFLINE = $null
    $result = & $target -Nsh $fake
    if (($result.Flags[0..1] -join '|') -cne '-C|debug-assertions=no') { throw 'Missing build flags fallback.' }

    $caught = ''
    try { & $target -Nsh $fake -OutDir (Join-Path $base 'fail test') -Offline }
    catch { $caught = $_.Exception.Message }
    Assert-PackageRestored $null $null
    if ($caught -notmatch 'exit code 23') { throw "Expected the NSH exit code, got '$caught'." }
    Write-Host 'PASS Windows package arguments, source remapping, flag precedence and failure recovery'
} finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    Remove-Item -LiteralPath $base -Recurse -Force
}
