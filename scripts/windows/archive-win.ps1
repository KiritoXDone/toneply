#requires -Version 7.2
# Validate an existing x64 build without running it. Keep NSH's own outputs
# intact and publish a versioned ZIP and, with NSH Setup, a verified installer.
[CmdletBinding()]
param(
    [string] $OutDir = (Join-Path $PSScriptRoot '..\..\dist'),
    [switch] $RequireInstaller
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$dest = (Get-Item -LiteralPath $OutDir).FullName
$app = Join-Path $dest 'Toneply'
$recipe = Join-Path $dest 'Toneply.iss'
$iscc = Get-Command -Name 'ISCC.exe' -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
# The original Inno Setup also uses the name ISCC. The release verifier
# understands the NSH Setup format and ships its own redistribution notices.
$hasSetup = $iscc -and (Test-Path -LiteralPath (Join-Path ([IO.Path]::GetDirectoryName($iscc.Source)) 'LICENSES-CRATES.txt') -PathType Leaf)
if ($RequireInstaller -and (!$hasSetup -or !(Test-Path -LiteralPath $recipe -PathType Leaf))) {
    throw 'The release requires NSH Setup ISCC.exe on PATH and the generated Toneply.iss.'
}

function Assert-UniqueJsonFields([System.Text.Json.JsonElement] $Element) {
    if ($Element.ValueKind -eq [System.Text.Json.JsonValueKind]::Object) {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($property in $Element.EnumerateObject()) {
            if (!$seen.Add($property.Name)) { throw 'Duplicate JSON field in release metadata.' }
            Assert-UniqueJsonFields $property.Value
        }
    } elseif ($Element.ValueKind -eq [System.Text.Json.JsonValueKind]::Array) {
        foreach ($item in $Element.EnumerateArray()) { Assert-UniqueJsonFields $item }
    }
}

function Read-Manifest([string] $Path) {
    # ConvertFrom-Json alone keeps only the last occurrence of a duplicate.
    $json = [IO.File]::ReadAllText($Path)
    $doc = [System.Text.Json.JsonDocument]::Parse($json)
    try {
        if ($doc.RootElement.ValueKind -ne [System.Text.Json.JsonValueKind]::Object) {
            throw 'Expected a release metadata object.'
        }
        Assert-UniqueJsonFields $doc.RootElement
    } finally { $doc.Dispose() }
    return ConvertFrom-Json -InputObject $json -AsHashtable
}

function Assert-ExtensionMetadata([Collections.IDictionary] $Project, [Collections.IDictionary] $Metadata) {
    # NSH stores extension trust in the updater asset even for an offline
    # installer. The application must not acquire a remote update channel.
    $fields = @('id', 'name', 'version', 'build', 'extensions')
    if ($Project.Keys -contains 'updater' -or (Compare-Object -CaseSensitive $fields @($Metadata.Keys))) {
        throw 'Unexpected extension metadata fields or online updater.'
    }
    foreach ($document in @($Project, $Metadata)) {
        foreach ($field in $fields) {
            if ($document.Keys -cnotcontains $field) { throw 'Missing extension metadata field.' }
        }
        $build = $document['build']
        if (($build -isnot [int] -and $build -isnot [long]) -or $build -lt 1) {
            throw 'Invalid extension metadata build.'
        }
        $extensions = $document['extensions']
        if ($extensions -isnot [Collections.IDictionary] -or
            (Compare-Object -CaseSensitive @('api', 'roots') @($extensions.Keys)) -or
            $extensions['api'] -isnot [string] -or $extensions['api'] -cne '1.0') {
            throw 'Unexpected extension API or settings.'
        }
        $roots = $extensions['roots']
        if ($roots -isnot [array] -or $roots.Count -ne 1 -or $roots[0] -isnot [string] -or
            $roots[0] -cnotmatch '\A[A-Za-z0-9+/]{43}=\z') {
            throw 'Expected one Base64 extension root.'
        }
        # Some .NET versions reject nonzero padding bits during decoding.
        # Use the same diagnostic when only the re-encode check catches it.
        try {
            $bytes = [Convert]::FromBase64String($roots[0])
        } catch {
            throw 'Expected a canonical 32-byte extension root.'
        }
        if ($bytes.Length -ne 32 -or !($bytes -ne 0) -or
            [Convert]::ToBase64String($bytes) -cne $roots[0]) {
            throw 'Expected a canonical 32-byte extension root.'
        }
    }
    foreach ($field in 'id', 'name', 'version') {
        if ($Metadata[$field] -isnot [string] -or $Project[$field] -isnot [string] -or
            ![string]::Equals($Metadata[$field], $Project[$field], [StringComparison]::Ordinal)) {
            throw 'Extension metadata identity differs from nsh.json.'
        }
    }
    if ($Project.build -ne $Metadata.build -or $Project.extensions.roots[0] -cne $Metadata.extensions.roots[0]) {
        throw 'Extension metadata build or root differs from nsh.json.'
    }
}

function Assert-HostBytecode([string] $Path) {
    $code = [IO.File]::ReadAllBytes($Path)
    if ($code[0] -ne 0x1d -or
        ![Text.Encoding]::ASCII.GetString($code, 0, [Math]::Min(64, $code.Length)).Contains('bundle.js')) {
        throw 'Expected compiled NSH 0.12 bytecode.'
    }
    # QuickJS stores both one-byte and UTF-16 atoms. The provider is installed
    # separately. Its network grant still belongs in capabilities.json.
    $atoms = [Text.Encoding]::Latin1.GetString($code).Replace([string][char]0, '')
    if ($atoms -match 'openapi\.music\.163\.com|/openapi/music/basic/') {
        throw 'Unexpected provider endpoints in host bytecode.'
    }
    if ($atoms -match 'webview|webkit|outchain/player|sourceMappingURL|sourcesContent|nsh/test|\.tsx\b|/Users/|/private/var/folders/|/home/|[A-Z]:[\\/]Users[\\/]') {
        throw 'Browser code, debug resource or local build path in application bytecode.'
    }
}

function Assert-NativePlayerGrants([Collections.IDictionary] $Grants) {
    if ($Grants.Keys -contains 'webview' -or $Grants['audio'] -isnot [bool] -or !$Grants['audio']) {
        throw 'Expected native audio and no WebView capability.'
    }
    $network = $Grants['network']
    $hosts = @('music.163.com', '163cn.tv', 'p1.music.126.net', 'p2.music.126.net')
    # NSH serializes scheme and pathPrefix as schemes and pathPrefixes.
    # Pin both the editable manifest and the packaged grants to the same policy.
    $getPrefixes = @{
        'u.y.qq.com' = '/cgi-bin/musicu.fcg'
        'c.y.qq.com' = '/splcloud/fcgi-bin/smartbox_new.fcg'
        'qpic.y.qq.com' = '/music_cover/'
        'y.gtimg.cn' = '/music/'
        'mobiles.kugou.com' = '/api/v3/'
        'm.kugou.com' = '/plist/index'
        'imgessl.kugou.com' = '/'
        'api.github.com' = @('/repos/Kindness-Net/toneply-plugins/contents/sources/',
                             '/repos/Kindness-Net/toneply-themes/contents/v1/')
        'raw.githubusercontent.com' = @('/Kindness-Net/toneply-plugins/main/sources/',
                                        '/Kindness-Net/toneply-themes/main/v1/')
    }
    $sourceRules = Get-Content -Raw -LiteralPath (Join-Path $repo 'scripts/source-grants.json') |
        ConvertFrom-Json -AsHashtable
    $expected = @(
        foreach ($sourceRule in $sourceRules) { $sourceRule }
        @{ host = 'openapi.music.163.com'; methods = @('POST'); schemes = @('https')
           port = 443; pathPrefixes = @('/openapi/music/basic/') }
        @{ host = '*.music.126.net'; methods = @('GET'); schemes = @('https'); port = 443 }
        foreach ($domain in $getPrefixes.Keys) {
            foreach ($prefix in $getPrefixes[$domain]) {
                @{ host = $domain; methods = @('GET'); schemes = @('https'); port = 443; pathPrefixes = @($prefix) }
            }
        }
    )
    if ($network -isnot [Collections.IDictionary] -or $network.Count -ne 2 -or
        $network['hosts'] -isnot [array] -or $network['http'] -isnot [array] -or
        $network.http.Count -ne $expected.Count -or (Compare-Object -CaseSensitive $hosts $network.hosts)) {
        throw 'Unexpected network hosts, sockets or HTTP grant count.'
    }
    foreach ($rule in $expected) {
        $rows = @($network.http | Where-Object {
            $_['host'] -ceq $rule.host -and $_['methods'] -ccontains $rule.methods[0]
        })
        # Multiple rules can share a host and method. Select by prefix, then compare
        # every field including the complete ordered list of paths and methods.
        if ($rows.Count -gt 1 -and $rule.Contains('pathPrefixes')) {
            $rows = @($rows | Where-Object {
                $_['pathPrefix'] -ceq $rule.pathPrefixes[0] -or $_['pathPrefixes'] -ccontains $rule.pathPrefixes[0]
            })
            if ($rows.Count -ne 1) { throw "Missing or duplicate HTTP pathPrefixes for $($rule.host)" }
        }
        if ($rows.Count -ne 1 -or $rows[0].Count -ne $rule.Count) {
            throw "Missing, duplicate or unexpected HTTP grant for $($rule.host)"
        }
        $row = $rows[0]
        foreach ($key in $rule.Keys) {
            $value = $row[$key]
            if ($key -eq 'schemes' -and $row.Contains('scheme')) {
                if ($row['scheme'] -isnot [string] -or $row.Contains($key)) { throw 'Invalid HTTP scheme.' }
                $value = @($row['scheme'])
            }
            if ($key -eq 'pathPrefixes' -and $row.Contains('pathPrefix')) {
                if ($row['pathPrefix'] -isnot [string] -or $row.Contains($key)) { throw 'Invalid HTTP pathPrefix.' }
                $value = @($row['pathPrefix'])
            }
            if (![string]::Equals((ConvertTo-Json -Compress -InputObject $value),
                (ConvertTo-Json -Compress -InputObject $rule[$key]), [StringComparison]::Ordinal)) {
                throw "Unexpected HTTP $key for $($rule.host)"
            }
        }
    }
}

function Assert-NativePlayerImage([string] $Path) {
    # Parse the file directly. Never load an unverified executable or a DLL.
    $pe = [IO.File]::ReadAllBytes($Path)
    $header = [BitConverter]::ToUInt32($pe, 0x3c)
    if ([BitConverter]::ToUInt16($pe, 0) -ne 0x5a4d -or
        [BitConverter]::ToUInt32($pe, $header) -ne 0x4550 -or
        [BitConverter]::ToUInt16($pe, $header + 4) -ne 0x8664) {
        throw "Expected x64 PE image in $Path"
    }
    $optional = $header + 24
    $sections = [BitConverter]::ToUInt16($pe, $header + 6)
    $table = $optional + [BitConverter]::ToUInt16($pe, $header + 20)
    $directories = [BitConverter]::ToUInt32($pe, $optional + 108)
    if ([BitConverter]::ToUInt16($pe, $optional) -ne 0x20b -or
        [BitConverter]::ToUInt16($pe, $optional + 68) -ne 2 -or
        $sections -lt 1 -or $sections -gt 96 -or $table + 40 * $sections -gt $pe.Length -or
        $directories -lt 2 -or $directories -gt 16 -or $optional + 112 + 8 * $directories -gt $table) {
        throw 'Expected a valid Windows PE32+ GUI executable.'
    }

    # Import descriptors and names contain virtual addresses relative to the
    # image base. Only bytes actually backed by a file section are readable.
    function Get-PeFileOffset([long] $Rva, [int] $Size) {
        for ($i = 0; $i -lt $sections; $i++) {
            $section = $table + 40 * $i
            $delta = $Rva - [BitConverter]::ToUInt32($pe, $section + 12)
            $rawSize = [BitConverter]::ToUInt32($pe, $section + 16)
            if ($delta -ge 0 -and $delta + $Size -le $rawSize) {
                $offset = $delta + [BitConverter]::ToUInt32($pe, $section + 20)
                if ($offset + $Size -le $pe.Length) { return [int]$offset }
            }
        }
        throw 'Unmapped PE import address.'
    }

    # IMAGE_IMPORT_DESCRIPTOR and IMAGE_DELAYLOAD_DESCRIPTOR.
    foreach ($kind in @(@{ index = 1; width = 20; name = 12 }, @{ index = 13; width = 32; name = 4 })) {
        if ($kind.index -ge $directories) { continue }
        $entry = $optional + 112 + 8 * $kind.index
        $rva = [BitConverter]::ToUInt32($pe, $entry)
        $size = [BitConverter]::ToUInt32($pe, $entry + 4)
        if (!$rva -and !$size -and $kind.index -eq 13) { continue }
        if (!$rva -or $size -lt $kind.width -or $size -gt $pe.Length) { throw 'Invalid PE import table.' }
        $terminated = $false
        for ($at = 0; $at + $kind.width -le $size; $at += $kind.width) {
            $descriptor = Get-PeFileOffset ($rva + $at) $kind.width
            $nameRva = [BitConverter]::ToUInt32($pe, $descriptor + $kind.name)
            if (!$nameRva) {
                for ($field = 0; $field -lt $kind.width; $field += 4) {
                    if ([BitConverter]::ToUInt32($pe, $descriptor + $field)) { throw 'Missing PE import name.' }
                }
                if (!$at -and $kind.index -eq 1) { throw 'Empty PE import table.' }
                $terminated = $true
                break
            }
            if ($kind.index -eq 13 -and !([BitConverter]::ToUInt32($pe, $descriptor) -band 1)) {
                throw 'Unsupported non-RVA delay import.'
            }
            $start = Get-PeFileOffset $nameRva 1
            $end = [Array]::IndexOf($pe, [byte]0, $start)
            if ($end -le $start -or $end - $start -gt 512) { throw 'Invalid PE DLL name.' }
            $dll = [Text.Encoding]::ASCII.GetString($pe, $start, $end - $start)
            if ($dll -match 'WebView2') { throw "Unexpected WebView2 dependency in PE imports ($dll)." }
        }
        if (!$terminated) { throw 'Unterminated PE import table.' }
    }

    # Panic locations can retain the builder's profile even in a stripped
    # release. Check narrow strings and UTF-16 before publishing the ZIP.
    $bytes = [Text.Encoding]::Latin1.GetString($pe)
    if ($bytes.Replace([string][char]0, '') -match '[a-z]:[\\/](?:Users|Documents and Settings)[\\/]') {
        throw 'Local build path in Windows executable. Remap Rust and C source paths before packaging.'
    }
    # NSH 0.12 native/web.rs uses LoadLibraryW on GNU and a static loader on
    # MSVC. The last two diagnostics occur only in its enabled controller.
    foreach ($symbol in 'WebView2Loader.dll', 'WebView2LoaderStatic', 'CreateCoreWebView2Environment',
        'GetAvailableCoreWebView2BrowserVersionString', 'the WebView2 runtime cannot host it in a visual',
        'cannot create a WebView2 controller') {
        $wide = [Text.Encoding]::Latin1.GetString([Text.Encoding]::Unicode.GetBytes($symbol))
        if ($bytes.Contains($symbol, [StringComparison]::OrdinalIgnoreCase) -or
            $bytes.Contains($wide, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Unexpected WebView2 loader reference ($symbol). Rebuild the Windows release runner."
        }
    }
}

function Get-ReleaseFiles([string] $Root) {
    $files = @{}
    foreach ($entry in @((Get-Item -LiteralPath $Root)) + @(Get-ChildItem -LiteralPath $Root -Recurse -Force)) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked input in release tree.' }
        if ($entry.Name -match 'WebView2') { throw 'WebView2 files found. Rebuild into a fresh output directory.' }
        if ($entry.Name -match '\.nshpkg$') { throw 'Bundled extension package in release tree.' }
        if ($entry.PSIsContainer) { continue }
        $name = [IO.Path]::GetRelativePath($Root, $entry.FullName).Replace('\', '/')
        if ($files.ContainsKey($name) -or -not $entry.Length) { throw "Duplicate or empty file $name" }
        $files[$name] = (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash
    }
    return $files
}

$project = Read-Manifest (Join-Path $repo 'nsh.json')
$version = $project.version
if ($version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Unexpected version.' }
$source = Get-ReleaseFiles $app
$manifest = Read-Manifest (Join-Path $app 'nsh\app.json')
if ($manifest.Keys -contains 'updater' -or $manifest.Keys -contains 'extensions' -or
    $manifest.id -cne 'io.github.kiritoxdone.toneply' -or $manifest.name -cne 'Toneply' -or
    $manifest.id -cne $project.id -or $manifest.name -cne $project.name -or
    $manifest.version -cne $version -or $manifest.application.quitMode -cne $project.application.quitMode) {
    throw 'Wrong application identity, version or window policy.'
}
if (!$source.ContainsKey('nsh/assets/nsh-updater.json')) { throw 'Missing extension trust metadata.' }
Assert-ExtensionMetadata $project (Read-Manifest (Join-Path $app 'nsh\assets\nsh-updater.json'))
Assert-HostBytecode (Join-Path $app 'nsh\bundle.nshc')

$permissions = Read-Manifest (Join-Path $app 'nsh\capabilities.json')
if ($permissions.process.execute.Count) { throw 'Unexpected process access.' }
Assert-NativePlayerGrants $project.capabilities
Assert-NativePlayerGrants $permissions
foreach ($key in $project.capabilities.Keys) {
    if ($key -eq 'network') { continue }
    $expected = $project.capabilities[$key]
    $actual = $permissions[$key]
    if ($expected -is [Collections.IDictionary]) {
        foreach ($member in $expected.Keys) {
            if ((ConvertTo-Json -Compress -InputObject $expected[$member]) -cne
                (ConvertTo-Json -Compress -InputObject $actual[$member])) { throw "Wrong capability $key.$member" }
        }
    } elseif ($actual -ne $expected) { throw "Wrong capability $key" }
}

Assert-NativePlayerImage (Join-Path $app 'Toneply.exe')
$required = @('Toneply.exe', 'nsh/icon.ico', 'nsh/app.json',
    'nsh/capabilities.json', 'nsh/bundle.nshc', 'nsh/assets/nsh-updater.json')
foreach ($asset in 'toneply.svg', 'toneply-template.svg', 'toneply-ivory.svg', 'toneply-vermilion.svg',
        'FirstPlay/tide.png', 'FirstPlay/tide.mp3', 'FirstPlay/tide.lrc') {
    $key = "nsh/assets/assets/$asset"
    $required += $key
    $original = (Get-FileHash -LiteralPath (Join-Path $repo "assets/$asset") -Algorithm SHA256).Hash
    if ($source[$key] -ne $original) { throw "Missing or stale asset $asset" }
}
if (Compare-Object -CaseSensitive $required @($source.Keys)) { throw 'Unexpected release contents.' }

$name = "Toneply-$version-windows-x64.zip"
$work = Join-Path $dest ('.archive-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($work)
try {
    $zip = Join-Path $work $name
    $expanded = Join-Path $work 'expanded'
    [IO.Compression.ZipFile]::CreateFromDirectory($app, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $expanded)
    $copy = Get-ReleaseFiles (Join-Path $expanded 'Toneply')
    if (Compare-Object -CaseSensitive $required @($copy.Keys)) { throw 'Unexpected archive contents.' }
    foreach ($key in $required) {
        if ($copy[$key] -cne $source[$key]) { throw "Archive mismatch in $key" }
    }
    $digest = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    $line = "$digest  $name"
    [IO.File]::WriteAllLines("$zip.sha256", [string[]]@($line))
    $target = Join-Path $dest $name
    [IO.File]::Move($zip, $target, $true)
    [IO.File]::Move("$zip.sha256", "$target.sha256", $true)
    if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $digest) { throw 'Published hash mismatch.' }
    Write-Host "PASS $($copy.Count) files, $((Get-Item -LiteralPath $target).Length) bytes"
    Write-Host $line
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force
}

# NSH's initial Toneply-setup.exe predates the application checks and the
# release notices. Recompile its script from the verified ZIP in isolation.
if ($hasSetup -and (Test-Path -LiteralPath $recipe -PathType Leaf)) {
    $assets = Join-Path $repo 'scripts\release-assets.py'
    & python -B $assets installer $dest --iscc $iscc.Source
    if ($LASTEXITCODE -ne 0) { throw "Windows installer verification failed (exit code $LASTEXITCODE)." }
    Write-Host "PASS Toneply-$version-windows-x64-setup.exe and SHA-256"
} elseif ($RequireInstaller) {
    throw 'Windows installer inputs became unavailable.'
} else {
    Write-Host 'Portable ZIP only. Use NSH Setup ISCC.exe on PATH and Toneply.iss for an installer.'
}
