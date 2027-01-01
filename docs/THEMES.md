# Toneply 主题开发指南

本分支使用 **Theme SDK 1.0**，保留 `feat/tsx-themes` 的主题，并为多来源播放器增加可选订阅。已发布的 v0.1.0 初版不含主题功能，安装和预览请使用本分支的桌面构建。

主题可以只提供一个播控栏，也可以从空白的 `shell` 开始安排整个主窗口。每个区域是一个同步函数，接收只读的 `Screen` 快照，返回一棵 TSX 组件树。Toneply 校验树后用 NSH 原生组件绘制，播放器和队列始终由宿主管理。

[GitHub 作者模板](https://github.com/Kindness-Net/toneply-theme-template) · [四个完整示例](https://github.com/Kindness-Net/toneply-themes) · [SDK 类型与 TSX 工厂](../templates/theme/sdk.ts) · [清单校验](../src/themes/catalog.ts) · [组件和动作校验](../src/themes/validate.ts) · [原生渲染](../src/themes/render.tsx)

## 从模板运行

准备 Node.js 18 或更高版本和 npm。以下命令从主仓根目录开始，首次安装依赖需要能访问 npm 或已有缓存。

```sh
cd templates/theme
npm ci
npm run check
npm run build
```

模板默认生成 `templates/theme/dist/waterline.toneplytheme`。开发自己的主题时，复制整个 `templates/theme` 目录，保留锁文件，修改 `app/theme.json` 和 `app/Shell.tsx`。每次构建会先检查类型，再用 esbuild 将入口、SDK 和本地依赖打成单个包。`@toneply/theme` 是模板中的本地别名。每个写 TSX 的文件都要导入 `h`。

1. 在应用中按 `⌘⇧T`（Windows 和 Linux 用 `Ctrl+Shift+T`），选择「从本机安装…」并核对清单。也可以把一个包拖入主窗口。
2. 在「主题外观」选主主题，或到「区域搭配」只换一个区域。切换主主题会清空手动指定的区域。对局部主题点「加入搭配」只会替换它声明的区域，保留主主题和其他选择。
3. 点「预览」试用。按 `Esc` 放弃，点「应用」保存。预览期间播放、定位等操作会影响真实播放器。
4. 迭代时提高 `theme.json` 中的 `version` 再安装。临时并排比较可用 `npm run build -- --id my-deck` 生成另一份包，原清单保持不变。

## 示例一 · 只换播控栏

把下面两个文件放入模板的 `app/` 目录。这个包只实现 `playerBar`。在「区域搭配」选择它，主界面和歌词继续使用原来的主题。

`app/theme.json`

```json
{
  "id": "quiet-bar",
  "api": "1.0",
  "version": "1.0.0",
  "name": "小夜曲",
  "author": "示例作者",
  "summary": "显示曲名、时间和播放按钮。",
  "slots": ["playerBar"],
  "subscriptions": { "playerBar": ["clock"] }
}
```

`app/Shell.tsx`

```tsx
import { h, time, type Theme } from "@toneply/theme";

const theme: Theme = {
  playerBar: s => (
    <view style={{ height: 72, flexDirection: "row", alignItems: "center",
      gap: 16, paddingHorizontal: 20, backgroundColor: s.colors.surface }}>
      <cover size={44} radius={6} />
      <text style={{ flex: 1, color: s.colors.ink }}>{s.track?.title ?? "尚未选曲"}</text>
      <text style={{ font: "mono", color: s.colors.dim }}>{time(s.position ?? 0)}</text>
      <view key="toggle" label={s.intended ? "暂停" : "播放"} press="toggle"
        disabled={!s.track} style={{ width: 44, height: 44, justifyContent: "center" }}>
        <icon name={s.intended ? "pause" : "play"} color={s.colors.accent} />
      </view>
    </view>
  ),
};
export default theme;
```

## 示例二 · 自己安排主窗口

这个外壳把播控栏移到页面上方，用自己的导航替代侧栏。`s.immersive` 为真时，整个窗口交给当前搭配的播放页。还可以把首页或播放页直接写成自定义 TSX，在布局中仅保留希望用户能替换的 `slot`。

`app/theme.json`

```json
{
  "id": "upper-deck",
  "api": "1.0",
  "version": "1.0.0",
  "name": "上层甲板",
  "author": "示例作者",
  "summary": "把播控放到曲库上面。",
  "slots": ["shell"],
  "mounts": ["home", "library", "player", "playerBar", "lyrics"]
}
```

`app/Shell.tsx`

```tsx
import { h, type Theme, type Press } from "@toneply/theme";

const theme: Theme = {
  shell: s => {
    if (s.immersive) return <slot name="player" />;
    const button = (key: string, label: string, press: Press) => (
      <view key={key} label={label} press={press}
        style={{ paddingHorizontal: 12, paddingVertical: 12 }}>
        <text style={{ color: s.colors.ink }}>{label}</text>
      </view>
    );
    return (
      <view style={{ flex: 1, backgroundColor: s.colors.paper }}>
        <view dragWindow style={{ height: s.safeArea.top }} />
        <view style={{ flexDirection: "row", alignItems: "center" }}>
          {button("home", "首页", { type: "go", page: "home" })}
          {button("local", "本机音乐", { type: "go", page: "local" })}
          {button("stage", "播放页", "stage")}
          {button("queue", "队列", { type: "event", name: "showQueue" })}
          {button("themes", "换主题", "themes")}
        </view>
        <slot name="playerBar" />
        <view style={{ flex: 1, minHeight: 0 }}>
          <slot name={s.page === "home" ? "home" : "library"} />
        </view>
      </view>
    );
  },
  onEvent: (s, e) => {
    if (e.kind === "press" && e.name === "showQueue" && !s.queueOpen) return "queue";
  },
};
export default theme;
```

同时安装两个示例，选「上层甲板」作为主主题，再把播控栏设为「小夜曲」。默认播放页会继续挂载歌词区。想接管播放页时，在 `slots` 中加入 `player`，再给默认导出的对象增加 `player(s)`。

## 清单

`theme.json` 只接受下表中的字段。字符串长度按 JavaScript 的 `length` 计算。显示文字应为非空单行文字，避免控制符和双向排版控制字符。各列表中的名称、键或选项值不能重复。

| 字段 | 要求 |
| --- | --- |
| `id` | 必填。`^[a-z][a-z0-9-]{0,47}$`。保留 `needle`、`tape` 和对象原型上的名称 |
| `api`、`version` | 必填。接口版本固定为字符串 `"1.0"`。包版本为三段十进制整数，如 `1.2.0`，每段 1 到 6 位，除 `0` 外没有前导零。相同 ID 只接受更高版本 |
| `name`、`author`、`summary` | 必填。分别最多 48、64、160 个字符 |
| `slots` | 必填。至少一个 `settings` 以外的区域，名称与导出的渲染函数同名 |
| `mounts` | 仅当 `slots` 包含 `shell` 时可声明。列出外壳为区域搭配预留的位置，包含可能通过播放页间接展示的歌词区 |
| `subscriptions` | 按本包提供的区域列出订阅。区域之间不会自动继承 |
| `options` | 最多 16 个枚举选项，每项包含 `key`、`label`、`default` 和 1 到 16 个 `choices`。每个选择含 `label` 和 `value`。默认值须在选择中 |
| `shortcuts` | 最多 26 项，每项含单个英文字母 `key` 和 `label`。大小写视为同一个键 |

选项键用小写字母开头，其余为英文字母或数字，最长 32 个字符。选项和快捷键的标签最长 48 个字符，选项值是最长 64 个字符的字符串。避开 `constructor`、`prototype` 等名称。宿主根据 `options` 生成单选控件，按主题 ID 保存选项。可参照[水线的清单](../templates/theme/app/theme.json)。

## 区域、插槽与宿主控件

`<slot name="playerBar" />` 请求当前搭配中的播控栏。宿主先看该区域的单独选择，未指定时跟随主主题，找不到实现时由「落针」补齐。`<native name="bar" />` 直接使用宿主提供的播控栏。两者都不能传子节点或 `style`，需要调整布局时用 `view` 包裹。

| 渲染函数 | 用途 | 可直接嵌入的 `slot` | 此区域专用的 `native` |
| --- | --- | --- | --- |
| `shell` | 主窗口内容 | `home`、`library`、`player`、`playerBar`、`lyrics` | `sidebar`、`topbar` |
| `home` | 首页 | `lyrics` | `content` |
| `library` | 曲库及其他浏览页 | 无 | `content` |
| `player` | 沉浸播放页 | `playerBar`、`lyrics` | `stage` |
| `playerBar` | 播控栏 | 无 | `bar` |
| `queue` | 队列抽屉 | 无 | `queue` |
| `lyrics` | 窗口内歌词 | 无 | `lyrics` |
| `mini` | 迷你播放器 | 无 | `mini` |
| `desktopLyrics` | 桌面歌词 | 无 | `floating` |
| `settings` | 主题专属设置中的辅助预览 | 无 | 无 |

- 单棵树中每个槽名和每种区域专用控件至多出现一次。声明 `mounts` 后，该包所有渲染函数返回的 `slot` 都必须在列表里。可列 `home`、`library`、`player`、`playerBar`、`lyrics`、`queue`。`queue` 由宿主单独挂载，不能写成 `<slot name="queue" />`。`mini` 和 `desktopLyrics` 也由宿主按窗口状态挂载。
- `<slot name="lyrics" full />` 把 `full` 标志交给歌词区。宿主的 `stage` 也会挂载当前搭配的歌词区。若自行绘制相应内容而省略插槽，区域选择就不会改变那部分界面。
- 除 `settings` 和 `desktopLyrics` 外，可复用 `transport`、`seek`、`progress`、`volume`、`spectrum`、`waveform`。前四个支持 `inverse`，其中 `transport` 和 `seek` 还支持 `compact`。后两个用 `color` 着色，请给外层容器留出宽高。原生波形和频谱控件自行请求音频分析。
- 自定义队列和迷你播放器建议用 `view` 作为根。宿主会提供队列的关闭入口，以及迷你播放器的返回和关闭入口。队列抽屉宽 400，迷你窗口为 420 × 90，桌面歌词窗口为 760 × 114。布局时请为宿主控件留出空间。窗口、系统按钮、设置页、安装确认和恢复入口始终由宿主管理。

## 读取 Screen

宿主在相关状态变化时重新调用渲染函数。不要修改快照，也不要假定每一帧都会到达。以下字段无需订阅。

| 内容 | 字段 |
| --- | --- |
| 布局 | `slot`、`full`、`viewport.{width,height,compact,short,windows}`、`safeArea.{top,left,right}`。宽度小于 950 时 `compact` 为真，高度小于 660 时 `short` 为真。用安全区避开窗口按钮 |
| 外观 | `dark`、`reducedMotion`、`colors`。调色板包含 `paper`、`surface`、`ink`、`text`、`dim`、`rule`、`side`、`card`、`accent`、`hot`、`glow` |
| 导航 | `page` 是当前浏览页名，`immersive` 是底层播放页状态，`queueOpen` 表示队列已打开。`ownsShell` 为真时这个包负责主界面，`customPage` 是它临时打开的自定义页名 |
| 播放 | `track?`、`playing`、`intended`、`loading`、`duration`、`volume`、`muted`、`repeat`、`shuffle`、`total`。`intended` 表示播放意图，缓冲时可与 `playing` 不同。`total` 为队列条数 |
| 主题 | `options` 为当前枚举选项。`state` 为这个主题实例各区域共享的临时状态，最后一个区域卸载并释放实例后会丢失 |

`Track` 仅含 `title`、`artist`、`album` 和以秒计的 `duration`。三个文本字段各保留至多 128 个字符。空队列可能没有 `track`。所有订阅字段都可能暂时缺失，渲染时请准备静态内容。

| 订阅 | 新增字段与刷新条件 |
| --- | --- |
| `clock` | `position` 为当前秒数，拖动预览时用预览位置。`fraction` 为 0 到 1 的进度。`time(seconds)` 可格式化为分秒 |
| `lyrics` | `lyrics.{index,word,fontSize,full,lines,words?}`。`lines` 从当前行前至多 4 行开始，最多 9 行。每行含绝对 `index`、`start`、`text` 及可选的 `translation`，每段文本最多 450 个字符 |
| `queue` | `queue` 是最多 16 条记录的窗口。每条在 `Track` 上增加 `key` 和 `current`。同一首歌在不同位置有不同的键 |
| `library` | `library.local` 是最多 16 条本机曲目的窗口，附带绝对 `index`。`library.total`、`liked`、`recent` 分别给出本机、喜欢和历史数量 |
| `sources` | 最多 16 个来源的名称、标识、能力和启用状态，以及当前在线曲目所属来源。只有主动订阅的区域才收到此项。桌面歌词区不接受该订阅 |
| `motion` | 可见、播放且未启用减少动态效果时，约每秒更新 12 次。`motion` 为本次动画开始后的毫秒数 |
| `audio` | 同样只在动效活跃时提供。`audio` 含 `position`（秒）、`waveform`（64 个波形值）、`spectrum`（24 个从低到高的频带值，范围 0 到 1）和 `rms`（均方根电平）。最多每秒分析 15 次 |

音频分析支持内置试听曲和可读取的本机 MP3、FLAC、WAV、AIF、AIFF。在线曲目、其他格式或读取失败时，请允许 `audio` 缺失。主题只收到分析结果，不能读取音频文件。见[订阅实现](../src/themes/screen.ts)和[音频分析](../src/themes/visualizer.ts)。

### 逐词歌词

`lyrics.words` 只包含当前行已有时间戳的词，每项含 `text`、`start` 和可选的 `end`，时间单位为秒。启用减少动态效果、没有时间戳或一行超过 128 个词时，会省略 `words`，`word` 为 `-1`。按 `line.index === lyrics.index` 查找当前行，避免把绝对索引直接当成窗口中的数组下标。

`text` 的 `runs` 属性把多段文字作为同一段落排版，允许自然换行。每段是 `[文字, 颜色]`，与普通文本子节点互斥。可把已唱、当前、未唱三个部分分别合并为一段。仅在 `words[word]` 存在且所有词拼接后与整行文字一致时高亮，否则展示整行。可参考[余晖的 primary 函数](../themes/afterglow/Shell.tsx)。

```tsx
<text label="潮汐来信" style={{ font: "editorial", lines: 2 }}
  runs={[["潮汐", "#FBAB65"], ["来信", "#EBE1D6"]]} />
```

## 组件与样式

`view` 和 `scroll` 接收子节点。`text` 接收文字或数字，也支持上面的 `runs`。其他标签为叶节点。可以把界面拆成多个纯函数，返回值必须是一个根节点。所有属性都要能转成 JSON。

- `view` 支持 `press`、`hold`、`gesture`、`disabled`、`selected`。只有 `shell`、`player` 和 `mini` 中的 `view` 可用 `dragWindow` 声明可拖动区域。
- Linux 将原生 GTK 按钮放在主窗顶栏。自定义顶栏应按 `safeArea.left`、`safeArea.right` 在两侧留位，并给空白处加 `dragWindow`。这两个值会随桌面设置变化，全屏时归零。系统负责按钮外观和操作。
- Windows 会为右上角三个窗口按钮保留宽 138、高 48 的区域。请用 `safeArea.right` 留出空位，把标题栏放在纵向布局的开头，并在 `dragWindow` 上设置不透明的 `backgroundColor`。宿主会根据该底色选择按钮前景，无法判断时会加深按钮背景。窗口操作和贴靠布局由系统处理。
- `cover` 显示当前曲目封面，`size` 为 1 到 1024，可选 `radius`。`icon` 使用[内置图标名](../src/ui/glyphs.ts)，可指定 `color` 和 1 到 256 的 `size`。
- `key` 帮助宿主保留组件身份，同级不能重名。用小写字母或数字开头，其后可加连字符，最长 64 个字符。避免使用随时间变化的键。
- `style` 是单个对象。布局可用 Flex、尺寸、内外边距、定位、边框和圆角。尺寸为 0 到 4096 或 0% 到 100%，位置偏移可为负。`material` 可用 `flat`、`paper`、`glass`、`raised`、`inset`。颜色限 `transparent` 或 `#` 后接 3、4、6、8 位十六进制数。
- `font` 有 `ui`、`editorial`、`display`、`mono` 四个别名。也可以用 `fontFamily: "Georgia"` 指定一个本机已安装的字体族，最长 80 个字符。名称以字母或数字开头，后续可包含字母、组合标记、数字、空格、点、下划线和连字符。不接受逗号列表、路径、URL 或内嵌字体。跨平台主题应在两端检查缺字和换行。
- 普通文本 `fontSize` 为 1 到 192，`fontWeight` 为 100 到 900 的整数，`lines` 为 1 到 32 的整数，默认单行省略。`transition` 为 0 到 3000 毫秒，作用于透明度、变换和背景色。`rotate` 用角度，`spin` 为旋转一周所需的毫秒数，范围 250 到 120000。宿主在动效不活跃时停转。
- `desktopLyrics` 只可订阅 `lyrics`。只允许 `view`、`text` 和 `<native name="floating" />`，没有交互、滚动、画布或动画。样式限字体（含 `fontFamily`）、字号、字重、对齐、行高、字距、行数、颜色、透明度，以及 `flex`、`alignItems`、`justifyContent`、`gap`、`padding`、`paddingVertical`、`paddingHorizontal`。字号 8 到 96，行高 8 到 128，字距 −12 到 12，最多 4 行。
- `settings` 展示草稿选项的静态预览，高度最多 180。宿主忽略它的订阅。这里不能用 `slot`、`native`、`scroll`、交互、定位、变换、动画、负外边距或可见溢出。选项控件由宿主绘制。

### 画布

`canvas` 需要 `width`、`height` 和 `shapes`。前两项定义绘图坐标系，显示时按布局大小缩放。画布不接收指针事件，需要拖动时给外层 `view` 添加 `gesture`。每个形状都是一个元组，按数组顺序绘制。

| 首项 | 后续参数 |
| --- | --- |
| `"rect"` | `x, y, 宽, 高, 颜色, 圆角?` |
| `"gradient"` | `x, y, 宽, 高, 起始颜色, 结束颜色, 轴?`。轴为 `"x"` 或 `"y"`，默认纵向 |
| `"circle"` | `圆心 x, 圆心 y, 半径, 颜色, 线宽?` |
| `"line"` | `x1, y1, x2, y2, 颜色, 线宽` |
| `"arc"` | `圆心 x, 圆心 y, 半径, 起始弧度, 结束弧度, 颜色, 线宽` |
| `"path"` | `SVG 路径, 颜色, 线宽?` |

圆和路径省略线宽时填充，指定线宽时描边。线宽为 0.01 到 64，坐标在 −4096 到 4096 之间。路径以 `M` 或 `m` 开始，可用 `M L H V C S Q T A Z` 及相应小写命令，数字用十进制，不支持指数。每条路径最多 2048 个字符和 128 段。[磁带机的绘图代码](../themes/tape/Cassette.tsx)展示了如何组合图形。

## 交互和无障碍

每个带 `press`、`hold` 或 `gesture` 的 `view` 都必须提供非空 `label`。宿主将其呈现为可访问按钮，把 `disabled`、`selected` 传给辅助功能。给图标按钮说明动作，为拖动提供可点按或键盘操作的替代入口。高亮歌词时给 `text` 提供整行标签。使用 `reducedMotion` 关闭自绘动效，为亮色、深色、窄窗口及缺少封面的情况准备布局。

`press` 和 `hold` 可以直接写一条动作，也可以写 `{ type: "event", name: "meter" }` 交给 `onEvent(screen, input)`。`gesture="seek"` 直接转给 `onEvent`。事件名以小写字母开头，后续可含英文字母、数字、连字符和下划线，最长 48 个字符。

- `input.kind` 为 `press`、`hold`、`shortcut`、`start`、`move`、`end` 或 `cancel`。`input.name` 是事件名、手势名或小写快捷键。手势的 `x`、`y` 为目标内的相对位置，范围 0 到 1。`dx`、`dy` 为相对起点的位移除以目标宽高，范围 −1 到 1。其他输入的坐标均为 0。
- `onEvent` 同步返回一条 `Action`，无需操作时返回 `undefined`。不能返回动作数组、另一个 `event` 或 Promise。`start`、`move`、`cancel` 只可执行 `seek`、`volume`、`set`。例如拖动结束时返回 `{ type: "seek", value: screen.duration * input.x }`。
- 主窗口在非编辑状态下处理主题快捷键。宿主已使用 `D F J K L M R T`，主题不能覆盖这些键。主题之间重名时主主题优先。宿主把事件发给该包首个已注册的区域，`settings`、`mini` 和 `desktopLyrics` 不注册。处理函数应能在不同区域的快照下工作。
- 渲染结果本身不会执行动作。宿主只处理有效交互，忽略已卸载区域或切歌前尚未返回的事件结果。快速移动可能合并为最后一次输入，不要靠累计事件次数计算位置。

### 可返回的动作

| 目标 | 字符串动作 |
| --- | --- |
| 播放 | `toggle`、`play`、`pause`、`previous`、`next`、`shuffle`、`repeat`、`mute` |
| 界面 | `queue`、`stage`、`desktop`、`mini`、`expand`（返回主窗口）、`settings`、`themes` |
| 浏览 | `search`、`open`（宿主选择本机音乐）、`demo`（内置试听曲）、`back` |
| 歌词 | `replayLine`、`loopLine`、`translation` |

| 对象动作 | 限制 |
| --- | --- |
| `{ type: "go", page }` | `home`、`library`、`local`、`likes`、`history` |
| `{ type: "page", name }` | 用自定义页名切换主界面，例如水线的 `sound`。在 `shell` 中按 `s.customPage` 选择 TSX 组件。仅主界面所属包的主窗可用，按 Esc 或返回可回到原页 |
| `{ type: "seek", value }` | 绝对秒数，0 到 604800。宿主检查是否可定位并限制在曲目时长内 |
| `{ type: "volume", value }` | 0 到 1 的音量比例 |
| `{ type: "choose", value }` | `queue` 窗口中的条目 `key` |
| `{ type: "playLocal", value }` | `library.local` 窗口中曲目的 `index` |
| `{ type: "line", value }` | `lyrics.lines` 窗口中歌词行的 `index` |
| `{ type: "libraryOffset", value }`、`{ type: "queueOffset", value }` | 从零开始的窗口起点，按主题实例共享。所有索引、队列键和偏移均为 0 到 2147483647 的整数 |
| `{ type: "set", key, value }` | 写入 `state`。最多 24 个键，键名用小写字母开头，后续可含英文字母、数字、连字符，最长 32 个字符。值限布尔、−1000000 到 1000000 的有限数或最多 256 个字符的字符串 |
| `{ type: "option", key, value }` | 仅能选择本包声明的枚举值。预览时更新预览搭配，正式使用时保存到当前搭配 |

## 隔离、配额与恢复

外部 `.toneplytheme` 是 UTF-8 JSON，顶层只有 `format`（`toneply.theme.v1`）、`manifest`、`source`。宿主按需在独立线程创建进程内 [QuickJS 运行时](../ext/toneply-native/src/theme_vm.rs)。同一 ID 和版本的多个区域共用实例，按顺序收发 JSON。打包工具负责生成同步入口。内置的「落针」和「磁带机」随主程序编译，安装的同款示例包仍使用独立运行时。

主题没有 DOM、WebView、Node、NSH 模块、播放器对象、文件路径、网络、定时器和系统窗口接口。不能动态加载模块、调用 `eval`、执行异步任务或传入原生回调。SDK 没有任意图片地址、音源解析、插件管理或直接读写存档的接口。安装本机包前应核实其来源，清单中的作者名由作者自行填写。

| 范围 | 上限 |
| --- | --- |
| 外部包 | 最多安装 24 个。每个文件 384 KiB，其中打包后的源码 256 KiB |
| 运行时 | 全进程最多 8 个外部实例。每个 QuickJS 堆 8 MiB，解释器栈 256 KiB |
| 调用 | 初始化 100 毫秒，每次渲染或事件 20 毫秒，输入和输出各 128 KiB。每实例同时只执行一次调用，未完成请求最多 20 个 |
| 单个区域的一次返回 | 深度 18，节点 400，样式属性合计 4096。每个 `text` 最多 2048 个字符。使用 `runs` 时须有 1 到 64 段，合计仍限 2048 个字符，每段额外计为一个节点。每个 `label` 最多 512 个字符，文字和标签合计 16384 个字符 |
| 桌面歌词 | 节点 24，文字和标签合计 1024 个字符。每段 `text` 最多 512 个字符，分段最多 8 个 |
| 画布 | 每棵树最多 16 张，每边 1 到 2048，总面积最多 4194304。每张最多 512 个图形，全树最多 1024 个。路径合计最多 16384 个字符和 1024 段 |

渲染函数应快速返回。宿主对等待时间设限，解释器在中断检查点停止执行。资源超限、异常、无效组件或非法动作都可能让这个包负责的区域回退到「落针」。若上次启动外部主题时中断，下次启动会恢复默认外观。也可按 `⌘⇧0`（Windows 和 Linux 用 `Ctrl+Shift+0`），或从托盘菜单选「恢复默认外观」。切换外观保留播放器和队列。

## 构建和测试官方示例

在主仓根目录运行。若之前未在模板目录安装依赖，先运行 `npm ci --prefix templates/theme`。

```sh
node scripts/build-themes.mjs --check
```

[构建脚本](../scripts/build-themes.mjs)检查模板与所有示例的类型，校对 `src/themes/stock.js`，成功后把下列包写入 `dist/themes/`。开发内置主题或修改 SDK 后，用 `node scripts/build-themes.mjs` 重新生成内置代码。

| 示例 | 生成的包 | 适合参考 |
| --- | --- | --- |
| [落针](../themes/needle/Shell.tsx) | `example-needle.toneplytheme` | 主窗口、原生浏览页与播放页如何组合 |
| [磁带机](../themes/tape/Shell.tsx) | `example-tape.toneplytheme` | 画布、拖动定位、B 面快捷键、多个窗口 |
| [水线](../templates/theme/app/Shell.tsx) | `waterline.toneplytheme` | 重排导航、枚举选项、波形与频谱切换 |
| [余晖](../themes/afterglow/Shell.tsx) | `afterglow.toneplytheme` | 局部替换歌词与桌面歌词、逐词高亮 |

按[主仓说明](../README.md)准备 NSH 0.12.0、Rust、Cargo 和本地依赖后，可跑以下离线测试。`--offline` 要求相关依赖已缓存。

```sh
nsh test --offline src/themes/catalog.test.ts src/themes/files.test.ts src/themes/validate.test.ts src/themes/visualizer.test.ts
nsh test --offline src/themes/manager.test.ts src/themes/mix.test.ts
nsh test --offline tests/ThemeVm.test.ts tests/ThemeGuest.test.tsx tests/Themes.test.tsx
cargo test --offline --manifest-path ext/toneply-native/Cargo.toml theme_vm
```

[外部主题测试](../tests/ThemeGuest.test.tsx)在无头桌面环境验证真实的 QuickJS 交互、混搭和超时回退。测试自己的包时，还应实际安装并检查无曲目、无歌词、长标题、窄窗口、减少动态效果和多区域混搭。若刚安装就回退，先检查每个 `slots` 名称都有对应函数，再核对 `mounts`、组件属性和配额。类型检查只能覆盖其中一部分。

### 在桌面运行安装测试

先构建以上四个示例，准备 Node.js 22.18 或更新版本并预热本机 NSH 和 Cargo 缓存。macOS 使用下列命令，Windows 将目标名换成 `windows`。每次在临时目录下创建独立应用，使用静音设置，结束后清理测试目录。

```sh
node scripts/theme-smoke.mjs --target macos
node scripts/theme-smoke.mjs --target macos --online
```

第一条命令移除联网权限，验证本地安装、预览、跨主题搭配、导入导出、虚拟机中断和紧急恢复。脚本通过宿主序列化器将搭配写入测试目录，不会弹出系统保存面板。macOS 模拟拖入文件，Windows 直接调用同一文件导入流程。

第二条命令单独测试[公开目录](https://github.com/Kindness-Net/toneply-themes/tree/main/v1)。它仅允许两个官方主题路径的 GET 请求。先将「水线」以测试版本 `0.0.1` 安装并启用，再通过界面打开联网、确认更新，检查强调色和声场快捷键，最后叠加「余晖」并恢复默认外观。两条命令都可以用 `--screenshot mixed.png` 指定一个尚不存在的截图文件。

## 分发主题与分享搭配

- 分享主题时发送构建好的 `.toneplytheme`。应用内「在线主题」从 `Kindness-Net/toneply-themes` 获取目录，校验 Ed25519 目录签名。用户确认后才下载所选包，并核对长度、SHA-256 和清单。
- 「我的搭配」最多保存 8 套。导出的 `.toneplymix` 最多 64 KiB，记录主主题、区域选择、版本、强调色和选项，不含代码、曲库或音频。接收者需自行安装相应主题。缺少主题时可用「落针」补齐。

## 连接原生音源面板

[来源按钮示例](../templates/theme/app/SourceButtons.tsx)演示如何根据来源能力显示音质、评论和设备入口。将 `sources` 加入对应区域的 `subscriptions`，通过 [SDK](../templates/theme/sdk.ts) 中的动作打开宿主面板。音源可以只提供某一种功能，写主题时对缺少账号、网络或播放能力的情况分别处理。

来源未启用时只展示概览。更换浏览来源不会替换播放队列。登录、授权、云端写入和设备控制都在宿主界面内完成。主题没有账号凭据、原始播放地址或本机文件路径的访问接口。
