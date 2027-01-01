# 在 Apple Silicon Mac 上复测

常规采样只启动专用应用 ToneplyBench。它有独立的应用标识、数据目录和测试入口。每轮使用一个新进程，保留原始事件与采样。原生 AudioPlayer 以零增益解码本机合成素材，测试不更改系统音量。本机文件和回环测试分开计量。

## 检查发行包启动

这项短测直接运行解压出的 Toneply。先退出正在使用的播放器，保持桌面解锁。用 Apple 命令行工具在仓库根目录执行以下命令，将末尾路径换成待测应用的路径。

~~~sh
xcrun swift tests/LaunchMac.swift dist/Toneply.app
~~~

[脚本](../tests/LaunchMac.swift)会打开和关闭三次主窗。每轮使用新的临时主目录，核对应用标识、隔离的数据目录和退出状态。脚本只观察自己启动的进程，不播放音频。两列数值分别是启动到主窗可见的毫秒数，以及约 800 毫秒后单次采样的物理内存占用（MiB）。[查看 0.1.0 数据](RESULTS.md#mac-发行包启动)

## 准备

先在仓库根目录完成一次正常构建。另需 Apple 命令行工具、Python 3.9 或以上版本和带有 FLAC、AAC 编码器的 ffmpeg。构建基准包会用到本地 Cargo 缓存。切换基准包与最小宿主时，NSH 可能重新链接原生模块。

~~~sh
make check test build mac
make test-bench
make bench-build
make bench SCENARIO=foreground
make bench SCENARIO=lyrics
make bench SCENARIO=background
make bench SCENARIO=paused
~~~

首轮以 FLAC 为主。重复运行各场景三次，不拼接样本。用以下命令交叉检查 AAC 与最小宿主。

~~~sh
make bench-build FORMAT=m4a
make bench SCENARIO=background FORMAT=m4a
make bench-build ENTRY=Baseline
make bench SCENARIO=host
make bench SCENARIO=host-window
make bench SCENARIO=audio
make bench SCENARIO=session
make bench SCENARIO=tray
make bench SCENARIO=tray-window
make bench SCENARIO=tray-window-paused
~~~

### 同机进程能量对照

用 720 秒校准音频确保稳态窗口内不换曲。两种入口都用相同的音频文件和输出环境。按下面的顺序，先做两轮最小播放基线看波动，再将基线与应用交替跑三对。各轮舍弃前 67 秒，保留 600 秒。对照前先核对 `assets.sha256` 中的音频哈希。测试期间如硬件输出、电源或负载改变，请单列该轮。没有可用能量计数时，专门的能量测试会报错，普通性能测试仍可运行。

~~~sh
make bench-build ENTRY=EnergyBaseline
make bench-build ENTRY=EnergyBenchmark
for scenario in audio-energy audio-energy audio-energy background-energy background-energy audio-energy audio-energy background-energy; do
  make bench SCENARIO="$scenario" || break
done
~~~

### 关窗后的播放与恢复

```sh
make bench-build ENTRY=LatencyBenchmark
make bench SCENARIO=start-latency
make bench SCENARIO=resume-latency
```

前一组在后台发出 30 次重新播放指令。后一组先在有窗口时播放一次，关窗后每轮暂停至少 64 秒，检查旧音频引擎已释放、暂停位置保留，再发出恢复指令。预先播放这次单列，不计入 30 次恢复。

记录从发出指令到 NSH 首次回报媒体时间确实前进的间隔，排除定位回显，并继续观察至少 1 秒验证播放连续性。两组分别列出 P50、P95 和最大值，应用内首进度的目标是 P95 ≤ 500 毫秒。这里没有采集声卡或麦克风信号，无法推断扬声器、蓝牙耳机的实际出声时间。

### 定位与歌词回追

~~~sh
make bench-build ENTRY=InteractionBenchmark
make bench SCENARIO=interaction
~~~

独立入口记录 12 次自然换句和 12 次从进度预览回到当前句的帧回调。每段至少 700 毫秒，以开头连续 60 个间隔的中位数校准。超过校准间隔 1.5 倍的回调单列。这里测到的是应用收到帧回调的节奏，包含调度和显示器可变刷新率的影响。它不能证明每个画面都实际出现在显示器上。为了避免采样器本身改变稳态 CPU 和内存，此轮数据独立报告。

随后执行 40 组跨句定位，包含句首、逐字、边界附近和两次连续定位。测试直接调用播放页使用的定位方法，连续定位时先核对第一次的目标和选中行，等待 80 毫秒后再发出下一次定位。复算时要求两次间隔在 75 到 150 毫秒之间，仅统计最后一条命令的延迟。NSH 在发出 seek 时会立即回写目标时间。因此校验器排除这次回显，等待目标附近开始前进的媒体时间，记录确认后的下一次帧回调以及原文、译文和当前字。按校准文件已知的每句起点与逐字区间独立计算偏差，每次确认后继续观察至少 900 毫秒以检测回跳。此处不测扬声器或蓝牙端的声学时间。

### 验证原生流播放

~~~sh
make smoke-stream
make bench-build ENTRY=StreamBenchmark
for s in stream-background stream-paused stream-foreground stream-lyrics
do
  make bench SCENARIO="$s"
done
~~~

先用静音素材检查起播、切歌、断网、404 和恢复。性能场景则在 [本机 HTTP 服务](../tools/stream_server.py) 上提供同一段 270 秒的 FLAC。测试应用只能读取 `127.0.0.1:51872`，包中不放这段音频。临时服务只提供当轮的校验文件，支持 HEAD、GET 和单段 Range。结束时关闭监听。

测试来源通过播放器正常的在线路径交付流地址、封面和双语时间轴。校验器核对一次地址解析、一次播放记录写入、可解码的封面和 60 组歌词。传输量和服务端开销单列。预热期间可能已经传完整个文件，因此稳态不保证仍在下载。结果不包含外网往返、服务商鉴权、真实 CDN 缓冲或外部播放器的开销。

#### 分开测量网络音频和应用界面

~~~sh
make bench-build ENTRY=StreamBaseline
make bench SCENARIO=stream-audio
make bench SCENARIO=stream-tray-window
make bench SCENARIO=stream-tray-window-paused
~~~

[对照入口](../tests/Baseline.tsx)只加载 NSH 音频和各场景列出的系统功能。与完整应用分开构建，不包含播放页、插件、封面或歌词。对照本地文件与回环流时，先核对素材 SHA-256 一致。每组单独运行三轮，差异可以帮助定位开销，不能直接归因给某个系统组件。对照组不计入产品目标。

有音频的对照组在首次确认进度后继续播放一秒，再关闭简窗或暂停。暂停满 60 秒后释放原生播放器。每轮验证单次启动、进度连续性、窗口状态和采样区间。暂停场景还需验证播放器已销毁，稳态期间请求数和发送字节增量均为零。

`lastRequestMs` 和 `lastByteMs` 以本机服务器开始记录为零点，后者指最后一次写出数据的时刻。应用计时稍后开始。若文件已在预热期传完，稳态 CPU 只反映客户端播放已缓冲数据的成本，不能据此判断持续下载时的开销。服务端计数单独列出，不计入客户端进程。

### 本机导入和筛选

~~~sh
mkdir -p .nsh/work
sh scripts/measure-library.sh > .nsh/work/library.json
sh scripts/measure-library.sh --verify .nsh/work/library.json
~~~

[压测入口](../tests/LibraryBenchmark.tsx)分别在独立的 macOS Release 进程中构造 1 万和 5 万首合成记录。每首对应音频、原词和译文三个选中路径，使用内存中的文件接口，调用应用的导入和筛选代码。检查多目录的同名配对，并记录导入过程中 16 毫秒定时器的派发间隔。两组均区分首次索引和后续 50 次查询。

同步查询用于对照，`sliced` 用与曲库列表相同的分片和定时器。总耗时含调度，`slices_ms` 只记每片实际执行时间。每组用相同的 50 次查询核对命中数，还验证查询被新输入取消后不会再发布结果。

另在同一个虚拟列表中先执行六次初始化和诊断，再执行 50 个非空查询。依次交错搜索歌手、曲目、组合条件和专辑。结果既有仅两首或十首的短列表，也有超过一屏的大列表。每次按首行曲目标识调整文本区域宽度，以该区域的布局回调确认内容已切换，再等下一次应用帧回调。56 个宽度各不相同。`frame_ms` 从提交结果算起，`query_frame_ms` 还包含查询和调度。`list.queries` 只统计后 50 个非空查询的这段时间。回调不完整会保留诊断并让脚本失败。这里没有真实磁盘等待、完整窗口绘制、键盘输入和屏幕呈现，不能据此推算播放键响应时间。

第三个独立进程只测 5 万首歌的检索缓存。导入后保留所有曲目，在创建索引前等 6 秒，记录 1.5 秒基线。完成分片索引后再记录 1.5 秒，调用 `reset()`、等待 6 秒后记录最后 1.5 秒。父进程每隔约 25 毫秒读取这一个进程的 physical footprint。三个稳定区间取中位数，建索引和持有索引期间另记采样峰值。物理内存回落会受分配器和系统回收时机影响。

### 扫描期间的播放键

~~~sh
python3 -I -B scripts/measure-import-controls.py > .nsh/work/inputs.json
python3 -I -B scripts/measure-import-controls.py --verify .nsh/work/inputs.json
~~~

[独立测试入口](../tests/ImportControls.tsx)使用静音的首播音频、应用主窗和实际播放键。测试驱动在 NSH 的 macOS Release 无界面模式下执行。扫描与播放共用同一 JS 事件循环，独立的本机导入会话连续处理每批 5 万首音频和 10 万条伴随歌词路径，文件元数据留在内存中。扫描结果不写入用户曲库。

在同一进程先测空格键，再测播放按钮。每种输入各预热一次播放和暂停，随后做五组空闲与扫描对照，逐组交换顺序。每种负载每组各播放、暂停五次，八种条件各 25 个样本。逐次核对实际进入了对应的播放或暂停处理函数、按钮状态发生变化且没有双重触发。负载组还要求按下时导入正在执行，之后文件检查计数继续增长。切到空闲前要等最后一批导入结束。

- `ms` 从驱动发出按键量到读回按钮名称，包含通信、调度和等界面静止的时间。NSH 0.12 的 `nsh-testing/src/agent.rs` 在选取控件前视需要等待，执行按键后还会等待至少 100 毫秒的安静期。空格键通过 `PressKey` 先派发后等待。两种输入的驱动耗时单列，不扣除固定时长。
- `dispatch_ms` 用本机两端的 `Date.now()` 记录指令发出到应用收到操作的时间差，精度为毫秒。仅保留差值，拒绝负值，并用两边各自的计时器检查时钟跳变。
- `handler_ms` 是应用内同步切换的执行时间。`frame_ms` 从进入切换函数量到下一次应用帧回调，包括同步执行。`command_frame_ms` 是派发时间加该帧间隔，包含驱动在按下前的等待。空格键用它复核 100 毫秒响应目标。按钮保留同一指标，但无法从中单独还原鼠标事件派发时刻。两者都不测显示器实际刷新。
- `state_ms` 从进入切换函数量到观察到目标播放状态，最早在上述帧回调检查，不满足时每隔 10 毫秒重查。播放还要求媒体位置向前推进超过 15 毫秒，`advance_ms` 记录当时媒体位置的增量。暂停则检查状态并把该字段置零。该计时包含原生进度回调的等待。
- `confirmed_ms` 另等到有后续文件检查。扫描过程中会先按文件名分组，此时还没开始读取文件属性。额外等待只用来验证导入仍在进行。

这里没有测真实文件系统延迟、扬声器首音或完整曲库落盘。这些计时有重叠，不能直接相加。

### 本机大队列

~~~sh
python3 -I -B scripts/measure-import-controls.py --queue > .nsh/work/queue.json
python3 -I -B scripts/measure-import-controls.py --verify .nsh/work/queue.json
~~~

[队列测试](../tests/QueueBenchmark.tsx)以 5 万个虚拟 WAV 路径进入本机导入流程，保留真实应用状态、文件会话与队列，跳过自动播放。先预热两次，再在靠近队尾的不同位置连续选曲 50 次。每次只切到暂停状态，核对当前条目。另将同一队列设成随机播放，预热一次后连续编码 20 次存档，检查解码后保留播放模式、丢弃本次会话的曲目和进度。

`handler_ms` 记录按队列键查找并提交状态的耗时，`settled_ms` 还包含下一次零延迟定时器的调度。文件保留检查的调用计数包括两次预热。存档计时只涵盖编码，不写磁盘。未挂载队列界面、未解码和输出音频。

### 独立测量插件

[测量脚本](../scripts/measure-plugins.py)仅用于 Apple Silicon Mac 上的签名扩展。先审核三个独立的扩展源码目录，要求支持 `sources` 运行时、API 1.0、build 2 或更高。脚本使用本地工具与已缓存依赖，阻止测试期间的网络请求。首个来源在启动时启用，也用于回滚。选择后续来源会保留已启用的来源。

只检查构建和验签时先运行以下命令。`--build-only` 会离线构建 arm64 发行测试宿主、三个插件和回滚测试包，校验后退出，不启动播放器或采集性能数据。

~~~sh
python3 -B scripts/measure-plugins.py --package ../source-a --package ../source-b --package ../source-c \
  --build-only
~~~

要采样时改用 `--output`，指定 `.nsh/work/` 下尚不存在的 JSON 文件。复核报告只需 `--verify`。

~~~sh
python3 -B scripts/measure-plugins.py --package ../source-a --package ../source-b --package ../source-c \
  --runs 9 --cycles 10 --output .nsh/work/plugin-bench.json
python3 -B scripts/measure-plugins.py --verify .nsh/work/plugin-bench.json
~~~

测试宿主 `ToneplyPluginBench` 沿用播放器 ID `io.github.kiritoxdone.toneply`，以便 NSH 按包声明核对宿主并验签。它使用临时信任根，每组场景都有隔离的 `HOME`、`CFFIXED_USER_HOME` 和应用数据目录。启动计时含进程创建和首次布局，热操作另计包读取与校验。结果只反映插件生命周期，未覆盖完整主窗、真实目录访问和播放。

## 各场景做了什么

| 场景 | 使用的界面与引擎 | 一轮时长 |
|---|---|---|
| host | 只启动 NSH，不展示窗口，不播放 | 247 秒 |
| host-window | 只创建、显示并关闭一个简单窗口，不创建播放器 | 247 秒 |
| audio | 只加载音频，监听进度和错误 | 247 秒 |
| audio-energy / background-energy | 只加载音频和完整播放器关窗播放的十分钟进程能量对照 | 各 667 秒 |
| session | 在 audio 上添加系统媒体信息与控制 | 247 秒 |
| tray | 在 session 上添加菜单栏入口 | 247 秒 |
| tray-window | 再创建并关闭一个简单窗口，持续播放 | 247 秒 |
| tray-window-paused | 同一简单窗口关闭时暂停，保留菜单栏和媒体会话，60 秒后销毁播放器，另等至少 60 秒再采样 | 309 秒 |
| foreground | 封面、双语逐字歌词，等待控制栏收起 | 247 秒 |
| lyrics | 关闭主窗，只保留锁定穿透的双语浮窗 | 247 秒 |
| mini | 关闭主窗，只保留迷你窗 | 247 秒 |
| minimized / hidden | 分别执行系统最小化和隐藏，保留还原语义 | 各 247 秒 |
| background | 完整界面开始播放，关闭所有业务窗口 | 247 秒 |
| paused | 关窗后暂停，等引擎释放，再单独预热 | 309 秒 |
| long-pause | 暂停回收后额外观察 30 分钟 | 1,929 秒 |
| reopen | 调用主窗恢复操作 30 次，逐次核对可见帧、歌词、播放代次与尺寸。每次关窗停留 7.5 秒，比较首次及末次关闭后 4.25–7.35 秒内各至少 3 个内存采样点的中位数 | 255 秒 |
| switch | 500 次重开同一份音频，固定素材并检查代次，比较第 100、500 次 | 360 秒 |
| interaction | 自然换句、歌词回追、定位确认和回跳 | 160 秒 |
| start-latency / resume-latency | 30 次重新播放或长暂停恢复到媒体时间前进 | 100 / 2070 秒 |
| soak | 循环播放，每 5 分钟交替打开主窗或歌词窗 15 秒，合计 24 轮 | 7,250 秒 |
| stream-foreground | 本机 HTTP 流，主窗展示封面及双语逐字歌词 | 247 秒 |
| stream-background | 本机 HTTP 流，关闭所有窗口并持续播放 | 247 秒 |
| stream-lyrics | 本机 HTTP 流，仅桌面双语歌词可见 | 247 秒 |
| stream-paused | 本机 HTTP 流，关窗并暂停，确认播放器释放后再采样 | 309 秒 |
| stream-audio | 仅播放回环流，无窗口、托盘或媒体会话 | 247 秒 |
| stream-tray-window | 播放回环流，打开并关闭简窗，保留托盘和媒体会话 | 247 秒 |
| stream-tray-window-paused | 同上，关窗时暂停，确认释放引擎后再采样 | 309 秒 |

`paused`、`stream-paused`、`long-pause` 均在暂停约 64 秒后确认引擎和附件引用已经释放。内置素材和回环流没有本机文件租约，外部文件授权与暂存清理另用 `make smoke-local smoke-stage` 验证。`long-pause` 以稳定段前后各 180 个样本的中位数计算增长。`switch` 每轮至少 200 毫秒，确认进入播放后还会留出至少 110 毫秒，在第 100、500 次各停留 13 秒。耗时统计只包含发起切换到引擎报告播放的时间。

`soak` 按固定时刻打开窗口，不主动请求键盘焦点。每轮记录目标窗口、原生可见状态、歌词行和帧回调，再验证所有窗口确实关闭。24 轮中被遮挡或未取得帧回调的次数单独计入 `occluded_intervals`，不算作已呈现。脚本只在测试期间请求系统不要自动熄屏和空闲睡眠，用户仍可主动锁定设备。

长测会记录每次换轨前后的实际进度和时间，检查 26 次自然交接、累计播放至少 7,200 秒、同一曲目中没有进度跳变。相邻有效进度间隔同曲最多 2 秒，跨曲最多 5 秒。此处验证的是引擎时钟和窗口生命周期，不能据此推断采样级无缝播放或扬声器实际输出。

主窗场景记录内容区宽高、屏幕缩放和刷新率。重复开窗时还要核对窗口大小及缩放比例，不能用缩小测试窗口降低渲染开销。

连续播放时锁屏仍能验证播放器生命周期。亮屏场景需保持窗口可见，完全遮挡、锁屏、睡眠、意外中止都可能令记录无效。脚本通过 caffeinate 在测量期间阻止闲置睡眠。仅测窗口时同时阻止屏幕闲置休眠。不会解锁电脑、模拟用户键鼠输入或永久更改系统设置。恢复测试会反复打开窗口，请在不用电脑时运行。

### 核对起播和自然换曲

[原生播放测试](../tests/Benchmark.tsx)把前 8 次状态记录放进 `phaseTrace`。同一首曲目再次进入播放态时还会保留前后记录，总数最多 24 条。每条含应用前后状态、原生播放器状态、播放意图、毫秒时刻、媒体进度、曲目代次和引擎代次。记录只说明观测到了什么，不能据此断定某个底层回调是原因。

`starts` 单独计数，覆盖全程。正常单曲必须正好起播一次。连续播放两小时要有 26 次自然交接和 27 次起播。只有切到下一代曲目、进度为零、还处在上一首末次有效采样和下一首首次有效采样之间时，窗口可见性快照才能处于加载或等待状态。稳定播放中的重启会使该轮无效。主动切歌 500 次的测试要求 501 次起播。老版本记录缺少诊断字段时，仍会复核完整起播数和进度。

## 复核证据

每次运行会输出一个新的子目录，位于仓库的 .nsh/bench/results 下。每个目录均可单独检查。

| 文件 | 用途 |
|---|---|
| environment.txt | UTC 开始时间、系统、处理器、逻辑核数、内存和采样参数 |
| build.sha256、assets.sha256 | 核对宿主、应用字节码、音频、封面与双语时间轴 |
| processes.csv | 每秒各进程的物理占用、RSS、累计 CPU 计数、唤醒、时间基和可用的能量计数 |
| events.json | 播放器起停、进度连续性、窗口可见性、失败数、代次与完成标记 |
| result.json | 通过完整性检查的单次统计。是否达标由其中的布尔字段逐项表示 |

~~~sh
python3 -B tools/trial.py "$RUN" --warmup 67 --samples 180
python3 -B tools/summarize.py --warmup 67 --samples 180 "$RUN/processes.csv"
python3 -B tools/report.py .nsh/bench/results/reopen-flac-*
python3 -B tools/report.py --json .nsh/bench/results/stream-*
~~~

分享原始记录时，先选定完整轮次，在仓库根目录用以下命令打包。这里的 `RUN1`、`RUN2` 分别指向两个完整的轮次目录，输出路径必须尚未使用。

~~~sh
python3 -B tools/evidence.py -o measurements.zip "$RUN1" "$RUN2"
unzip -q measurements.zip -d measurements
python3 -B tools/report.py --root measurements/results measurements/results/*
~~~

工具复核每份原始记录，只打包上表中用于复算的文件，省略 `result.json` 和日志。根目录的 `MANIFEST.json` 列出场景、构建和素材指纹、每个文件的 SHA-256 及复算命令。采样中断、重复轮次、未知事件字段、测试词表外的文本或链接文件都会使打包失败。内存或 CPU 超出目标的有效轮次仍会保留。分享前请留意，记录中含有采样时间、硬件型号、系统版本、进程号和进程计数。

复核归档数据时，可用 `--root` 指向解压后各轮共用的父目录。比如 `python3 -B tools/report.py --root ./results ./results/*`。无需将归档拷入工作区现有的测试目录。每轮必须是该目录的直接子目录。

将 RUN 设成要复核的目录。暂停用 129 秒预热。长测与恢复、切歌场景采用 [运行脚本](../scripts/run-bench.sh) 中对应的时长。`trial.py` 检查应用状态和计数的对应关系。`summarize.py` 只重算资源数据，不能独立证明应用正在播放。

汇总多轮时，用 [report.py](../tools/report.py) 指向同一台 Mac 的实测目录。它从原始事件和逐秒计数重新计算，按场景、格式、程序与素材的完整散列分组。每组保留逐轮结果和最差值，达到三轮才增加中位数。有一轮超标，该组对应指标就会标为未通过。JSON 的 `all_trials_pass` 仅描述已有有效样本。`target_three_runs_pass` 在不足三轮或未设门槛时留空。报告同时展示物理内存、RSS 的 P50、P95 与峰值，以及 CPU 平均值和一秒峰值。资源预算只使用物理内存 P95 和平均 CPU。

命令成功表示记录完整。查看输出里的达标列或 JSON 的 `all_pass` 才能判断性能。缺少必需文件、测量时长不符、重复数据或中途改变窗口状态等问题会列在无效记录中，并令命令返回非零退出码。

- **素材**　[构建脚本](../scripts/build-bench.sh) 在本地合成 270 秒 44.1 kHz 双声道定频信号，FLAC 使用 16 bit。时间轴共 60 组双语句，每 4.5 秒一组，原文每 500 ms 标记一个字。本机测试从包内加载音频。进程能量对照另用 720 秒素材，流播放通过回环服务供给。
- **进程归属**　[采样器](../tools/measure.m) 只接受新启动的专用进程和同一用户的子进程，退出前重新核对启动时间、路径和标识。系统音频服务和 WindowServer 未纳入。RSS 包含共享页。
- **计时**　以 Mach 时间基校准 CPU 计数，并以采样器自身的 getrusage 结果交叉核对。单个逻辑核满载记作 100%。平均值取 CPU 时间增量除以实际经过的时间，峰值是一秒区间值。首个应用进度事件包含回调粒度，不能代替实际首音回环测量。
- **进程能量估计**　[Apple 的进程计数结构](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/resource.h)提供 `ri_energy_nj`。先确认采样器自身在忙等时该计数前进。只对没有额外进程、没有回收子进程计数的本机测量，按稳定窗口内纳焦增量除以实际秒数，再除以一百万得到毫瓦估计。缺少支持、计数不前进或回退时不报该项。此数只用于同机进程对照，无法覆盖音频服务、显示合成与硬件输出等能耗，不能据此推断整机续航。
- **分位数**　预热末尾的样本只作为计数基线，之后逐秒合计物理占用，按最近秩取 p50、p95 和最大值。中途缺样、进程标识不一致、累计值回退和睡眠会被拒绝。
- **恢复与稳定性**　恢复计时从应用内打开主窗开始，到正确的当前句可见并经过帧回调结束。未包含点击 Dock 前后的系统事件派送。每次关窗后取相同时间段比较中位数。切歌只用同一段合成素材，以便区分切换成本与文件差异。长暂停对比回收后首尾各三分钟。
- **听感**　测试能发现进度中断、意外重启和窗口生命周期错误。没有录制扬声器输出，无法据此判断爆音、无缝衔接或蓝牙延迟。

产品目标见[性能验收](PERFORMANCE.md)。使用相同的电源模式、显示缩放、输出设备和其他工作负载做对照，并保留失败记录。
