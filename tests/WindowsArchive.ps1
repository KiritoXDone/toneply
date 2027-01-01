#requires -Version 7.2
# This test copies the archive script and grant policy, writes synthetic PE headers and
# zero-byte-valued asset placeholders, and never runs an executable fixture.
[CmdletBinding()]
param([string] $Script = (Join-Path $PSScriptRoot '..\scripts\windows\archive-win.ps1'))
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$base = Join-Path $PSScriptRoot ('archive-proof-' + [Guid]::NewGuid().ToString('N'))
$target = Join-Path $base 'scripts\windows\archive-win.ps1'
$dist = Join-Path $base 'dist'
$app = Join-Path $dist 'Toneply'
$exe = Join-Path $app 'Toneply.exe'
$zip = Join-Path $dist 'Toneply-0.1.0-windows-x64.zip'
$rules = Join-Path $app 'nsh\capabilities.json'
$updater = Join-Path $app 'nsh\assets\nsh-updater.json'
$code = Join-Path $app 'nsh\bundle.nshc'
$sourceManifest = Join-Path $base 'nsh.json'

function New-TestPe([string] $Case) {
    $pe = [byte[]]::new(0x600)
    function Set-Word([int] $At, [uint16] $Number) { [BitConverter]::GetBytes($Number).CopyTo($pe, $At) }
    function Set-Dword([int] $At, [uint32] $Number) { [BitConverter]::GetBytes($Number).CopyTo($pe, $At) }
    Set-Word 0 0x5a4d
    Set-Dword 0x3c 0x80
    Set-Dword 0x80 0x4550
    Set-Word 0x84 0x8664
    Set-Word 0x86 1
    Set-Word 0x94 0xf0
    Set-Word 0x98 0x20b
    Set-Word (0x98+68) 2
    Set-Dword (0x98+108) 16
    # One section, RVA 0x1000 maps to file offset 0x200.
    Set-Dword (0x188+12) 0x1000
    Set-Dword (0x188+16) 0x400
    Set-Dword (0x188+20) 0x200
    Set-Dword (0x98+112+8) 0x1000
    Set-Dword (0x98+116+8) 40
    Set-Dword 0x20c 0x1100
    $normal = $Case -eq 'direct' ? 'WebView2Loader.dll' : 'KERNEL32.dll'
    [Text.Encoding]::ASCII.GetBytes($normal).CopyTo($pe, 0x300)
    if ($Case -ne 'no-delay') {
        Set-Dword (0x98+112+104) 0x1080
        Set-Dword (0x98+116+104) 64
        Set-Dword 0x280 1
        Set-Dword 0x284 0x1140
        $delayed = $Case -eq 'delay' ? 'WEBVIEW2LOADER.DLL' : 'mfplat.dll'
        [Text.Encoding]::ASCII.GetBytes($delayed).CopyTo($pe, 0x340)
    }
    if ($Case -eq 'invalid-rva') { Set-Dword 0x20c 0x2000 }
    if ($Case -eq 'truncated') { Set-Dword (0x98+116+104) 32 }
    if ($Case -eq 'ascii') { [Text.Encoding]::ASCII.GetBytes('WebView2Loader.dll').CopyTo($pe, 0x400) }
    if ($Case -eq 'wide') { [Text.Encoding]::Unicode.GetBytes('CreateCoreWebView2EnvironmentWithOptions').CopyTo($pe, 0x400) }
    if ($Case -eq 'controller') { [Text.Encoding]::ASCII.GetBytes('cannot create a WebView2 controller').CopyTo($pe, 0x400) }
    if ($Case -eq 'profile') { [Text.Encoding]::ASCII.GetBytes('D:\Users\builder\src\lib.rs').CopyTo($pe, 0x400) }
    if ($Case -eq 'wide-profile') { [Text.Encoding]::Unicode.GetBytes('c:/users/builder name/src/main.rs').CopyTo($pe, 0x400) }
    if ($Case -eq 'remapped') { [Text.Encoding]::ASCII.GetBytes('/cargo/registry/src/core/lib.rs').CopyTo($pe, 0x400) }
    [IO.File]::WriteAllBytes($exe, $pe)
}

function Write-JsonFile([string] $Path, $Object) {
    [IO.File]::WriteAllText($Path, (ConvertTo-Json -Depth 10 -InputObject $Object))
}

function Write-TestBundle([string] $Marker = 'extensions *.nshpkg netease-open: RSA_SHA256',
        [Text.Encoding] $Encoding = [Text.Encoding]::ASCII) {
    $header = [Text.Encoding]::ASCII.GetBytes(([char]0x1d).ToString() + 'QuickJS bundle.js ')
    [IO.File]::WriteAllBytes($code, [byte[]]($header + $Encoding.GetBytes($Marker)))
}

