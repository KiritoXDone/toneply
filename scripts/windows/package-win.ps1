#requires -Version 7.2
# Build only. Run archive-win.ps1 separately to verify and archive the output.
[CmdletBinding()]
param(
    [string] $Nsh = $env:NSH,
    [ValidateNotNullOrEmpty()][string] $OutDir = 'dist',
    [switch] $Offline
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (!$Nsh) { $Nsh = 'nsh' }
$command = Get-Command -Name $Nsh -CommandType Application,ExternalScript -ErrorAction SilentlyContinue |
    Select-Object -First 1
if (!$command) { throw 'Cannot find the NSH CLI. Pass -Nsh or set the NSH environment variable.' }
$cli = $command.Source
$sdk = [IO.Path]::GetDirectoryName($cli)
if ([IO.Path]::GetFileName($sdk) -eq 'bin') { $sdk = [IO.Path]::GetDirectoryName($sdk) }
if ($PSBoundParameters.ContainsKey('OutDir')) {
    $OutDir = [IO.Path]::GetFullPath($OutDir, (Get-Location).ProviderPath)
}

$roots = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
function Add-ToneplySourceRoot([string] $Path, [string] $Label) {
    if (!$Path) { return }
    $prefix = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Path, $repo))
    if ($prefix -eq [IO.Path]::GetPathRoot($prefix)) { return }
    $roots[$prefix] = $Label
    # Rust's canonical Windows paths can have a verbatim prefix.
    if ($IsWindows -and $prefix -match '^[A-Za-z]:\\') { $roots['\\?\' + $prefix] = $Label }
    elseif ($IsWindows -and $prefix.StartsWith('\\') -and !$prefix.StartsWith('\\?\')) {
        $roots['\\?\UNC\' + $prefix.Substring(2)] = $Label
    }
}

foreach ($dir in $HOME, $env:HOME, $env:USERPROFILE) { Add-ToneplySourceRoot $dir 'home' }
foreach ($dir in $env:TEMP, $env:TMP, $env:TMPDIR, [IO.Path]::GetTempPath()) { Add-ToneplySourceRoot $dir 'tmp' }
$profileDir = $env:USERPROFILE ?? $env:HOME ?? $HOME
Add-ToneplySourceRoot ($env:CARGO_HOME ?? (Join-Path $profileDir '.cargo')) 'cargo'
Add-ToneplySourceRoot ($env:RUSTUP_HOME ?? (Join-Path $profileDir '.rustup')) 'rustup'
Add-ToneplySourceRoot $env:CARGO_TARGET_DIR 'target'
Add-ToneplySourceRoot $env:NSH_HOME 'nsh'
Add-ToneplySourceRoot $sdk 'nsh'
Add-ToneplySourceRoot $repo 'toneply'
$orderedRoots = $roots.Keys | Sort-Object Length

# QuickJS builds its C sources under Cargo's OUT_DIR. rustc's remapping
# doesn't reach __FILE__. Keep the GCC option specific to the GNU target.
$previousCc = @{}
function Set-ToneplyCcOption([string] $Key, [string] $Value) {
    if (!$previousCc.ContainsKey($Key)) { $previousCc[$Key] = [Environment]::GetEnvironmentVariable($Key) }
    [Environment]::SetEnvironmentVariable($Key, $Value)
}
function ConvertTo-ToneplyCcArgument([string] $Value) {
    # cc-rs uses POSIX shlex even on Windows. A literal apostrophe closes
    # the quote, emits an escaped apostrophe, then starts another quote.
    "'" + $Value.Replace("'", "'\''") + "'"
}
function Add-ToneplyCcMappings {
    $gnu = 'CFLAGS_x86_64-pc-windows-gnu'
    $escaped = $env:CC_SHELL_ESCAPED_FLAGS -and $env:CC_SHELL_ESCAPED_FLAGS -cnotin '0','false','no'
    if (!$escaped -and ($orderedRoots -match '[ \t\n\r\f]')) {
        # Switching the parser affects every flag family cc 1.16 reads.
        # Preserve its previous split_ascii_whitespace tokens where shlex
        # would reinterpret characters (e.g. a backslash in an include path).
        foreach ($family in 'CFLAGS','CPPFLAGS','CXXFLAGS','ARFLAGS','RANLIBFLAGS') {
            foreach ($key in $family, "HOST_$family", "TARGET_$family",
                    "$($family)_x86_64-pc-windows-gnu", "$($family)_x86_64_pc_windows_gnu",
                    "$($family)_x86_64-pc-windows-msvc", "$($family)_x86_64_pc_windows_msvc") {
                $raw = [Environment]::GetEnvironmentVariable($key)
                if (!$raw -or $raw -cnotmatch '[\\"''#\r\f]') { continue }
                $tokens = foreach ($word in ($raw -csplit '[ \t\n\r\f]+')) {
                    if ($word) { ConvertTo-ToneplyCcArgument $word }
                }
                Set-ToneplyCcOption $key ($tokens -join ' ')
            }
        }
        Set-ToneplyCcOption 'CC_SHELL_ESCAPED_FLAGS' '1'
        $escaped = $true
    }
    $flags = @(
        $old = [Environment]::GetEnvironmentVariable($gnu)
        # End any existing shlex comment before appending compiler options.
        if ($old) { if ($escaped -and $old.Contains('#')) { $old + [char]10 } else { $old } }
        foreach ($path in $orderedRoots) {
            $map = "-ffile-prefix-map=$path=/$($roots[$path])"
            if ($escaped) { ConvertTo-ToneplyCcArgument $map } else { $map }
            if ($IsWindows -and $path.Contains('\')) {
                $slash = $map.Replace('\', '/')
                if ($escaped) { ConvertTo-ToneplyCcArgument $slash } else { $slash }
            }
        }
    )
    Set-ToneplyCcOption $gnu ($flags -join ' ')
}

# Cargo separates encoded arguments with US. Only plain flags split on whitespace.
$previousFlags = $env:CARGO_ENCODED_RUSTFLAGS
$previousOffline = $env:CARGO_NET_OFFLINE
$flags = @(
    if ($null -ne $previousFlags) { $previousFlags }
    else { -split ($env:RUSTFLAGS ?? $env:CARGO_BUILD_RUSTFLAGS ?? '') }
    # rustc takes the last match, so more specific prefixes go last.
    foreach ($path in $orderedRoots) {
        "--remap-path-prefix=$path=/$($roots[$path])"
    }
)
$arguments = @(
    if ($Offline) { '--offline' }
    'package', '--target', 'windows', '--out', $OutDir
)
Push-Location -LiteralPath $repo
try {
    Add-ToneplyCcMappings
    $env:CARGO_ENCODED_RUSTFLAGS = ($flags -ne '') -join [char]31
    if ($Offline) { $env:CARGO_NET_OFFLINE = 'true' }
    & $cli @arguments
    if ($LASTEXITCODE -ne 0) { throw "NSH Windows packaging failed (exit code $LASTEXITCODE)." }
} finally {
    foreach ($key in $previousCc.Keys) { [Environment]::SetEnvironmentVariable($key, $previousCc[$key]) }
    $env:CARGO_ENCODED_RUSTFLAGS = $previousFlags
    if ($Offline) { $env:CARGO_NET_OFFLINE = $previousOffline }
    Pop-Location
}
