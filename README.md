<p align="center">
  <img src="./assets/toneply.svg" width="112" alt="Toneply" />
</p>

<h1 align="center">Toneply</h1>

<p align="center">A native desktop music player with synchronized bilingual lyrics.</p>

<p align="center">
  English | <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/KiritoXDone/toneply/releases/tag/v0.1.4"><img alt="Release v0.1.4" src="https://img.shields.io/badge/release-v0.1.4-23665e" /></a>
  <a href="./LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/license-GPL--3.0--only-34659c" /></a>
  <a href="https://github.com/longbridge/nsh"><img alt="Built with NSH" src="https://img.shields.io/badge/built%20with-NSH-594a93" /></a>
</p>

<p align="center">
  <a href="#downloads">Downloads</a> · <a href="./docs/USAGE.md">User guide</a> · <a href="#building-from-source">Build from source</a> · <a href="https://github.com/KiritoXDone/toneply/issues">Issues</a>
</p>

[![Toneply on Windows 11 with cover art, playback controls and synchronized Chinese and English captions](docs/screenshots/windows/awake.png)](docs/screenshots/windows/awake.png)

<p align="center"><sub>Windows 11 · Now Playing with bilingual lyrics</sub></p>

## Overview

Drag a song, its cover art, lyrics and translation into Toneply. Click a line to jump to it, press `R` to loop it, or pin the lyrics to your desktop and switch to the mini player. The song keeps playing as you move between windows.

Local playback works offline without an account. Toneply leaves your original files untouched. **Local imports last until you quit.** Reopen the files to listen again.

| macOS · Home in light mode | macOS · Waterline with Afterglow lyrics |
| :---: | :---: |
| [![Toneply on macOS with a light sidebar and a drop area for local music](docs/screenshots/home.png)](docs/screenshots/home.png) | [![Waterline playback controls with an Afterglow lyric panel and a highlighted translation](docs/screenshots/desktop/macos-mixed.png)](docs/screenshots/desktop/macos-mixed.png) |

[Compact home on Windows 11](docs/screenshots/desktop/windows-home.png) · [Queue on Windows 11](docs/screenshots/windows/queue.png) · [Mini player on macOS](docs/screenshots/mini.png)

## Downloads

<a name="正式版-v012"></a>

### Toneply v0.1.4

This release opens host HTTPS network access for user-developed plugins (`.toneplysource` enforced per source with redirect-safe media loading, plus compatibility with signed `.nshpkg` sources including build 3) and fixes stale account profile handling on switch.