function Test-ArchiveCase([string] $Case, [string] $Expected = '') {
    $caught = ''
    try { & $target -OutDir $dist } catch { $caught = $_.Exception.Message }
    if (!$Expected) {
        if ($caught) { throw "$Case failed unexpectedly ($caught)." }
        if (!(Test-Path -LiteralPath $zip) -or !(Test-Path -LiteralPath "$zip.sha256")) { throw 'No verified test package.' }
        Remove-Item -LiteralPath @($zip, "$zip.sha256")
    } elseif ($caught -notmatch $Expected -or (Test-Path -LiteralPath $zip)) {
        throw "$Case expected rejection matching $Expected, got '$caught'."
    }
    Write-Host "PASS $Case"
}

try {
    foreach ($d in 'scripts\windows','assets\FirstPlay','dist\Toneply\nsh\assets\assets\FirstPlay') {
        [void][IO.Directory]::CreateDirectory((Join-Path $base $d))
    }
    Copy-Item -LiteralPath $Script -Destination $target
    $sourceGrants = Join-Path (Split-Path (Split-Path $Script)) 'source-grants.json'
    Copy-Item -LiteralPath $sourceGrants -Destination (Join-Path $base 'scripts')
    foreach ($f in 'toneply.svg','toneply-template.svg','toneply-ivory.svg','toneply-vermilion.svg',
        'FirstPlay/tide.png','FirstPlay/tide.mp3','FirstPlay/tide.lrc') {
        [IO.File]::WriteAllBytes((Join-Path $base "assets/$f"), [byte[]]@(0))
        [IO.File]::WriteAllBytes((Join-Path $app "nsh/assets/assets/$f"), [byte[]]@(0))
    }
    [IO.File]::WriteAllBytes((Join-Path $app 'nsh/icon.ico'), [byte[]]@(0))
    Write-TestBundle
    $root = [Convert]::ToBase64String([byte[]](1..32))
    $other = [Convert]::ToBase64String([byte[]](32..1))
    $domains = @('music.163.com','163cn.tv','p1.music.126.net','p2.music.126.net')
    $project = @{
        name = 'Toneply'; id = 'io.github.kiritoxdone.toneply'; version = '0.1.0'; application = @{quitMode = 'platform'}
        build = 1; extensions = @{api='1.0'; roots=@($root)}
        capabilities = @{
            audio = $true
            network = @{ hosts = $domains; http = @(
                @{host='openapi.music.163.com'; methods=@('POST'); scheme='https'; port=443; pathPrefix='/openapi/music/basic/'}
                @{host='*.music.126.net'; methods=@('GET'); scheme='https'; port=443}
            )}
        }
    }
    $caps = @{
        audio = $true; process = @{execute=@()}
        network = @{ hosts = $domains; http = @(
            @{host='*.music.126.net'; methods=@('GET'); schemes=@('https'); port=443}
            @{host='openapi.music.163.com'; methods=@('POST'); schemes=@('https'); port=443; pathPrefixes=@('/openapi/music/basic/')}
        )}
    }
    $catalogGrants = @{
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
    foreach ($domain in $catalogGrants.Keys) {
        foreach ($prefix in $catalogGrants[$domain]) {
            $project.capabilities.network.http += @{host=$domain; methods=@('GET'); scheme='https'; port=443; pathPrefix=$prefix}
            $caps.network.http += @{host=$domain; methods=@('GET'); schemes=@('https'); port=443; pathPrefixes=@($prefix)}
        }
    }
    $catalogCount = $caps.network.http.Count
    $sourceRules = Get-Content -Raw -LiteralPath $sourceGrants | ConvertFrom-Json -AsHashtable
    $project.capabilities.network.http += $sourceRules
    $caps.network.http += $sourceRules
    $manifest = @{id=$project.id; version=$project.version; name=$project.name; application=$project.application}
    $metadata = @{id=$project.id; name=$project.name; version=$project.version; build=$project.build
        extensions=@{api='1.0'; roots=@($root)}}
    Write-JsonFile $sourceManifest $project
    Write-JsonFile (Join-Path $app 'nsh/app.json') $manifest
    Write-JsonFile $updater $metadata
    Write-JsonFile $rules $caps
    # Even a pre-existing setup executable must not make a missing NSH
    # recipe (or a missing compiler) pass the CI gate.
    $stale = Join-Path $dist 'Toneply-setup.exe'
    [IO.File]::WriteAllText($stale, 'stale')
    $caught = ''
    try { & $target -OutDir $dist -RequireInstaller } catch { $caught = $_.Exception.Message }
    if ($caught -notmatch 'requires NSH Setup ISCC.exe' -or (Test-Path -LiteralPath $zip)) {
        throw "Expected the installer gate to fail, got '$caught'."
    }
    Remove-Item -LiteralPath $stale
    foreach ($choice in 'clean','no-delay','remapped') {
        New-TestPe $choice
        Test-ArchiveCase $choice
    }
    foreach ($choice in 'direct','delay') {
        New-TestPe $choice
        Test-ArchiveCase $choice 'WebView2 dependency in PE imports'
    }
    foreach ($choice in 'ascii','wide','controller') {
        New-TestPe $choice
        Test-ArchiveCase $choice 'WebView2 loader reference'
    }
    foreach ($choice in 'profile','wide-profile') {
        New-TestPe $choice
        Test-ArchiveCase $choice 'Local build path in Windows executable'
    }
    New-TestPe 'invalid-rva'
    Test-ArchiveCase 'invalid-rva' 'Unmapped PE'
    New-TestPe 'truncated'
    Test-ArchiveCase 'truncated' 'Unterminated PE'
    New-TestPe 'clean'
    Remove-Item -LiteralPath $updater
    Test-ArchiveCase 'missing-trust' 'Missing extension trust metadata'
    [IO.File]::WriteAllText($updater, '{"extensions":{"roots":[],"roots":[]}}')
    Test-ArchiveCase 'duplicate-root-field' 'Duplicate JSON field'
    foreach ($sample in @(
        @{key='id'; value='wrong'}, @{key='name'; value='other'}, @{key='version'; value='1.0.0'},
        @{key='build'; value=2}, @{key='build'; value=$true}, @{key='build'; value='1'},
        @{key='updater'; value=@{}}, @{key='url'; value='https://example.invalid'},
        @{key='extensions'; value=@{api='1.1';roots=@($root)}},
        @{key='extensions'; value=@{api='1.0';roots=@($root);plugins=@('provider.nshpkg')}},
        @{key='extensions'; value=@{api='1.0';roots=@($other)}}
    )) {
        $bad = $metadata.Clone()
        $bad[$sample.key] = $sample.value
        Write-JsonFile $updater $bad
        Test-ArchiveCase ("unexpected-" + $sample.key) 'extension metadata|extension API'
    }
    # Even matching source and package must not enable arbitrary trust.
    foreach ($sample in @(
        @{label='empty'; roots=@()}, @{label='extra'; roots=@($root, $other)},
        @{label='scalar'; roots=$root}, @{label='wrong-type'; roots=@(12)},
        @{label='blank'; roots=@('')}, @{label='whitespace'; roots=@($root + ' ')},
        @{label='noncanonical'; roots=@($root.Substring(0, 42) + 'B=')},
        @{label='invalid'; roots=@('!' + $root.Substring(1))},
        @{label='zero'; roots=@([Convert]::ToBase64String([byte[]]::new(32)))},
        @{label='short'; roots=@([Convert]::ToBase64String([byte[]](1..31)))},
        @{label='long'; roots=@([Convert]::ToBase64String([byte[]](1..33)))}
    )) {
        $bad = $metadata.Clone()
        $bad.extensions = @{api='1.0'; roots=$sample.roots}
        $badProject = $project.Clone()
        $badProject.extensions = $bad.extensions
        Write-JsonFile $updater $bad
        Write-JsonFile $sourceManifest $badProject
        Test-ArchiveCase ("root-" + $sample.label) 'extension root'
    }
    Write-JsonFile $updater $metadata
    $badProject = $project.Clone()
    $badProject.updater = @{}
    Write-JsonFile $sourceManifest $badProject
    Test-ArchiveCase 'source-updater' 'online updater'
    Write-JsonFile $sourceManifest $project
    foreach ($name in 'provider.nshpkg', 'nsh/assets/assets/provider.NSHPKG') {
        $extra = Join-Path $app $name
        [IO.File]::WriteAllText($extra, 'synthetic package')
        Test-ArchiveCase 'bundled-provider' 'Bundled extension package'
        Remove-Item -LiteralPath $extra
    }
    [IO.File]::WriteAllText($code, 'bundle.js')
    Test-ArchiveCase 'not-quickjs' 'compiled NSH'
    foreach ($encoding in [Text.Encoding]::ASCII, [Text.Encoding]::Unicode, [Text.Encoding]::BigEndianUnicode) {
        foreach ($marker in 'OPENAPI.MUSIC.163.COM', '/openapi/music/basic/') {
            Write-TestBundle $marker $encoding
            Test-ArchiveCase 'embedded-provider' 'provider endpoints'
        }
        foreach ($marker in 'WebView', 'WebKit', 'outchain/player', 'sourceMappingURL') {
            Write-TestBundle $marker $encoding
            Test-ArchiveCase 'browser-or-debug' 'Browser code'
        }
    }
    Write-TestBundle
    Test-ArchiveCase 'restored-clean'
    foreach ($name in 'WebView2Loader.dll','WebView2Loader.LICENSE.txt') {
        $extra = Join-Path $app $name
        [IO.File]::WriteAllBytes($extra,[byte[]]@(0))
        Test-ArchiveCase $name 'WebView2 files'
        Remove-Item -LiteralPath $extra
    }
    $caps.webview = @{hosts=@()}
    Write-JsonFile $rules $caps
    Test-ArchiveCase 'empty-webview' 'no WebView capability'
    $caps.Remove('webview')
    $caps.webView = $null
    Write-JsonFile $rules $caps
    Test-ArchiveCase 'mixed-case-webview' 'no WebView capability'
    $caps.Remove('webView')
    $caps.network.sockets = @('127.0.0.1:1234')
    Write-JsonFile $rules $caps
    Test-ArchiveCase 'sockets' 'network hosts'
    $caps.network.Remove('sockets')
    $caps.network.http[0].schemes = @('http','https')
    Write-JsonFile $rules $caps
    Test-ArchiveCase 'wider-audio-scheme' 'HTTP schemes'
    $caps.network.http[0].schemes = @('https')
    $caps.network.http[1].pathPrefixes = @('/openapi/')
    Write-JsonFile $rules $caps
    Test-ArchiveCase 'wider-api-path' 'HTTP pathPrefixes'
    $caps.network.http[1].pathPrefixes = @('/openapi/music/basic/')
    $allRules = $caps.network.http
    $caps.network.http = @($allRules | Where-Object { !($_['pathPrefixes'] -like '*/toneply-themes/*') })
    Write-JsonFile $rules $caps
    Test-ArchiveCase 'missing-theme-repository' 'HTTP grant count'
    $caps.network.http = $allRules
    Write-JsonFile $rules $caps
    for ($i = 2; $i -lt $catalogCount; $i++) {
        $rule = $caps.network.http[$i]
        $domain = $rule.host
        $prefix = $rule.pathPrefixes[0]
        $wider = $domain -eq 'imgessl.kugou.com' ? '/other/' : '/'
        $editable = $project.capabilities.network.http[$i]
        $wrongPaths = @($wider)
        if ($catalogGrants[$domain] -is [array]) {
            $peer = $catalogGrants[$domain] | Where-Object { $_ -cne $prefix }
            $wrongChannel = $prefix.EndsWith('/sources/') ? $prefix.Replace('/sources/', '/v1/') : $prefix.Replace('/v1/', '/v2/')
            $wrongPaths += @($peer, $prefix.TrimEnd('/'), $wrongChannel, $prefix.ToLowerInvariant())
        }
        foreach ($wrong in $wrongPaths) {
            $editable.pathPrefix = $wrong
            Write-JsonFile $sourceManifest $project
            Test-ArchiveCase "source-path-$domain$prefix-to-$wrong" 'HTTP pathPrefixes'
        }
        $editable.pathPrefix = $prefix
        Write-JsonFile $sourceManifest $project
        foreach ($change in @(
            @{key='host'; value="*.$domain"}, @{key='methods'; value=@('GET','POST')},
            @{key='port'; value=80}, @{key='schemes'; value=@('https','http')},
            @{key='pathPrefix'; value='/'}
            foreach ($wrong in $wrongPaths) { @{key='pathPrefixes'; value=@($wrong)} }
            if ($catalogGrants[$domain] -is [array]) { @{key='pathPrefixes'; value=@($prefix,$peer)} }
        )) {
            $bad = $rule.Clone()
            $bad[$change.key] = $change.value
            $caps.network.http[$i] = $bad
            Write-JsonFile $rules $caps
            Test-ArchiveCase ("$domain$prefix-" + $change.key + '-' + ($change.value -join ',')) 'HTTP grant|HTTP methods|HTTP port|HTTP schemes|HTTP pathPrefixes'
        }
        $caps.network.http[$i] = $rule
        Write-JsonFile $rules $caps
    }
    $post = @($caps.network.http | Where-Object {
        $_.host -eq 'gateway.kugou.com' -and $_.methods -contains 'POST'
    })[0]
    $saved = $post.pathPrefixes
    $post.pathPrefixes = @('/')
    Write-JsonFile $rules $caps
    Test-ArchiveCase 'reject-source-api-root' 'HTTP pathPrefixes'
    $post.pathPrefixes = $saved
    Write-JsonFile $rules $caps
    Test-ArchiveCase 'restored-network'
    Write-Host 'PASS synthetic native archive cases'
} finally {
    if (Test-Path -LiteralPath $base) { Remove-Item -Recurse -Force -LiteralPath $base }
}
