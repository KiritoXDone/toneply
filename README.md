# Toneply 叠音

在 Mac 和 Windows 上听本机音乐。把音频、封面和两份歌词一起拖进窗口，点一句歌词跳到那一刻。想把屏幕留给别的事时，可以只留下迷你播放器或桌面歌词。

**[下载 0.1.0](https://github.com/KiritoXDone/toneply/releases/tag/v0.1.0)**　[使用指南](docs/USAGE.md) · [快捷键与平台差异](docs/PLATFORMS.md) · [性能实测](docs/RESULTS.md) · [开发文档](docs/README.md)

![播放《潮汐来信》时的封面和双语配文](docs/screenshots/stage.png)

## 开始听歌

| 平台 | 下载 | 使用 |
| --- | --- | --- |
| macOS 14+ · Apple Silicon | [Mac 版 ZIP](https://github.com/KiritoXDone/toneply/releases/download/v0.1.0/Toneply-0.1.0-macos-arm64.zip) | 解压后打开 `Toneply.app`。关闭主窗可继续播放，按 `⌘Q` 退出 |
| Windows · x64 | [Windows 便携版 ZIP](https://github.com/KiritoXDone/toneply/releases/download/v0.1.0/Toneply-0.1.0-windows-x64.zip) | 完整解压后打开目录里的 `Toneply.exe`。要在后台播放，请最小化窗口或切换到迷你播放器 |

发行页同时提供 SHA-256 校验文件。Mac 版采用本机 ad hoc 签名，尚无 Developer ID 签名和 Apple 公证。Windows 版未做 Authenticode 签名。两个系统都可能提示无法验证发布者。

1. **先试听**　首页点「立即播放」，听随应用提供的原创器乐[《潮汐来信》](assets/FirstPlay/README.md)。点配文跳转，滚动查看其他行。
2. **播放自己的文件**　按 `⌘O` 或 `Ctrl+O`，或直接拖入文件。比如一起选中 `海风.flac`、`海风.lrc`、`海风.zh.lrc` 和 `海风.jpg`。可用格式取决于系统解码能力。
3. **调整播放顺序**　点底栏队列按钮，拖动曲目排序。点击进度条定位，拖动时向上移动可精调。按 `D` 开关桌面歌词。

**本版导入只在本次运行中有效。** 退出后需要重新选择本机文件。这些文件不能加入永久歌单或喜欢列表。应用不修改原文件。详见[文件配对、临时副本及清理](docs/USAGE.md#导入本机音乐)。

## 界面

两端共用黑胶封面、双语播放页和底栏。Windows 窄窗会收起侧栏文字。播放页闲置时，窗口按钮可随播放控件一起淡出。Mac 使用独立偏好设置窗。

| macOS | Windows 11 |
| --- | --- |
| [![Mac 首页](docs/screenshots/home.png)](docs/screenshots/home.png) | [![Windows 首页](docs/screenshots/windows/home.png)](docs/screenshots/windows/home.png) |
| [播放队列](docs/screenshots/queue.png) · [迷你播放器](docs/screenshots/mini.png) · [桌面歌词](docs/screenshots/lyrics.png) | [深色](docs/screenshots/windows/night.png) · [沉浸](docs/screenshots/windows/stage.png) · [唤醒](docs/screenshots/windows/awake.png) · [队列](docs/screenshots/windows/queue.png) · [窄窗](docs/screenshots/windows/narrow.png) |

## 本机构建

Toneply 使用 NSH 0.12.0 的原生桌面窗口和 `AudioPlayer`。界面与播放状态使用 TypeScript 和 TSX，运行时无需浏览器或 Node 服务。[Rust 扩展](ext/toneply-native/)处理用户选中的文件、标签与内嵌封面、缓存预算和 Mac 程序坞图标。

准备 NSH 0.12.0、TypeScript 和 Rust/Cargo。命令行可通过 `NSH`、`NSH_TSC` 指定工具路径。首次构建需准备相应平台的 NSH 和 Cargo 依赖。验证脚本另用 Python 3、Node.js 和 ffmpeg。

### Apple Silicon Mac

安装 Xcode 命令行工具，在仓库根目录运行以下命令。

```sh
make check test test-native test-bench
python3 -B tests/ArchiveMac.py
make build archive
open dist/Toneply.app
```

`make archive` 会检查应用标识、权限、签名和资源，再解压 ZIP 核对副本。运行 `make smoke-mac smoke-local smoke-stage` 可复测本机解码、拖放、双语歌词、队列和窗口切换。

### Windows x64

先安装 PowerShell 7.2 或更高版本和 Windows SDK，再按 Rust 目标选择 C/C++ 工具链。0.1.0 使用 `x86_64-pc-windows-gnu` 打包。在仓库根目录运行以下命令。

```powershell
nsh check
nsh test
.\tests\WindowsPackage.ps1
.\tests\WindowsArchive.ps1
.\scripts\windows\package-win.ps1
.\scripts\windows\archive-win.ps1
```

[打包脚本](scripts/windows/package-win.ps1)映射 Rust 源码路径。在 GNU x64 工具链下，它还会映射 QuickJS 的 C 文件路径，避免把构建者的用户名带入程序。依赖已缓存时可加 `-Offline`。接着运行[归档校验](scripts/windows/archive-win.ps1)生成带校验文件的 ZIP。[本机播放测试](scripts/windows/local-smoke.ps1)使用隔离的静音样本。两端的构建产物都在 `dist/`。

如果归档提示 `Local build path in Windows executable`，旧的编译缓存可能保留了本机路径。可在新开的 PowerShell 窗口里先运行 `$env:CARGO_TARGET_DIR = Join-Path $PWD '.nsh\release-clean'`，确认这个目录尚未使用，再依次重跑打包和归档脚本。原有缓存可以保留。

## 扩展

主程序不预装音乐来源。本机播放无需账号或联网。用户可以从设置手动安装或移除[可选扩展](docs/SOURCES.md)。扩展由各自的项目开发和分发，独立于播放器的发行包。

## 许可证

Toneply 主程序和本仓库的项目代码采用 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）。发行包内的 `SOURCE.txt` 指向对应版本的源码和构建说明。

[第三方组件](docs/THIRD_PARTY_NOTICES.txt)保留各自的版权与许可。随附的[试听曲与配文](assets/FirstPlay/README.md)、[封面原稿](docs/artwork/PROMPTS.md)另有制作说明。独立分发的音乐来源遵循各自仓库的许可。
