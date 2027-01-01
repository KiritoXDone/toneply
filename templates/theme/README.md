# Toneply Theme SDK 1.0

用 TypeScript 和 TSX 写一个原生桌面主题。模板附带「水线」，展示横向导航、独立声场页、同步歌词、进度手势、迷你窗、波形与频谱。界面由 NSH 绘制。

需要 Node.js 18 或更高版本，以及包含主题功能的 [Toneply 开发版](https://github.com/KiritoXDone/toneply/tree/feat/tsx-themes)。已发布的 v0.1.0 不支持主题包。

## 试运行

```sh
npm ci
npm run build
```

将 `dist/waterline.toneplytheme` 拖入主窗口，确认安装。按 `⌘⇧T` 或 `Ctrl+Shift+T` 开始预览。点击「声场」后按 W 在原始波形和频谱之间切换。按 Esc 返回，按 `⌘⇧0` 或 `Ctrl+Shift+0` 恢复内置主题。

## 创建自己的主题

1. 打开 [app/theme.json](app/theme.json)，更换标识、名称和作者。标识用小写字母开头，只能含小写字母、数字和短横线，最多 48 个字符。内置标识 `needle`、`tape` 已保留。
2. 修改 [app/Shell.tsx](app/Shell.tsx)。每个 TSX 文件都要从 `@toneply/theme` 导入 `h`。可以拆分本地组件，入口仍然导出一个实现 [Theme](sdk.ts) 的默认对象。
3. 修改 `slots`、`subscriptions`、`mounts` 和选项，使它们与实际实现一致。仅提供局部组件时去掉 `mounts`。未覆盖的区域沿用已有搭配。
4. 重新构建并安装。已安装的同一标识只接受更高的 `x.y.z` 版本。临时测试可以用 `npm run build -- --id my-waterline` 另存成不同标识的包。

### 只做一条播控栏

将清单替换为以下内容。

```json
{
  "id": "quiet-bar",
  "name": "简明播控",
  "author": "Example",
  "api": "1.0",
  "version": "1.0.0",
  "summary": "显示曲名和基本播控。",
  "slots": ["playerBar"]
}
```

在入口中使用公开组件。

```tsx
import { h, type Theme } from "@toneply/theme";

const bar: Theme = {
  playerBar: s => <view style={{
    flexDirection: "row", alignItems: "center", height: 84,
    gap: 16, paddingHorizontal: 20, backgroundColor: s.colors.surface
  }}>
    <cover size={48} radius={5} />
    <text style={{ flex: 1, color: s.colors.ink, fontWeight: 600 }}>
      {s.track?.title || "尚未选择歌曲"}
    </text>
    <native name="transport" compact />
  </view>
};
export default bar;
```

构建后拖入 `dist/quiet-bar.toneplytheme`，从「主题外观」加入搭配。运行时只提供已声明的受限数据。主题代码不能读文件、调用网络、接触账号、直接控制系统窗口或加载原生模块。构建时请只使用自己信任的开发依赖。

### 显示来源和音质

这组可选接口需要支持音源面板的 Toneply 预览版。原有主题无需新增订阅。模板的「水线」入口保持原样，可以按需导入 [SourceButtons.tsx](app/SourceButtons.tsx)。在 `theme.json` 里按区域订阅 `sources`，例如为上面的播控栏加入 `"subscriptions": { "playerBar": ["sources"] }`。桌面歌词只接受 `lyrics`，设置预览也拿不到音源数据。

`s.sources` 最多列出 16 个已安装来源，优先保留正在播放和浏览的来源。每项只有 `key`、显示名 `name`、启用标记 `enabled`、当前浏览标记 `active` 和已实现能力列表 `capabilities`。能力不代表用户已经授权。跨来源队列中，当前曲目的 `s.stream.source` 可以与浏览来源不同。

`s.stream` 只在当前曲目属于已启用来源时提供。可用字段包括 `preview`、`live` 和可选的音质标识 `quality`、格式 `format`、比特率 `bitrate`（bit/s）、采样率 `sampleRate`（Hz）、位深 `bitDepth`。直播时应隐藏进度拖动。账号、授权、文件路径、播放地址和歌词匹配请求都留在宿主。

以下播控栏可用于试验来源、音质、设备和评论入口。点击按钮只打开宿主面板。选择音质、登录、授权、控制设备和修改云端内容都要由用户在宿主界面操作。

```tsx
import { h, type Theme } from "@toneply/theme";
import { sourceButtons } from "./SourceButtons";

const bar: Theme = {
  playerBar: s => <view style={{ padding: 12, gap: 8, backgroundColor: s.colors.paper }}>
    {sourceButtons(s)}
    <native name="transport" compact />
  </view>
};
export default bar;
```

`openSources` 打开浏览来源，未安装来源时打开设置。`openDevices` 跟随浏览来源，`openQuality` 和 `openComments` 跟随当前曲目。`{ type: "source", key }` 使用本区域当前列表中的 `key` 打开指定来源。宿主会忽略已卸载来源或不支持的能力。来源面板打开后，主题操作会暂停，Windows 保留系统标题栏控件。

[完整接口和资源预算](https://github.com/KiritoXDone/toneply/blob/feat/tsx-themes/docs/THEMES.md) · [官方示例源码](https://github.com/KiritoXDone/toneply/tree/feat/tsx-themes/themes) · [在线主题目录](https://github.com/Kindness-Net/toneply-themes)

与播放器源码一致，使用 GPL-3.0-only 许可证。