| Platform | Download | Getting started |
| --- | --- | --- |
| macOS 14+ · Apple Silicon | [Mac ZIP](https://github.com/KiritoXDone/toneply/releases/download/v0.1.4/Toneply-0.1.4-macos-arm64.zip) | Extract the ZIP and open `Toneply.app`. |
| Windows · x64 | [Installer](https://github.com/KiritoXDone/toneply/releases/download/v0.1.4/Toneply-0.1.4-windows-x64-setup.exe) | Run the installer for your user account. |
| Windows · x64 | [Portable ZIP](https://github.com/KiritoXDone/toneply/releases/download/v0.1.4/Toneply-0.1.4-windows-x64.zip) | Extract the folder and run `Toneply\Toneply.exe`. |
| Linux · x64 | [Linux tar.gz](https://github.com/KiritoXDone/toneply/releases/download/v0.1.4/Toneply-0.1.4-linux-x64.tar.gz) | Extract the archive and run `./Toneply/Toneply`. [GTK and GStreamer requirements](docs/LINUX.md#解压运行) |

The Mac app is ad hoc signed and has not been notarized. The Windows packages are unsigned. Your system may ask you to verify the publisher. Keep the `nsh` directory beside the executable on Windows and Linux.

[Release notes](https://github.com/KiritoXDone/toneply/releases/tag/v0.1.4) · [SHA256SUMS](https://github.com/KiritoXDone/toneply/releases/download/v0.1.4/SHA256SUMS) · [Verification guide](docs/RELEASING.md#下载后检查) · [Source ZIP](https://github.com/KiritoXDone/toneply/archive/refs/tags/v0.1.4.zip) · [Previous releases](https://github.com/KiritoXDone/toneply/releases)

## Listening

To try Toneply, play [《潮汐来信》](assets/FirstPlay/README.md) on the home screen. This instrumental includes timed Chinese and English captions. For your own music, select `Sea.flac`, `Sea.lrc`, `Sea.zh.lrc` and `Sea.jpg` together with `⌘O` or `Ctrl+O`. Supported audio formats depend on the system codecs.

| Feature | How to use it |
| --- | --- |
| Lyrics | Open Now Playing from the cover. Press `T` to toggle the translation or `L` to replay a line. LRC, enhanced LRC and YRC are supported. Click a word when word timing is available. |
| Queue | Search local tracks by title, artist or album. Open the queue with `⌘J` or `Ctrl+J` and drag tracks to reorder them. |
| Playback | Drag upward from the seek bar for finer control. Hold Space to lower the volume temporarily. Release to restore it. |
| Desktop | Press `D` to show lyrics in a separate window. Use the mini player to control playback without reopening the full window. |

[File matching](docs/USAGE.md#导入本机音乐) · [Keyboard shortcuts](docs/USAGE.md#快捷键) · [Platform notes](docs/PLATFORMS.md) · [Performance measurements](docs/RESULTS.md#多音源预览版)

## Themes and plugins

**Themes.** Press `⌘⇧T` or `Ctrl+Shift+T` to try a different layout. Keep a favorite set of controls while changing the lyrics, Now Playing or mini player. Press `⌘⇧0` or `Ctrl+Shift+0` to restore the default. [Theme gallery](https://github.com/Kindness-Net/toneply-themes) · [TSX guide](docs/THEMES.md) · [Starter template](https://github.com/Kindness-Net/toneply-theme-template)

**Music sources.** Toneply ships without online providers. Open the [plugin catalog](plugin-registry/README.md) from Settings or import a local package. Search several sources at once. Each queued track keeps its original source.

The NetEase Cloud Music plugin can search the public catalog. Signing in, playing tracks in Toneply and fetching lyrics require an approved provider integration. KuGou and QQ Music offer catalog search and links to supported tracks on their official sites.

Use plugins from the `sources/` catalog with build number 2 or later. Older `v1/` packages are incompatible. Signed `.nshpkg` extensions share the app's permissions. Independent `.toneplysource` plugins run in isolated runtimes with separate permissions. [Source API](docs/SOURCES.md) · [Offline examples](templates/source/README.md) · [Signed extension template](templates/music-source/README.md)

<a name="本机构建"></a>

## Building from source

The interface and playback logic use TypeScript and TSX. [NSH](https://github.com/longbridge/nsh/releases/tag/v0.12.0) provides native windows and audio. The [Rust extension](ext/toneply-native/) handles local metadata, audio analysis and isolation for themes and independent sources. Playback needs no browser or Node.js service.

Install NSH 0.12.0, Rust with Cargo and Python 3. Run the commands for your platform from the repository root. The [build workflow](.github/workflows/release.yml) uses [setup-nsh](https://github.com/native-shell/setup-nsh), Rust 1.101.0 and Python 3.12. Node.js is needed for some tests and for building the example plugins.

### Apple Silicon Mac

Install the Xcode Command Line Tools.

```sh
python3 -B scripts/desktop/lock.py
make check archive
open dist/Toneply.app
```

### Windows x64

Use PowerShell 7.2+, the Windows SDK, MinGW and Rust's `x86_64-pc-windows-gnu` toolchain. To build the [installer](docs/RELEASING.md#windows-安装版与便携版), add the folder containing `ISCC.exe` from NSH Setup 0.1.2 to `PATH` and pass `-RequireInstaller` to the archive script.

```powershell
python -B scripts/desktop/lock.py
nsh check
.\scripts\windows\package-win.ps1
.\scripts\windows\archive-win.ps1
```

### Linux x64

Use `x86_64-unknown-linux-gnu` and install the [Ubuntu build dependencies](docs/LINUX.md#原生构建).

```sh
python3 -B scripts/desktop/lock.py
nsh check
bash scripts/linux/package-linux.sh
```

## Contributing

Run `nsh test` and `cargo test --locked --manifest-path ext/toneply-native/Cargo.toml` locally. When [reporting an issue](https://github.com/KiritoXDone/toneply/issues/new), include the OS, app version, build and steps to reproduce. For playback issues, include the audio format and remove personal paths and account details.

[Documentation in Chinese](docs/README.md) · [Architecture](docs/ARCHITECTURE.md) · [Benchmarks](docs/BENCHMARKS.md) · [Release process](docs/RELEASING.md)

## License

Toneply is licensed under [GPL-3.0-only](LICENSE). See the [third-party notices](docs/THIRD_PARTY_NOTICES.txt), [demo track credits](assets/FirstPlay/README.md) and [artwork notes](docs/artwork/PROMPTS.md). Separately distributed plugins have their own licenses.
