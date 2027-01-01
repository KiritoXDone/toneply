<img src="assets/toneply.svg" width="64" height="64" alt="Toneply 落针图标">

# Toneply 叠音

一款用 NSH 构建的原生音乐播放器，面向 macOS、Windows 和 Linux。把音频、封面和双语歌词一起拖进来，点一句就能从那里听起。

**[下载正式版](https://github.com/KiritoXDone/toneply/releases/latest)**　[分支预览](#分支预览)　[使用指南](docs/USAGE.md) · [快捷键](docs/PLATFORMS.md) · [性能实测](docs/RESULTS.md) · [反馈问题](https://github.com/KiritoXDone/toneply/issues) · [GPLv3](LICENSE)

**当前分支 `feat/source-capabilities`** 新增 Linux、Windows 安装版、[多音源](#可选音乐来源)和 [TSX 主题](#tsx-主题预览版)。预览沿用 0.1.0 版本号，构建号为 2。下方正式版链接仍指向原来的两个发行包。

![《潮汐来信》的封面和随播放同步的中英配文](docs/screenshots/stage.png)

## 下载与运行

### 正式版 v0.1.0

| 平台 | 0.1.0 发行包 | 解压后 |
| --- | --- | --- |
| macOS 14+ · Apple Silicon | [下载 Mac 版](https://github.com/KiritoXDone/toneply/releases/download/v0.1.0/Toneply-0.1.0-macos-arm64.zip) | 打开 `Toneply.app`。关窗后可以继续听，按 `⌘Q` 退出 |
| Windows · x64 | [下载 Windows 便携版](https://github.com/KiritoXDone/toneply/releases/download/v0.1.0/Toneply-0.1.0-windows-x64.zip) | 打开 `Toneply\Toneply.exe`，保留旁边的 `nsh` 文件夹。后台播放请最小化或切换到迷你播放器 |

> [!NOTE]
> 请先完整解压。Mac 版使用本机 ad hoc 签名，尚无 Developer ID 签名和 Apple 公证。Windows 版未做 Authenticode 签名。系统可能提示无法验证发布者。
>
> [发行说明](https://github.com/KiritoXDone/toneply/releases/tag/v0.1.0) · [SHA256SUMS](https://github.com/KiritoXDone/toneply/releases/download/v0.1.0/SHA256SUMS) · [如何校验](docs/RELEASING.md#下载后检查) · [对应源码 ZIP](https://github.com/KiritoXDone/toneply/archive/refs/tags/v0.1.0.zip)

### 分支预览

打开 [GitHub Actions 的 Desktop release](https://github.com/KiritoXDone/toneply/actions/workflows/release.yml)，选取 `feat/source-capabilities` 分支上成功完成的运行，核对提交号。三端构建的汇总产物为 `Toneply-0.1.0`，[仅验证 Linux](docs/LINUX.md#单独构建-linux-预览) 时为 `Toneply-0.1.0-linux-x64`。先解压 Actions 的外层 ZIP，按其中的 `SHA256SUMS` 核对所需文件。分支验证只生成限时产物，不改动已有标签或正式附件。

| 预览文件 | 运行方式 |
| --- | --- |
| `Toneply-0.1.0-macos-arm64.zip` | Apple Silicon Mac，解压打开 `Toneply.app` |
| `Toneply-0.1.0-windows-x64-setup.exe` | Windows x64，运行安装程序，安装到当前用户 |
| `Toneply-0.1.0-windows-x64.zip` | Windows x64，完整解压，运行 `Toneply\Toneply.exe` |
| `Toneply-0.1.0-linux-x64.tar.gz` | GNU/Linux x64，解压后运行 `./Toneply/Toneply`，保留同目录的 `nsh/` |

Linux 需要 GTK 4.14+ 和可用的 GStreamer 解码插件。预览包的 Mac 版只做本机签名，Windows 版未做 Authenticode 签名。详见[各平台运行条件和窗口差异](docs/PLATFORMS.md)。

## 第一次听

1. 首页点「立即播放」，试听随应用提供的器乐[《潮汐来信》](assets/FirstPlay/README.md)。点任意一句配文即可跳转。
2. 想听自己的歌，可以按 `⌘O` 或 `Ctrl+O`，也可以把 `海风.flac`、`海风.lrc`、`海风.zh.lrc` 和 `海风.jpg` 一起拖进窗口。可播放的格式取决于系统解码能力。
3. 点底栏封面展开播放页，按 `T` 开关译文，按 `R` 循环当前句。要把窗口让给其他工作，按 `D` 将歌词留在桌面。

**本机文件只保留到本次退出。** 它们暂时不能加入永久歌单或喜欢列表。叠音不会修改原文件。了解[文件配对、临时副本与清理](docs/USAGE.md#导入本机音乐)。

## 界面

| macOS | Windows 11 |
| --- | --- |
| [![Mac 首页](docs/screenshots/home.png)](docs/screenshots/home.png) | [![Windows 首页](docs/screenshots/windows/home.png)](docs/screenshots/windows/home.png) |
| [播放队列](docs/screenshots/queue.png) · [迷你播放器](docs/screenshots/mini.png) · [桌面歌词](docs/screenshots/lyrics.png) | [深色](docs/screenshots/windows/night.png) · [沉浸](docs/screenshots/windows/stage.png) · [唤醒](docs/screenshots/windows/awake.png) · [队列](docs/screenshots/windows/queue.png) · [窄窗](docs/screenshots/windows/narrow.png) |

- **跟着歌词听**　支持 LRC、增强 LRC 和 YRC。有逐字时间标记时可以点字定位，也可以按 `L` 重听一句。手动翻词时音乐照常播放。
- **整理队列**　在「本机音乐」按 `⌘K` 或 `Ctrl+K`，用歌名、歌手或专辑筛选本机曲目。用 `⌘J` 或 `Ctrl+J` 打开队列，拖动手柄调整顺序。
- **精调进度**　拖动进度条时向上移动，进入精调后再左右拖动。按住空格可暂时降低音量，松开恢复。
- **留出桌面**　桌面歌词可以单独锁定，Linux 上可从播放栏解锁。Windows 窄窗自动收起侧栏文字，沉浸播放时窗口按钮可随控制栏淡出。

三个平台使用 NSH 原生窗口与 `AudioPlayer`，运行时无需浏览器或 Node 服务。[性能记录](docs/RESULTS.md)按实际测量的系统和版本列出结果。

## TSX 主题预览版

按 `⌘⇧T` 或 `Ctrl+Shift+T`，在「落针」和「磁带机」间切换，也可以从「在线主题」安装「水线」和「余晖」。可保留喜欢的播控栏，单独换掉歌词、播放页或迷你播放器。预览和切换期间沿用当前播放器与队列。

| 磁带机 · A 面 | 磁带机搭配落针播控栏 |
| --- | --- |
| [![磁带机](docs/screenshots/themes/deck.png)](docs/screenshots/themes/deck.png) | [![混搭播控栏](docs/screenshots/themes/blend.png)](docs/screenshots/themes/blend.png) |
| **水线 · 声场** | **水线搭配余晖歌词** |
| [![播放随附试听曲时的频谱](docs/screenshots/themes/spectrum.png)](docs/screenshots/themes/spectrum.png) | [![余晖歌词](docs/screenshots/themes/afterglow.png)](docs/screenshots/themes/afterglow.png) |

使用[分支预览](#分支预览)或按[本机构建](#本机构建)运行。按 `⌘⇧0` 或 `Ctrl+Shift+0` 可恢复默认界面。主题通过公开 SDK 返回 TSX 视图，宿主以 NSH 原生组件绘制。外部主题使用独立的 QuickJS 运行时，不能直接调用文件、网络或原生模块。主题作者可参照[音源按钮示例](templates/theme/app/SourceButtons.tsx)订阅 `sources` 摘要，打开宿主的音质、评论或设备面板。

[使用与分享](docs/USAGE.md#主题与搭配) · [开发指南](docs/THEMES.md) · [从 GitHub 模板开始](https://github.com/Kindness-Net/toneply-theme-template) · [主题源码和签名目录](https://github.com/Kindness-Net/toneply-themes)

## 可选音乐来源

本机播放无需账号或联网，主程序不预装音源。在「设置 → 音乐来源」打开[插件仓库](plugin-registry/README.md)，或选择「安装来源插件…」导入本机文件。预览版使用 `sources` 运行时和 API 1.0，旧 `v1/` 目录的 build 1 包不可用。

- 多个来源可同时启用。切换「浏览」只改变发现页，搜索可汇总或按来源筛选，队列中的歌曲仍由原来源处理。
- 网易云音乐可浏览公开目录，授权播放与歌词需要服务方资质和单独配置。QQ 音乐和酷狗音乐提供公开曲库及官方页面跳转。三个扩展都不附带服务授权。
- 按 `⌘⇧S` 或 `Ctrl+Shift+S` 管理来源。签名插件 `.nshpkg` 与应用共享运行权限。独立包 `.toneplysource` 在隔离环境运行，网络、存储、云端写入、设备控制和按需匹配分别授权。

想先体验云歌单和评论，可用[独立音源模板](templates/source/README.md)构建两个离线示例，全部使用虚构数据和内置试听。详见[安装和使用](docs/USAGE.md#音乐来源)、[音源作者指南](docs/SOURCES.md)和[签名扩展模板](templates/music-source/README.md)。

## 本机构建

[分支工作流](.github/workflows/release.yml)在三个平台分别用 `native-shell/setup-nsh` 安装 NSH 0.12.0，Windows 另启用 NSH Setup 0.1.2。手动运行时选择 `feat/source-capabilities`，保持 `create_release` 关闭。`platform` 默认构建三端，选 `linux` 则只构建 Linux。应用和性能回归留在[本机运行](docs/RELEASING.md)，工作流检查实际交付包。

本机准备 [NSH 0.12.0](https://github.com/longbridge/nsh/releases/tag/v0.12.0)、Rust、Cargo 和 Python 3。工作流使用 Rust 1.101.0 和 Python 3.12。首次构建需要联网获取依赖。界面与播放状态使用 TypeScript 和 TSX，[Rust 扩展](ext/toneply-native/)负责文件与标签读取、缓存预算、主题和音源隔离、本机音频分析及 Mac 程序坞图标。运行应用无需 Node.js，构建独立音源示例、重新打包内置主题和部分测试需要 Node.js。

### Apple Silicon Mac

安装 Xcode 命令行工具，在仓库根目录运行以下命令。

```sh
python3 -B scripts/desktop/lock.py
make check test test-native test-bench
python3 -B tests/ArchiveMac.py
make archive
python3 -B scripts/desktop/lock.py --check
open dist/Toneply.app
```

### Windows x64

使用 PowerShell 7.2 或更高版本、Windows SDK、MinGW 和 `x86_64-pc-windows-gnu` Rust 工具链。生成安装版时，将 NSH Setup 0.1.2 的 `ISCC.exe` 加入 `PATH`。只需便携包时可省略 `-RequireInstaller`。

```powershell
python -B scripts/desktop/lock.py
nsh check
nsh test
cargo test --locked --manifest-path ext/toneply-native/Cargo.toml
pwsh -NoProfile -File tests/WindowsPackage.ps1
pwsh -NoProfile -File tests/WindowsArchive.ps1
.\scripts\windows\package-win.ps1
.\scripts\windows\archive-win.ps1 -RequireInstaller
python -B scripts/desktop/lock.py --check
```

### Linux x64

在原生 GNU/Linux x86_64 上使用 `x86_64-unknown-linux-gnu` 工具链。下面以 Ubuntu 24.04 为例，更多运行与验收依赖见[平台说明](docs/PLATFORMS.md#linux-运行条件)。

```sh
sudo apt-get install build-essential pkg-config clang libclang-dev libgtk-4-dev \
  libgtk-4-media-gstreamer gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-libav
python3 -B scripts/desktop/lock.py
nsh check
nsh test --release
cargo test --locked --manifest-path ext/toneply-native/Cargo.toml
python3 -B tests/ArchiveLinux.py
bash scripts/linux/package-linux.sh
```

<details>
<summary>本机验证与构建排错</summary>

- 三个平台的构建产物都在 `dist/`。可用 `NSH` 和 `NSH_TSC` 为构建脚本指定工具路径。部分实机测试还需 Node.js 和 ffmpeg。
- Mac 的 `make archive` 检查应用标识、权限、签名和资源，并解压 ZIP 核对副本。运行 `make smoke-mac smoke-local smoke-stage` 可复测解码、拖放、双语歌词、队列和窗口切换。
- Windows 的[本机播放测试](scripts/windows/local-smoke.ps1)使用隔离的静音样本。[打包脚本](scripts/windows/package-win.ps1)会映射本机源码路径。依赖已缓存时可加 `-Offline`。
- 如果[归档校验](scripts/windows/archive-win.ps1)提示 `Local build path in Windows executable`，在新的 PowerShell 窗口将 `$env:CARGO_TARGET_DIR` 设为尚未使用的目录，再依次重跑打包与归档脚本。原有缓存可以保留。

</details>

## 参与项目

[报告问题](https://github.com/KiritoXDone/toneply/issues/new)时，请写明系统版本、叠音版本、显示缩放和复现步骤。涉及播放问题时，请附上音频格式并隐去私人路径和账号信息。

[开发文档](docs/README.md) · [架构](docs/ARCHITECTURE.md) · [测试方法](docs/BENCHMARKS.md) · [发版指南](docs/RELEASING.md) · [GitHub Actions](https://github.com/KiritoXDone/toneply/actions/workflows/release.yml)

## 许可证

Toneply 主程序和本仓库的项目代码采用 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）。发行包内的 `SOURCE.txt` 指向对应版本的源码和构建说明。

[第三方组件](docs/THIRD_PARTY_NOTICES.txt)保留各自的版权与许可。随附的[试听曲与配文](assets/FirstPlay/README.md)、[封面原稿](docs/artwork/PROMPTS.md)另有制作说明。独立分发的音乐来源遵循各自仓库的许可。
