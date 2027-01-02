# Toneply · Linux x86_64

Linux 版使用 NSH 0.12.0 的 GTK 4 原生窗口和项目的 `toneply-native` 扩展。发布工作流以 **Ubuntu 24.04 x86_64** 为构建和短测环境。其他发行版需要兼容的 glibc、GTK 4.14 及以上版本和 GStreamer 解码器。当前包面向 GNU/Linux，不包含 ARM64 或 musl 版本。

## 解压运行

从[官方发布页](https://github.com/KiritoXDone/toneply/releases/tag/v0.1.3)取得 `Toneply-0.1.3-linux-x64.tar.gz` 和同名的 `.sha256` 文件。在两者所在目录校验，成功后解压到空目录并运行。

```sh
sha256sum --check --strict Toneply-0.1.3-linux-x64.tar.gz.sha256 &&
mkdir toneply-linux &&
tar -xzf Toneply-0.1.3-linux-x64.tar.gz -C toneply-linux &&
./toneply-linux/Toneply/Toneply
```

保留整个 `Toneply/` 目录。可执行文件会在旁边的 `nsh/` 查找字节码、权限、封面和试听资源。包内的 `.desktop`、256 像素 PNG 和 AppStream 元数据供桌面集成使用，解压不会自动注册应用菜单或文件关联。

在 Ubuntu 24.04 上，运行所需的主要软件包为 `libgtk-4-1`、`libgtk-4-media-gstreamer`、`gstreamer1.0-plugins-base`、`gstreamer1.0-plugins-good`、`gstreamer1.0-libav` 和 `fonts-noto-cjk`。使用桌面会话已有的音频输出。若窗口可用但试听无声，请先检查 GTK 的 GStreamer 媒体模块和 MP3 解码器。

首页点「立即播放」可离线试听项目原创的[《潮汐来信》](../assets/FirstPlay/README.md)。短按空格暂停或恢复，按 `Esc` 收起播放页。点「打开本机音乐」可选择自己的音频，也可把音频和同名封面、歌词一起拖入主窗口。

## 窗口布局

GTK 的最小化、最大化和关闭按钮与导航共用一行。按钮靠左时，应用徽标排在按钮下方，收起侧栏后导航依然避开按钮。按钮靠右时，主题和迷你播放器入口排在它们左边。桌面两端都放按钮时，叠音按各自宽度留位。拖动顶栏空白处可移动窗口，双击行为由桌面设置决定。

播放页保留系统按钮，鼠标移入时会显示收起和更多操作。按 `F` 进入或退出全屏。

[右侧按钮与完整侧栏](screenshots/desktop/linux-home.png) · [左侧按钮与紧凑侧栏](screenshots/desktop/linux-home-left.png) · [播放页](screenshots/desktop/linux-stage.png)

## 单独构建 Linux 预览

在 [Desktop release](../.github/workflows/release.yml) 手动选择需要验证的分支与 `platform=linux`，保持 `create_release` 关闭。也可以用下列命令。标签构建仍要求全部平台。

```sh
gh workflow run release.yml --ref main -f platform=linux -f create_release=false
```

下载 `Toneply-0.1.3-linux-x64`，核对其中的 `SHA256SUMS`。窗口截图与音频状态见同次运行的 `linux-evidence`。单端预览不会创建发行草稿。

## 原生构建

[发布工作流](../.github/workflows/release.yml)通过 `native-shell/setup-nsh` 准备 NSH 0.12.0，Rust 使用 `1.101.0-x86_64-unknown-linux-gnu`。本地复现时在仓库根目录运行，使用普通用户和一个干净的检出目录。默认从 `PATH` 查找 `nsh`，打包脚本也接受指向可执行文件的 `NSH`。可设置 `CARGO_TARGET_DIR` 指向独立构建目录。

Ubuntu 24.04 的构建和短测依赖如下。短测使用系统的 `/usr/bin/python3` 加载 GI，另一个 Python 环境里的包不会替代它。

```text
build-essential pkg-config clang libclang-dev libgtk-4-dev libgtk-4-media-gstreamer
gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good
gstreamer1.0-libav gstreamer1.0-pulseaudio pulseaudio pulseaudio-utils
xvfb xauth xdotool dbus-daemon fonts-noto-cjk imagemagick
at-spi2-core python3-gi gir1.2-atspi-2.0
```

```sh
python3 -B scripts/desktop/lock.py
nsh check
bash scripts/linux/package-linux.sh
bash scripts/linux/smoke-linux.sh
python3 -B scripts/desktop/lock.py --check
```

[打包脚本](../scripts/linux/package-linux.sh)调用 `nsh package --target linux`，使用项目的 `nsh.lock` 和[桌面工作区依赖快照](../scripts/desktop/Cargo.lock)。构建限时 60 分钟。脚本检查 ELF 架构、GTK 依赖、原生扩展、应用身份和权限、扩展信任信息、QuickJS 字节码、桌面项、图标及资源。只归档允许的路径，拒绝链接、特殊文件、重复项和目录穿越。重新解包后逐文件比较摘要。

`dist/Toneply-0.1.3-linux-x64.tar.gz` 和 `.tar.gz.sha256` 是工作流中间产物。包中只有 `Toneply/Toneply` 和目录使用 `0755`，其余文件使用 `0644`。[汇总脚本](../scripts/release-assets.py)在 `Toneply/` 补入并核验 `LICENSE`、`SOURCE.txt` 和 `THIRD_PARTY_NOTICES.txt`，再生成最终摘要。分发时使用汇总后的版本，两个阶段的压缩包摘要不同。

## 正式包短测

[短测脚本](../scripts/linux/smoke-linux.sh)默认校验并解开 `dist/` 的压缩包。也可以传入同一源码版本的最终包，例如 `bash scripts/linux/smoke-linux.sh release/Toneply-0.1.3-linux-x64.tar.gz`。两者都需要旁边的校验文件。复验最终包时还会逐字节核对三份声明。只运行自己构建或从可信发布渠道取得的文件，配套摘要只能验证文件一致性。

分支预览包的 `SOURCE.txt` 指向构建时的确切提交。在对应提交的检出目录运行 `TONEPLY_SOURCE_COMMIT="$(git rev-parse HEAD)" bash scripts/linux/smoke-linux.sh release/Toneply-0.1.3-linux-x64.tar.gz`。标签发布包无需设置这个变量。

短测在独立 Xvfb、D-Bus、临时 HOME、XDG 目录和 PulseAudio 空接收器中启动解包后的程序，限时 75 秒。无需传入显示或音频环境变量。它只操作所启动进程的窗口，只采集虚拟输出的监听通道，不使用麦克风，不调整系统音量。

1. 将 GTK 按钮放在右侧，检查主窗口与首页，启动试听并确认进入沉浸播放页。
2. 检查 MPRIS 中的曲名与播放状态，同时验证虚拟音频在播放、暂停和恢复时依次有声、静音、再有声。
3. 使用另一个临时配置将 GTK 按钮放在左侧，重新启动并缩小主窗，截取紧凑侧栏的首页。

默认短测不打开 GTK 文件选择器，不使用剪贴板。成功后，`.nsh/linux-evidence/` 保存 `home.png`、`home-left.png`、`stage.png`、`summary.json` 和限长的 `smoke.log`。`picker` 为 `not_requested`，表示未验证本机文件导入。摘要记录请求的 GTK 布局、窗口实际尺寸、压缩包和可执行文件的 SHA-256、播放状态及采样峰值和均方根。截图只取 Toneply 主窗，音频样本和临时副本不会上传。工作流将证据作为单独的 `linux-evidence` 产物保存。这里的 X11 短测不涵盖 Wayland、物理音频设备或长期稳定性。

### 按需验证 GTK 文件选择器

在本机另外安装 `xclip`，执行 `bash scripts/linux/smoke-linux.sh --picker`。也可在选项后面附上归档路径。脚本在默认检查之后返回首页，在独立 Xvfb 中粘贴一份本地副本的 URI，确认 GTK 允许「加入播放」后再提交。副本去掉了 ID3v2 标签，保留原始 MP3 帧。只有检测到新的曲名、非静音输出和暂停状态后，才将 `picker` 记为 `passed`。这项检查另外保存 `local.png`，出错会使本次命令失败。

工作流仅验证实际产物。需要在本机单独回归时，可运行 `nsh test --release`、`cargo test --locked --manifest-path ext/toneply-native/Cargo.toml`。执行 `python3 -B tests/ArchiveLinux.py` 可在不启动图形和音频服务的环境中进行[离线回归测试](../tests/ArchiveLinux.py)。它用临时应用目录和模拟的 ELF 工具输出验证归档规则，真实窗口与音频结果以 Ubuntu 上的短测为准。
