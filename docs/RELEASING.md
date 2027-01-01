# 发布桌面版

[运行 Desktop release](https://github.com/KiritoXDone/toneply/actions/workflows/release.yml) · [工作流定义](../.github/workflows/release.yml) · [本机构建](../README.md#本机构建) · [已发布版本](https://github.com/KiritoXDone/toneply/releases)

## 先验证，再发布

打开 **Desktop release → Run workflow**，选择包含这份工作流的分支，保持 `create_release` 未勾选。`platform` 默认为 `all`，构建三个平台。只复验 Linux 时选择 `linux`，不分配 Mac 和 Windows 运行器。也可在仓库根目录按需选择一条命令。

```sh
gh workflow run release.yml --ref feat/source-capabilities -f create_release=false
gh workflow run release.yml --ref feat/source-capabilities -f platform=linux -f create_release=false
```

Linux 单端预览只接受手动分支验证。下载 `Toneply-<版本>-linux-x64` 产物，解压后有一个带声明的 `.tar.gz`、对应的 `.sha256` 和一行 `SHA256SUMS`。汇总工具使用 `--linux-preview` 逐项核对，要求来源提交准确，拒绝其他平台、缺失声明和标签构建。正式标签保留 `--complete`，要求同一版本的三端四包。

| 触发方式 | 结果 |
| --- | --- |
| 手动运行，选择 `all`，未勾选 `create_release`（默认） | 仅验证，分支和匹配版本的标签都可用 |
| 手动运行，勾选 `create_release` | 仅接受已推送且版本匹配的标签，创建草稿，等待维护者确认 |
| 推送新的 `v*` 标签 | 校验版本后构建，默认创建草稿。只有仓库变量 `TONEPLY_AUTO_PUBLISH` 为 `true` 时才直接发布 |

1. 核对 [nsh.json](../nsh.json) 的版本和构建号、README 下载地址、[第三方声明](THIRD_PARTY_NOTICES.txt)和[源码说明模板](SOURCE.txt)。当前清单为 `0.1.0`、build `2`。依赖更新后重新核对三个目标的组件和许可。
2. 在预定提交上选 `all` 验证。下载 `Toneply-<版本>` 并解开外层 ZIP，依照下文核验九个文件。汇总产物保留 14 天。`intermediate-*` 是打包中间结果，`linux-evidence` 是 Linux 短测记录，两者均保留 7 天，单独供排查问题使用。
3. 核对源码链接。**分支预览包用触发本次运行的完整提交 SHA**。即使复用版本号，也能从四个包里的 `SOURCE.txt` 下载本次构建的源码、浏览源码树和打开同一提交的构建说明。标签构建使用与版本匹配的 `v<版本>`。
4. 正式发布时确认主分支已包含待发布提交，再创建并单独推送对应的新版本标签。版本号必须与清单完全匹配。已有的 `v0.1.0` 标签和发行附件保持原样。下文文件名以当前清单为例，具体附件以各次构建为准。
5. 复核草稿中的九个附件、源码地址和变更说明。在各目标系统上实际启动应用，另在干净的 Windows 用户环境验证安装、升级与卸载。确认后发布草稿。公开后用未登录的浏览器复查下载和对应源码。

同一引用的任务串行运行。准备、构建和汇总任务只有仓库读取权限。发布任务单独使用 GitHub 提供的写入权限，不检出源码，也无需个人令牌。发布前再次检查标签指向和校验和。如果已有同标签的草稿或正式版，任务会保留原有附件并跳过写入。若上传中断，先检查草稿缺少的文件和原始构建记录。不要移动已发布标签或覆盖已有附件。

## 三端构建

[GitHub 托管运行器](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)使用同一个 [native-shell/setup-nsh v1](https://github.com/native-shell/setup-nsh/tree/269495faecf8b94f9a92de3e40027f4d4f604bfe)，固定到提交 `269495faecf8b94f9a92de3e40027f4d4f604bfe`，输入 `version: '0.12.0'`。三个目标都使用 Rust `1.101.0`。

| 运行器 | Rust 宿主 | 最终应用包（以 0.1.0 为例） |
| --- | --- | --- |
| `macos-15` | `aarch64-apple-darwin` | `Toneply-0.1.0-macos-arm64.zip` |
| `windows-2025` | `x86_64-pc-windows-gnu` | `Toneply-0.1.0-windows-x64.zip`、`Toneply-0.1.0-windows-x64-setup.exe` |
| `ubuntu-24.04` | `x86_64-unknown-linux-gnu` | `Toneply-0.1.0-linux-x64.tar.gz` |

[工具校验脚本](../scripts/verify-release-tools.py)先将发布方的摘要清单与仓库固定的 [NSH SDK 摘要](https://github.com/longbridge/nsh/releases/expanded_assets/v0.12.0)及 [Windows 安装编译器摘要](https://github.com/huacnlee/nsh-setup/releases/expanded_assets/v0.1.2)比对。工作流禁用跨运行缓存并拒绝已有的本地工具缓存。setup-nsh 负责下载、核对压缩包、解压和设置 PATH。接着校验 Action 输出的版本、标签、缓存状态和实际 CLI 路径，运行 `nsh --version`，并在 Windows 核对 Action 报告的 NSH Setup 版本及 ISCC 的实际路径。

各平台先用 `python -B scripts/desktop/lock.py` 为 NSH 生成的两个工作区补齐缺失的 Cargo.lock。若已有文件与[随源码提供的快照](../scripts/desktop/Cargo.lock)不同，请在新检出的源码中构建。打包后用 `python -B scripts/desktop/lock.py --check` 复查。这个快照覆盖桌面宿主，原生扩展独立测试使用[扩展自己的锁文件](../ext/toneply-native/Cargo.lock)。

手动构建和标签发版都运行 `nsh check`，然后直接编译和验证交付物。正式打包使用独立的 Cargo 输出目录，避免复用开发或测试二进制。

- **macOS** 用 `make archive` 生成 ZIP，核对 arm64 可执行文件、资源与 ad hoc 签名，再解压复核。发行声明放在 `Toneply.app` 外。
- **Windows** 核对 GNU x64 和 MinGW，设置 `NSH_FAST_LINKER=0`，构建便携包和安装程序，并检查安装程序内的文件与便携包是否一致。
- **Linux** 运行 `bash scripts/linux/package-linux.sh`、`bash scripts/linux/smoke-linux.sh`。在隔离环境解压启动，检查窗口、内置试听的实际输出和暂停恢复。依赖和可选的文件选择器检查见 [Linux 指南](LINUX.md)。

业务回归、性能测试和打包工具的模拟测试留在本机。需要时可在项目根目录执行以下命令。

```sh
nsh test --release
cargo test --locked --manifest-path ext/toneply-native/Cargo.toml
python3 -B tests/ReleaseTools.py
python3 -B tests/ReleaseAssets.py
```

平台专项测试按需运行。Mac 用 `python3 -B tests/ArchiveMac.py`、`make test-bench` 和 `xcrun swiftc -warnings-as-errors -typecheck tests/LaunchMac.swift`。Windows 用 PowerShell 运行 `tests/WindowsPackage.ps1` 和 `tests/WindowsArchive.ps1`。Linux 归档和短测逻辑的离线回归使用 `python3 -B tests/ArchiveLinux.py`。

当前[组件索引](THIRD_PARTY_NOTICES.txt)合并后共 376 项，Mac、Windows、Linux 分别涉及 310、318、342 项。安装器的独立许可文件另附。三个应用均不内置外部音源和签名密钥。独立音源仓库使用 `sources/` 渠道，主题仓库仍使用 `v1/`。归档检查会核对两类路径、权限、扩展信任根与构建号。窗口焦点、真实输出设备、系统缩放和媒体键仍需[实机验证](PLATFORMS.md)。

## Windows 安装版与便携版

Windows 矩阵为 setup-nsh 显式指定 `nsh-setup: '0.1.2'`，用 [NSH Setup](https://github.com/huacnlee/nsh-setup/releases/tag/v0.1.2) 提供的 `ISCC.exe`。其他运行器禁用该组件。显式指定版本能让编译器安装失败直接中止任务。

[NSH 0.12.0 的 Windows 打包实现](https://github.com/longbridge/nsh/blob/v0.12.0/crates/nsh-cli/src/windows.rs#L357-L465)会写出 `Toneply/`、`Toneply.zip` 和 `Toneply.iss`。发现 ISCC 时还会生成初始的 `Toneply-setup.exe`，缺少时只发出警告。以上均为 NSH 原始输出。**只分发通过校验且带版本号的文件。**

本机按 [Windows 构建说明](../README.md#windows-x64)准备环境。要生成安装版，将 NSH Setup 0.1.2 的 Windows x64 压缩包按官方 `SHA256SUMS` 核验，完整解压，保留编译器旁的许可和运行时文件，将其目录放在当前 PowerShell 会话 PATH 的最前面。随后运行以下命令。

```powershell
.\scripts\windows\package-win.ps1
.\scripts\windows\archive-win.ps1 -RequireInstaller
```

本机可省略 `-RequireInstaller`。缺少 NSH Setup 时仍可生成便携 ZIP 和校验文件。CI 强制要求安装包，缺少编译器、脚本或有效的输出都会失败。

[归档脚本](../scripts/windows/archive-win.ps1)先验证 x64 PE、权限与资源，再压缩、解压并逐文件复核。随后[发布工具](../scripts/release-assets.py)在临时目录里从已验过的便携 ZIP 恢复应用，加入三份发行声明和 `NSH-Setup/` 下的编译器许可文件。它校验 NSH 生成的 `Toneply.iss`，用 ISCC 重新编译，静态检查 EXE 的加载表、安装程序和脚本数据校验码、应用标识与版本，再解压安装数据，核对应用文件的名称、摘要和内容。归档时不运行安装程序或播放器。

安装脚本请求最低权限，按当前用户安装到 `%LOCALAPPDATA%\Programs\Toneply`，创建开始菜单快捷方式，可从 Windows「已安装的应用」卸载。便携版需完整解压，保留 `Toneply.exe` 旁的 `nsh` 文件夹。

## 本地汇总

从同一提交生成各平台带版本号的四个包及各自的 `.sha256`，只把这八个文件放进新建的 `intermediate/`。目标 `release/` 必须尚不存在。本地默认采用版本标签链接。**复现分支预览时，在 Windows 归档以及汇总、复验之前都要设置同一份 40 位提交号**。在对应提交的干净检出目录中可用以下命令。

```powershell
$env:TONEPLY_SOURCE_COMMIT = git rev-parse HEAD
```

```sh
export TONEPLY_SOURCE_COMMIT="$(git rev-parse HEAD)"
```

打正式标签包时清除该变量。GitHub 分支验证自动读取 `GITHUB_SHA`，提交号缺失、格式错误或与本地覆盖值不一致时会中止。标签工作流拒绝覆盖源码引用。

```sh
python3 -B tests/ReleaseTools.py
python3 -B tests/ReleaseAssets.py
version=$(python3 -B scripts/release-assets.py version)
python3 -B scripts/release-assets.py package intermediate release --tag "v$version" --complete
python3 -B scripts/release-assets.py collect release --tag "v$version" --complete
(cd release && shasum -a 256 -c SHA256SUMS)
```

`--complete` 要求四个分发包和对应摘要全部存在。省略时可沿用本地双 ZIP 的校验流程。汇总会核对压缩包成员、校验和、应用标识、版本及安装包中的声明和文件摘要，保留可执行位与签名，在三份压缩包中加入 `LICENSE`、`THIRD_PARTY_NOTICES.txt` 和 `SOURCE.txt`。安装版已经包含相同声明，汇总直接保留其字节。发布时只使用 `release/` 的九件附件，即四个包、四份同名 `.sha256` 和一份 `SHA256SUMS`。

## 下载后检查

把本平台的包和同名 `.sha256` 放在同一目录，保留原文件名。以下命令以 0.1.0 为例。

**macOS**

```sh
shasum -a 256 -c Toneply-0.1.0-macos-arm64.zip.sha256
```

**Windows** 将 `$file` 设为安装版或便携版的文件名。

```powershell
$file = 'Toneply-0.1.0-windows-x64-setup.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw) -split '\s+')[0]
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) {
    throw 'SHA-256 mismatch'
}
```

**Linux**

```sh
sha256sum --check --strict Toneply-0.1.0-linux-x64.tar.gz.sha256
```

校验和用于对照下载文件与发行页记录。Mac 包使用本机 ad hoc 签名，尚未做 Apple 公证。Windows 便携版和安装版均未做 Authenticode 签名。
