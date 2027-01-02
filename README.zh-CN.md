<p align="center">
  <img src="./assets/toneply.svg" width="112" alt="Toneply 叠音" />
</p>

<h1 align="center">Toneply 叠音</h1>

<p align="center">一款支持双语同步歌词的原生桌面音乐播放器。</p>

<p align="center">
  <a href="./README.md">English</a> | 简体中文
</p>

<p align="center">
  <a href="https://github.com/KiritoXDone/toneply/releases/tag/v0.1.2"><img alt="正式版 v0.1.2" src="https://img.shields.io/badge/release-v0.1.2-23665e" /></a>
  <a href="./LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/license-GPL--3.0--only-34659c" /></a>
  <a href="https://github.com/longbridge/nsh"><img alt="使用 NSH 构建" src="https://img.shields.io/badge/built%20with-NSH-594a93" /></a>
</p>

<p align="center">
  <a href="#下载">下载</a> · <a href="./docs/USAGE.md">使用指南</a> · <a href="#本机构建">从源码构建</a> · <a href="https://github.com/KiritoXDone/toneply/issues">反馈问题</a>
</p>

[![Windows 11 沉浸播放页，左侧是《潮汐来信》的封面与播控，右侧是同步中英配文](docs/screenshots/windows/awake.png)](docs/screenshots/windows/awake.png)

<p align="center"><sub>Windows 11 · 沉浸播放与双语歌词</sub></p>

## 概述

把音乐、封面、歌词和译文一起拖进叠音。想从哪句听起，点一下歌词就能跳过去，按 `R` 可以单句循环。切到迷你播放器时，音乐继续播放，歌词也可以留在桌面上。

本机播放无需联网或登录。叠音不会修改原文件。**导入的本机曲目只在本次运行期间保留**，下次打开应用时需要重新选择。

| macOS · 暖白首页 | macOS · 水线播放页与余晖歌词 |
| :---: | :---: |
| [![macOS 暖白首页，右侧可拖入本机音乐](docs/screenshots/home.png)](docs/screenshots/home.png) | [![水线的进度条搭配余晖歌词，当前句下方显示译文](docs/screenshots/desktop/macos-mixed.png)](docs/screenshots/desktop/macos-mixed.png) |

[Windows 11 窄窗首页](docs/screenshots/desktop/windows-home.png) · [Windows 11 播放队列](docs/screenshots/windows/queue.png) · [macOS 迷你播放器](docs/screenshots/mini.png)

## 下载

### 正式版 v0.1.2

本版移除宿主硬编码音源域名白名单，开放公开 HTTPS 443 网络能力以支持自研独立音源（`.toneplysource` 按来源逐条授权，封面与音频经宿主防重定向代理加载）及新版签名插件，并修复插件切换账号时旧资料回写问题。

