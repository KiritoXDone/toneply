# Toneply 桌面平台与快捷键

[桌面交互](DESIGN.md) · [原生桌面架构](ARCHITECTURE.md) · [实现与边界](IMPLEMENTATION.md) · [实测记录](RESULTS.md)

[正式版 v0.1.4](https://github.com/KiritoXDone/toneply/releases/tag/v0.1.4)（构建号 6）提供下表中的四个包。[v0.1.0](https://github.com/KiritoXDone/toneply/releases/tag/v0.1.0) 仅提供 Mac 与 Windows 两个 ZIP。[Desktop release](../.github/workflows/release.yml)用 `native-shell/setup-nsh` 安装 NSH 0.12.0，分平台构建并校验四个文件。Windows 另用 NSH Setup 0.1.2 编译安装程序。

| 平台 | 文件名后缀 | 首次运行 |
| --- | --- | --- |
| Apple Silicon Mac | `macos-arm64.zip` | 完整解压，打开 `Toneply.app` |
| Windows x64 | `windows-x64-setup.exe` 或 `windows-x64.zip` | 安装版按当前用户安装。便携版解压后运行 `Toneply\Toneply.exe`，保留 `nsh` 目录 |
| GNU/Linux x64 | `linux-x64.tar.gz` | 保留解压后的目录结构，运行 `./Toneply/Toneply` |

### Linux 运行条件

Linux 包面向 `x86_64-unknown-linux-gnu`，使用 GTK 4.14 或更新版本，播放由 GTK 的 GStreamer 后端处理。以 Ubuntu 24.04 为例，在压缩包所在目录执行以下命令。已有依赖时跳过安装步骤。

```sh
sudo apt-get install libgtk-4-media-gstreamer gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-libav
tar -xzf Toneply-0.1.4-linux-x64.tar.gz
./Toneply/Toneply
```

如果界面正常但无法播放，先用「立即播放」试播随附 MP3，再检查系统音频输出、GTK 媒体后端和对应格式的解码插件。托盘图标、浮窗位置和跨工作区行为受桌面环境与窗口管理器影响。

## 想继续听，应该怎么关窗

[主窗和迷你播放器](../src/Desktop.tsx)共用一个播放实例。切换窗口保持当前进度，恢复窗口时已暂停的歌曲仍然暂停。

| 操作 | macOS | Windows 和 Linux |
| --- | --- | --- |
| 关闭主窗 | 点红色按钮或按 `⌘W`，应用继续运行，可保留桌面歌词 | 保存并退出。继续听歌请最小化主窗，或切到迷你播放器 |
| 关闭迷你播放器 | 仅关闭迷你窗，仍可通过菜单栏或程序坞操作 | 关闭键会退出应用。点封面、展开按钮或按 `Esc` 可回到主窗 |
| 找回主窗 | 点程序坞图标或从菜单栏选择「显示主窗口」 | 最小化后从任务栏或窗口切换器恢复。托盘可用时也可从托盘打开 |
| 退出 | 按 `⌘Q`，或从应用菜单、菜单栏状态项退出 | 关闭主窗或迷你播放器。Linux 也可按 `Ctrl+Q` |
| 设置 | 独立偏好设置窗。更换图标会更新侧栏与运行中的程序坞图标 | 主窗内打开，底部播放条保留。更换图标只影响侧栏 |

关闭 Mac 偏好设置窗或桌面歌词只影响相应窗口。主窗最小化或应用进入后台约 30 秒后，[应用](../src/store.ts)释放部分界面资源。暂停且主窗、迷你窗和桌面歌词都不可见时，播放器约 60 秒后释放。具体时序见[窗口与缓存](IMPLEMENTATION.md#窗口与缓存)。

## 本机音乐与封面

把音频、同名图片和歌词一起拖入主窗，或通过文件选择器多选。单首音频上限 1 GiB，外置封面可用 PNG、JPEG 或 WebP。三个平台都能从支持的音频标签读取标题、歌手、专辑和内嵌封面。没有可用图片时显示默认唱片封套。

- **macOS** 优先克隆文件，无法克隆时分块复制。播放器加载成功后即可释放临时副本。
- **Windows** 把临时副本的绝对路径交给 Media Foundation，避免中文路径的文件 URL 转义问题。定位时可能需要重新打开文件，副本保留至播放器释放。
- **Linux** 使用本地文件 URL，临时音频副本保留至播放器释放。

本机文件只在本次运行内有效。切换窗口和最小化不会清空导入列表。退出后不会自动重新打开原文件。支持的扩展名和解码限制见[本机文件与副本](IMPLEMENTATION.md#本机文件与副本)。

## 菜单、按键与输入

[菜单和窗口按键](../src/system.ts)通过 NSH 的 `mod` 区分 Command 与 Ctrl，[界面提示](../src/desktopPlatform.ts)同步切换。下表列出主窗命令。窗口按键仅在相应窗口内生效，输入文字时不触发播放器的单键命令。

| 功能 | macOS | Windows 和 Linux |
| --- | --- | --- |
| 打开本机音乐、新建歌单 | `⌘O`、`⌘N` | `Ctrl+O`、`Ctrl+N` |
| 聚焦搜索或本机筛选 | `⌘K` 或 `⌘F` | `Ctrl+K` 或 `Ctrl+F` |
| 浏览后退、前进 | `⌘[`、`⌘]` | `Ctrl+[`、`Ctrl+]` |
| 播放队列、播放页 | `⌘J`、`⌘L` | `Ctrl+J`、`Ctrl+L` |
| 迷你播放器、偏好设置 | `⇧⌘M`、`⌘,` | `Ctrl+Shift+M`、`Ctrl+,` |
| 音乐来源 | `⌘⇧S` | `Ctrl+Shift+S` |
| 主题与搭配、恢复默认外观 | `⌘⇧T`、`⌘⇧0` | `Ctrl+Shift+T`、`Ctrl+Shift+0` |
| 上一首、下一首 | `⌘←`、`⌘→` | `Ctrl+←`、`Ctrl+→` |
| 增大、减小音量 | `⌘↑`、`⌘↓` | `Ctrl+↑`、`Ctrl+↓` |

- 在**主窗或迷你窗**用空格播停，`←` 和 `→` 在可定位时前后移动 5 秒，`M` 静音，`D` 开关桌面歌词。长按空格约 350 毫秒，音量暂时降至当前值的 15%。松开、失去焦点或切歌会取消轻声状态。
- 在**主窗**按 `F` 切换全屏，`T` 切换译文。播放页用 `J`、`K`、`L`、`R` 分别跳到下一句、上一句、重听本句和切换单句循环。
- 在「本机音乐」中搜索只筛选本次导入的歌曲。其它页面可搜索已启用的来源。没有可搜索的来源时，快捷键直接打开本机筛选。详见[音乐来源](USAGE.md#音乐来源)。
- `Esc` 优先取消确认或退出当前音源、主题操作，再逐层返回。迷你窗中按 `Esc` 可回主窗。

## Windows 和 Linux 的导航与键盘

[主窗宽度](../src/ui/frame.ts)决定左栏的默认状态。常规窗口与 Mac 共用带文字的左栏。[图标栏和菜单](../src/ui/windowsNavigation.tsx)在窗口较窄或手动收起时使用。缩放窗口时保留当前页面。

| 主窗宽度（逻辑像素） | 左栏与菜单键 |
| --- | --- |
| 1008 及以上 | 默认展开。点菜单键可收起，侧栏宽度变为 56。 |
| 900–1007 | 默认收起。菜单键仍可展开或收起。手动选择在本次运行中保留。 |
| 760–899 | 固定为图标栏。菜单键直接列出导航项、歌单子菜单和设置。 |

- 用 `Alt+←` 逐层返回，`Alt+→` 在普通浏览页前进。按 `F11` 切换全屏。
- 编辑筛选词时可输入空格，用方向键移动光标。`Ctrl+O` 打开文件，`Ctrl+J` 切换队列，`Ctrl+,` 进入设置。
- 设置在主窗内滚动，底栏仍可切歌和定位。从播放页进入设置后，返回可恢复播放页。从设置打开「插件仓库」再打开队列时，按三次返回会依次收起队列、回到设置、离开设置。
- 确认安装或移除插件时，Mac 使用系统提示框。Windows 和 Linux 在主窗居中显示[确认框](../src/ui/settings.tsx)。按 `Esc` 或点遮罩只取消本次操作，设置页保持打开。

### Windows 11 实机界面

[暖白首页](screenshots/windows/home.png) · [深色首页](screenshots/windows/night.png) · [播放队列](screenshots/windows/queue.png) · [760 × 540 窄窗](screenshots/windows/narrow.png)

| 播放页 · 隐藏控件 | 移动鼠标后 |
| --- | --- |
| [![隐藏窗口按钮和播放控件](screenshots/windows/stage.png)](screenshots/windows/stage.png) | [![播放页顶部和底部的控件重新出现](screenshots/windows/awake.png)](screenshots/windows/awake.png) |

在 Windows 11 的 150% 缩放下拍摄。点图可看原始窗口像素。播放页用透明顶栏，收起或唤醒控件时封面和歌词区域大小不变。首页收窄到 760 × 540 时，侧栏收成图标，仍可用 `Ctrl+K` 筛选本机音乐。

## 桌面歌词与系统媒体控制

[桌面歌词](../src/ui/windows.tsx)使用独立的透明浮窗，配置为不激活、不接收键盘焦点。未锁定时可拖动，悬停可见锁定按钮。锁定后应用请求鼠标穿透。Mac 和 Windows 可通过设置、菜单栏或托盘解锁并重置位置。Linux 不提供位置重置，锁定后点击主窗播放栏的解锁按钮即可解锁。右键该按钮可切换锁定或关闭浮窗。[重置](../src/placement.ts)优先选主窗所在显示器的可见工作区，找不到时回退到主显示器或可用显示器。

[系统集成](../src/system.ts)向 `MediaSession` 提交标题、歌手、专辑与播放状态，注册播放、暂停、停止三个动作。停止会暂停并尝试回到起点。切歌可用应用菜单、菜单栏状态项或托盘菜单，Mac 还提供程序坞菜单。系统把耳机按键交给哪个应用取决于当前媒体会话，硬件上下曲键与系统进度拖动未列为已支持功能。

Linux 的 GTK 原生窗口按钮和应用导航共用 48 高的顶栏。按钮在左时采用 Mac 的侧栏布局，在右时采用 Windows 的导航布局，两端都有按钮时分别留位。拖动空白处可移动窗口，双击和右键操作遵循桌面设置。播放页的应用控件会自动淡出，系统按钮保留至进入全屏。

Mac 为左上角的系统按钮留位。Windows 的[浏览顶栏](../src/ui/navigation.tsx)根据 `titleBar().right` 避开系统按钮。[播放页](../src/ui/stage.tsx)把背景铺到上沿，用 NSH 的 [`windowControl`](../src/ui/stageCaption.tsx) 保留最小化、最大化或还原、关闭三项窗口操作。进入全屏后隐藏这三键，按 `F` 或 `F11` 返回。

## 验证到哪一步

| 复查方式 | 覆盖范围 |
| --- | --- |
| Apple Silicon Mac 原生运行 | 用[桌面检查脚本](../scripts/desktop-smoke.sh)检查主窗、关窗后播放和独立桌面歌词。 |
| Windows 原生运行 | 用[本机播放检查](../scripts/windows/local-smoke.ps1)复查静音 WAV 与歌词，用[归档校验](../scripts/windows/archive-win.ps1)检查便携包和安装程序。 |
| Linux x64 归档与窗口 | [归档校验](../scripts/linux/archive.py)核对 ELF、资源、桌面入口、权限及锁文件。[播放检查](../scripts/linux/smoke.py)在隔离桌面中检查试听、暂停和恢复。本机导入需[单独验证](LINUX.md#按需验证-gtk-文件选择器) |
| NSH 无界面测试 | [入口测试](../App.test.tsx)、[桌面回归](../tests/Desktop.test.tsx)与[Windows 窗口测试](../tests/Windows.test.tsx)覆盖窗口切换、布局、确认框和部分按键。真实输入分派、焦点和窗口管理仍需实机验证。 |

三个平台都需单独复核多屏缩放、拔屏、休眠唤醒、耳机切换、读屏和系统媒体键。Mac 还需检查 Spaces、全屏覆盖和 VoiceOver。Windows 还需检查贴靠、边缘拖动、`Alt+F4`、`Alt+Tab`、托盘溢出区、系统媒体控制面板和讲述人。静音播放测试只确认引擎状态与进度，无法衡量扬声器出声延迟或听感。

### 复查 Linux 包

在 GNU/Linux x64 上按[本机构建](../README.md#linux-x64)生成 `dist/` 下的归档。安装[工作流](../.github/workflows/release.yml)列出的 Xvfb、D-Bus、AT-SPI、PulseAudio 等测试依赖后，使用普通用户运行以下命令。

```sh
bash scripts/linux/smoke-linux.sh
```

脚本将包解压到临时目录，通过独立 X11 显示、会话总线和 PulseAudio 虚拟输出核对播放器状态与音频信号。结果写入 `.nsh/linux-evidence/`，工作流单独保存为 `linux-evidence`。检查右侧按钮布局的首页和播放页，以及左侧按钮布局的窄窗首页。对照 `summary.json` 中的窗口尺寸和 GTK 配置，确认原生按钮与导航、收起和更多操作没有重叠。真实音频设备、Wayland、托盘、中文输入法和浮窗行为需在对应桌面另行复核。

### 复测 Windows 播放与恢复

在已备好 NSH 和构建依赖的 Windows 桌面会话中打开 PowerShell 7。让测试自行切换窗口，约需 10 分钟。输出路径必须是新文件。

~~~powershell
New-Item -ItemType Directory -Force .nsh | Out-Null
.\scripts\windows\measure-native.ps1 -Extended -OutputPath .nsh\windows-run.json
python -B tools/windows_report.py .nsh/windows-run.json
~~~

[采样脚本](../scripts/windows/measure-native.ps1)启动三个各自独立的进程，顺序执行。每次用 180 秒静音 PCM 和合成双语时间轴，经历主窗、迷你窗、暂停、最小化、释放主窗视图、久停释放及重建。父进程每隔约半秒读取专用进程的工作集、私有字节和累计 CPU 时间。每段只取中间的稳定区间，按最近秩计算 P95。单个逻辑核满载算 100%。不计入桌面合成和系统音频服务。

[复算工具](../tools/windows_report.py)可在其他系统上运行。它按原始时间戳重选观测区间，重算并核对每轮摘要，检查播放器代次、进度、窗口和字幕事件，再列出三轮中位数与最大值。久停恢复计时截至播放器首个有效推进事件，后续还要持续推进。报告应标明构建版本、窗口大小与系统缩放比例。
