<img src="assets/toneply.svg" width="64" height="64" alt="Toneply 落针图标">

# Toneply 叠音

一款用 NSH 构建的 macOS 与 Windows 原生音乐播放器。把音频、封面和双语歌词一起拖进来，点一句就能从那里听起。

**[下载最新版](https://github.com/KiritoXDone/toneply/releases/latest)**　[使用指南](docs/USAGE.md) · [快捷键](docs/PLATFORMS.md) · [性能实测](docs/RESULTS.md) · [反馈问题](https://github.com/KiritoXDone/toneply/issues) · [GPLv3](LICENSE)

**主题预览版** · 本分支已支持 [TSX 主题和区域搭配](#tsx-主题预览版)。下方 v0.1.0 正式包不含此功能。

![《潮汐来信》的封面和随播放同步的中英配文](docs/screenshots/stage.png)

## 下载与运行

| 平台 | 0.1.0 发行包 | 解压后 |
| --- | --- | --- |
| macOS 14+ · Apple Silicon | [下载 Mac 版](https://github.com/KiritoXDone/toneply/releases/download/v0.1.0/Toneply-0.1.0-macos-arm64.zip) | 打开 `Toneply.app`。关窗后可以继续听，按 `⌘Q` 退出 |
| Windows · x64 | [下载 Windows 便携版](https://github.com/KiritoXDone/toneply/releases/download/v0.1.0/Toneply-0.1.0-windows-x64.zip) | 打开 `Toneply\Toneply.exe`，保留旁边的 `nsh` 文件夹。后台播放请最小化或切换到迷你播放器 |

> [!NOTE]
> 请先完整解压。Mac 版使用本机 ad hoc 签名，尚无 Developer ID 签名和 Apple 公证。Windows 版未做 Authenticode 签名。系统可能提示无法验证发布者。
>
> [发行说明](https://github.com/KiritoXDone/toneply/releases/tag/v0.1.0) · [SHA256SUMS](https://github.com/KiritoXDone/toneply/releases/download/v0.1.0/SHA256SUMS) · [如何校验](docs/RELEASING.md#下载后检查) · [对应源码 ZIP](https://github.com/KiritoXDone/toneply/archive/refs/tags/v0.1.0.zip)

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
- **整理队列**　按 `⌘K` 或 `Ctrl+K` 按歌名、歌手或专辑筛选本机曲目。用 `⌘J` 或 `Ctrl+J` 打开队列，拖动手柄调整顺序。
- **精调进度**　拖动进度条时向上移动，进入精调后再左右拖动。按住空格可暂时降低音量，松开恢复。
- **留出桌面**　锁定桌面歌词后，鼠标可以穿透浮窗。Windows 窄窗自动收起侧栏文字，沉浸播放时窗口按钮可随控制栏淡出。

两端使用 NSH 原生窗口与 `AudioPlayer`，运行时无需浏览器或 Node 服务。[性能记录](docs/RESULTS.md)列出了启动、播放、暂停和恢复的实测数据、测量条件与尚未达到的目标。

## TSX 主题预览版

按 `⌘⇧T` 或 `Ctrl+Shift+T`，在「落针」和「磁带机」间切换，也可以从「在线主题」安装「水线」和「余晖」。可保留喜欢的播控栏，单独换掉歌词、播放页或迷你播放器。预览和切换期间沿用当前播放器与队列。

| 磁带机 · A 面 | 磁带机搭配落针播控栏 |
| --- | --- |
| [![磁带机](docs/screenshots/themes/deck.png)](docs/screenshots/themes/deck.png) | [![混搭播控栏](docs/screenshots/themes/blend.png)](docs/screenshots/themes/blend.png) |
| **水线 · 声场** | **水线搭配余晖歌词** |
| [![播放随附试听曲时的频谱](docs/screenshots/themes/spectrum.png)](docs/screenshots/themes/spectrum.png) | [![余晖歌词](docs/screenshots/themes/afterglow.png)](docs/screenshots/themes/afterglow.png) |

从 [`feat/tsx-themes`](https://github.com/KiritoXDone/toneply/tree/feat/tsx-themes) 按[本机构建](#本机构建)运行。按 `⌘⇧0` 或 `Ctrl+Shift+0` 可恢复默认界面。主题通过公开 SDK 返回 TSX 视图，宿主以 NSH 原生组件绘制。外部主题使用独立的 QuickJS 运行时，不能直接调用文件、网络或原生模块。

[使用与分享](docs/USAGE.md#主题与搭配) · [开发指南](docs/THEMES.md) · [从 GitHub 模板开始](https://github.com/Kindness-Net/toneply-theme-template) · [主题源码和签名目录](https://github.com/Kindness-Net/toneply-themes)

## 可选音乐来源

本机播放无需账号或联网。主程序不预装音乐来源。在设置中可以按需[安装、切换或移除扩展](plugin-registry/README.md)。各来源能够提供的目录、账号和播放功能取决于对应服务及授权。

开发新来源可以从[示例项目](templates/music-source/README.md)开始，参阅[宿主接口和权限说明](docs/SOURCES.md)。

## 本机构建

准备 [NSH 0.12.0](https://github.com/longbridge/nsh/releases/tag/v0.12.0)、Rust、Cargo 和 Python 3。首次构建需要联网获取依赖。界面与播放状态使用 TypeScript 和 TSX，[Rust 扩展](ext/toneply-native/)负责文件读取、标签和内嵌封面、缓存预算、主题运行时、本机音频分析及 Mac 程序坞图标。内置主题已随源码生成，只有重新构建主题或运行主题安装测试时才需要 Node.js。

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

使用 PowerShell 7.2 或更高版本、Windows SDK 和 MinGW。0.1.0 使用 `x86_64-pc-windows-gnu` Rust 工具链打包。

```powershell
python -B scripts/desktop/lock.py
nsh check
nsh test
cargo test --locked --manifest-path ext/toneply-native/Cargo.toml
pwsh -NoProfile -File tests/WindowsPackage.ps1
pwsh -NoProfile -File tests/WindowsArchive.ps1
.\scripts\windows\package-win.ps1
.\scripts\windows\archive-win.ps1
python -B scripts/desktop/lock.py --check
```

<details>
<summary>本机验证与构建排错</summary>

- 两端的构建产物都在 `dist/`。可用 `NSH` 和 `NSH_TSC` 为构建脚本指定工具路径。部分实机测试还需 Node.js 和 ffmpeg。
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