| 平台 | 下载 | 首次运行 |
| --- | --- | --- |
| macOS 14+ · Apple Silicon | [Mac 版 ZIP](https://github.com/KiritoXDone/toneply/releases/download/v0.1.2/Toneply-0.1.2-macos-arm64.zip) | 解压后打开 `Toneply.app` |
| Windows · x64 | [安装版](https://github.com/KiritoXDone/toneply/releases/download/v0.1.2/Toneply-0.1.2-windows-x64-setup.exe) | 运行安装程序，安装到当前用户 |
| Windows · x64 | [便携版 ZIP](https://github.com/KiritoXDone/toneply/releases/download/v0.1.2/Toneply-0.1.2-windows-x64.zip) | 完整解压后运行 `Toneply\Toneply.exe` |
| Linux · x64 | [Linux 版 tar.gz](https://github.com/KiritoXDone/toneply/releases/download/v0.1.2/Toneply-0.1.2-linux-x64.tar.gz) | 解压后运行 `./Toneply/Toneply`。[GTK 与 GStreamer 依赖](docs/LINUX.md#解压运行) |

Mac 版仅使用本机 ad hoc 签名，未经 Apple 公证。Windows 安装版和便携版均未签名，系统可能提示无法验证发布者。Windows 和 Linux 版请保留可执行文件旁的 `nsh` 目录。

[发行说明](https://github.com/KiritoXDone/toneply/releases/tag/v0.1.2) · [SHA256SUMS](https://github.com/KiritoXDone/toneply/releases/download/v0.1.2/SHA256SUMS) · [校验方法](docs/RELEASING.md#下载后检查) · [对应源码 ZIP](https://github.com/KiritoXDone/toneply/archive/refs/tags/v0.1.2.zip) · [历史版本](https://github.com/KiritoXDone/toneply/releases)

## 开始听歌

在首页点「立即播放」，就能听到随附的器乐曲[《潮汐来信》](assets/FirstPlay/README.md)，同时看到中英配文。听自己的歌时，按 `⌘O` 或 `Ctrl+O`，一起选入 `海风.flac`、`海风.lrc`、`海风.zh.lrc` 和 `海风.jpg`。可播放的音频格式取决于系统解码能力。

| 功能 | 用法 |
| --- | --- |
| 双语歌词 | 点底栏封面展开播放页，按 `T` 切换译文，按 `L` 重听当前句。支持 LRC、增强 LRC 和 YRC。有逐字时间标记时，还可以直接点字定位。 |
| 播放队列 | 按歌名、歌手或专辑筛选本机音乐。按 `⌘J` 或 `Ctrl+J` 打开队列，拖动曲目调整顺序。 |
| 播放控制 | 拖动进度条时向上移动即可精调。按住空格暂时降低音量，松开恢复。 |
| 桌面模式 | 按 `D` 单独显示桌面歌词，用迷你播放器切歌、暂停或继续播放。 |

[文件配对](docs/USAGE.md#导入本机音乐) · [快捷键](docs/USAGE.md#快捷键) · [平台差异](docs/PLATFORMS.md) · [性能实测](docs/RESULTS.md#多音源预览版)

## 主题与插件

**主题**　按 `⌘⇧T` 或 `Ctrl+Shift+T` 更换界面。可以保留喜欢的播控栏，单独更换歌词、播放页或迷你播放器。按 `⌘⇧0` 或 `Ctrl+Shift+0` 恢复默认界面。[主题仓库](https://github.com/Kindness-Net/toneply-themes) · [TSX 开发指南](docs/THEMES.md) · [主题模板](https://github.com/Kindness-Net/toneply-theme-template)

**音乐来源**　主程序不预装在线音源。可以从设置里打开[插件仓库](plugin-registry/README.md)，也可以导入本机插件。启用多个来源后可以一起搜索，队列中的歌曲仍由各自的来源处理。

网易云音乐插件可搜索公开曲库，登录、在叠音内播放和获取歌词需要服务方授权及相应配置。酷狗音乐和 QQ 音乐插件可搜索公开曲库，支持的曲目可跳转到官方页面播放。

叠音使用 `sources/` 目录中构建号为 2 或更高的音源插件，与旧版 `v1/` 插件不兼容。签名扩展 `.nshpkg` 与应用共享权限，独立音源 `.toneplysource` 在隔离环境中运行，按来源分别授权。[音源接口](docs/SOURCES.md) · [离线示例](templates/source/README.md) · [签名扩展模板](templates/music-source/README.md)

## 本机构建

叠音用 TypeScript 和 TSX 编写界面与播放逻辑，由 [NSH](https://github.com/longbridge/nsh/releases/tag/v0.12.0) 提供原生窗口和音频播放。[Rust 扩展](ext/toneply-native/)负责读取本机音频标签、分析音频，以及隔离主题和独立音源。播放时无需浏览器或 Node.js 服务。

安装 NSH 0.12.0、Rust、Cargo 和 Python 3，在仓库根目录按平台执行以下命令。[构建工作流](.github/workflows/release.yml)使用 [setup-nsh](https://github.com/native-shell/setup-nsh)、Rust 1.101.0 和 Python 3.12。部分测试和示例插件构建还需要 Node.js。

### Apple Silicon Mac

先安装 Xcode 命令行工具。

```sh
python3 -B scripts/desktop/lock.py
make check archive
open dist/Toneply.app
```

### Windows x64

准备 PowerShell 7.2+、Windows SDK、MinGW 和 `x86_64-pc-windows-gnu` Rust 工具链。要生成[安装版](docs/RELEASING.md#windows-安装版与便携版)，将 NSH Setup 0.1.2 的 `ISCC.exe` 所在目录加入 `PATH`，并给归档脚本加上 `-RequireInstaller`。

```powershell
python -B scripts/desktop/lock.py
nsh check
.\scripts\windows\package-win.ps1
.\scripts\windows\archive-win.ps1
```

### Linux x64

使用 `x86_64-unknown-linux-gnu` 工具链，先安装 [Ubuntu 构建依赖](docs/LINUX.md#原生构建)。

```sh
python3 -B scripts/desktop/lock.py
nsh check
bash scripts/linux/package-linux.sh
```

## 参与项目

在本机运行 `nsh test` 和 `cargo test --locked --manifest-path ext/toneply-native/Cargo.toml`。[反馈问题](https://github.com/KiritoXDone/toneply/issues/new)时请写明系统、应用版本、构建号和复现步骤。遇到播放问题，请附上音频格式并隐去私人路径和账号信息。

[文档索引](docs/README.md) · [架构](docs/ARCHITECTURE.md) · [测试方法](docs/BENCHMARKS.md) · [发布流程](docs/RELEASING.md)

## 许可证

叠音采用 [GPL-3.0-only](LICENSE) 许可。另见[第三方声明](docs/THIRD_PARTY_NOTICES.txt)、[试听曲与配文](assets/FirstPlay/README.md)和[封面制作说明](docs/artwork/PROMPTS.md)。单独分发的插件遵循各自仓库的许可。
