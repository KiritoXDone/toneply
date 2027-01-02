# Toneply 音源开发指南

本文对应 **Toneply 0.1.5、build 7、扩展 API 1.0、运行时 `sources`**。音源包独立编号，最低构建号为 2。签名包从 `sources/` 渠道分发，旧版 `v1/` 目录及 build 1 的包不可用。

宿主负责搜索、导航、播放队列、音频输出和用户确认。音源可以只做一件事，例如按需匹配歌词。未安装音源时，本机音乐仍可使用。

[接口类型](../src/source.ts) · [独立包模板](../templates/source/README.md) · [签名扩展模板](../templates/music-source/README.md) · [安装与分发](../plugin-registry/README.md)

## 选一种交付方式

| 选择 | 独立音源 `.toneplysource` | 签名扩展 `.nshpkg` |
| --- | --- | --- |
| 适合 | 目录、首页、播放解析、歌词与封面、由宿主展示的个人功能 | 需要 NSH 原生设置、账号交互、特殊的服务端接口或外部详情页 |
| 入口 | 单个 UTF-8 JSON 文件，内含同步 JavaScript 表达式 | NSH 0.12 扩展，默认导出激活函数，使用 TypeScript 或 TSX |
| 执行范围 | 每个实例在独立线程和独立 QuickJS VM 内运行，只交换 JSON | 与宿主共享进程、运行环境和宿主已获的访问权，包括文件选择授权 |
| 能力 | 通过 `operations` 声明，宿主按需调用，经受控服务访问网络和存储 | 通过 `MusicSource` 的实际函数注册，可选用同一套受控服务，也能直接使用获准的 NSH API |
| 安装信任 | 从本机导入，无发布者签名。宿主用内容摘要识别安装是否变化 | 从受信仓库或本机安装。NSH 核验签名、宿主、API、版本及权限 |

**签名扩展必须来自你信任的发布者。** 签名验证发布来源和内容完整性。签名扩展与宿主共享运行环境与 HTTPS 443 网络能力，无法限制在独立 VM 内；后续签名扩展可在 `nsh.json` 直接声明与宿主一致的 HTTPS 443 通配规则，不再需要宿主按域名追加白名单。独立音源 `.toneplysource` 则由宿主按来源清单声明的精确公网 HTTPS 域名、路径和方法逐条放行，并由宿主代理拉取封面和音频（拒绝重定向）。

### 可以对照哪些实现

| 实现 | 能验证的流程 | 功能边界 |
| --- | --- | --- |
| [岛屿电台](../templates/source/index.js) `island` | 两个首页、搜索、播放、歌词、设置、模拟账号、云歌单、评论、播客和设备 | 所有条目播放同一段内置原创试听，两个演示档位使用同一份音频。账号、写入和设备均为内存模拟 |
| [岛屿配文](../templates/source/words/index.js) `islandwords` | 只实现 `findLyrics`，按曲名、艺术家和时长匹配随附试听 | 无目录、播放、账号或网络依赖 |
| [Example Music](../templates/music-source/Plugin.tsx) `example` | 签名扩展注册、示例精选、建议、搜索分页、取消与注销 | 只提供虚构目录，无音频和外链 |
| [网易云音乐](https://github.com/Kindness-Net/toneply-plugin-netease) `netease` | 公开目录、分类、搜索、分享，以及需单独配置的授权会话和播放、歌词接口 | 不附带厂商授权。真实登录、播放和上报需取得相应资质并与服务方联调 |
| [QQ 音乐](https://github.com/Kindness-Net/toneply-plugin-qqmusic) `qqmusic` | 公开目录、建议、详情核对、分享与官方页面跳转 | 当前仅浏览，无站内播放、账号或在线歌词 |
| [酷狗音乐](https://github.com/Kindness-Net/toneply-plugin-kugou) `kugou` | 公开榜单、曲库检索、分享版本核对与官方页面跳转 | 当前仅浏览，无站内播放、账号或在线歌词 |

后三项由独立仓库维护。上表描述面向 `sources` 的源码能力，发布状态以兼容目录为准。编写新来源时，只声明已经实现并有权提供的功能。

## 先跑通一个示例

以下命令均从 Toneply 仓库根目录开始。复制模板单独开发时，直接在对应目录执行后续命令即可。

### 独立包

准备 Node.js 18+ 和 npm，无需另装依赖。

```sh
cd templates/source
npm test
npm run build
```

[构建脚本](../templates/source/build.js)把 `manifest.json` 和 `index.js` 合成 `dist/island.toneplysource`，同时处理 `words/`，得到 `dist/islandwords.toneplysource`。只保留一个示例时也要调整打包目录和[测试数据](../templates/source/test.js)。Node 测试会比较两次构建并演练 JSON 调用。实际资源限制由桌面端 QuickJS 执行。

### 签名扩展

准备 NSH 0.12.0 CLI 和本地 TypeScript 7.1.2 编译器，将 `nsh` 加入 `PATH`，将 `NSH_TSC` 设为编译器可执行文件的绝对路径。

```sh
cd templates/music-source
nsh --offline check
nsh --offline test
```

修改 `nsh.json` 和入口中的名称、标识及测试。包 ID 为 `io.github.kiritoxdone.toneply.<key>`，宿主 ID 为 `io.github.kiritoxdone.toneply`，API 为 `1.0`。在源码中用 `import type` 引入 [toneply.d.ts](../templates/music-source/toneply.d.ts)。下面的最小入口只注册一个虚构首页。

```ts
import type { SourceHost } from "./toneply";

export default function activate(api: SourceHost) {
  if (api.runtime !== "sources") throw Error("需要多音源宿主");
  const key = "example";
  return api.register({
    runtime: "sources", key, name: "示例精选",
    pages: [{ id: "picks", title: "今日精选" }],
    actions: {
      async home(_, signal) {
        signal.throwIfAborted();
        if (!api.online(key)) throw Error("来源未启用");
        return { title: "今日精选", sections: [] };
      },
    },
  });
}
```

`register` 返回注销函数。需要清理其它资源时，用自己的函数包裹它并作为激活函数的返回值。参照[签名与安装示例](../templates/music-source/README.md#签名与安装)生成开发用 `dist/example.nshpkg`。本地自签的测试根只适用于专门配置的开发宿主。正式版需要受信根签发的证书，源码 ZIP 仅供开发。不要把私钥、授权文件、账号数据或真实服务响应放进包、测试或投稿附件。

### 本机安装

在设置的音乐来源或插件仓库里选「从本机安装插件…」，也可向主窗口单独拖入一个包。核对名称、标识与权限后确认。`.toneplyrepo` 是签名目录和包的离线集合。官方目录见 [Kindness-Net/toneply-plugins](https://github.com/Kindness-Net/toneply-plugins)。

本机安装可以离线完成。桌面端的「允许联网」也是音源会话的总开关，关闭后会暂停所有音源，连纯内存示例的交互也受此开关控制。可在断开外网的环境中打开该开关来试用本地示例，两个独立模板均未申请网络权限。

## 独立包协议

### 一个可直接保存的文件

将下面内容以 UTF-8 保存为 `bay.toneplysource`。导入并启用后，可用「海」搜索到一条虚构记录。这个包只提供目录。

```json
{
  "format": "toneply.source",
  "api": "1.0",
  "version": "0.1.0",
  "build": 2,
  "key": "bay",
  "name": "海湾示例",
  "operations": ["searchSongs"],
  "permissions": {},
  "code": "({input}) => ({result:{value:input.offset === 0 && '海湾'.includes(input.keyword) ? [{id:'bay:1',title:'海湾',artist:'示例',album:'样本',duration:42}] : []}})"
}
```

`runtime: "sources"` 由[宿主适配器](../src/sourceAdapter.ts)补入，独立包清单只接受[校验器](../src/sourceFiles.ts)定义的字段。`operations` 至少一项，大小写与[操作名单](../src/sourceData.ts)完全一致，不能重复。`version` 使用三段十进制数字，`build` 从 2 起。包最大 384 KiB，其中 `code` 最多 240 KiB。最多安装 16 个独立音源。

- `description` 简述功能与限制，`categories` 列发现页分类。`pages` 最多 16 项，每项用 `{ id, title }` 描述一个 `home` 页面。
- `options` 定义最多 16 个选择项，每项有 `id`、`title`、`choices` 和 `initial`。初始值必须是选项中的 ID。配合 `settings` 和 `setSetting` 读写。`locales` 按语言组织文案，先查完整语言标签，再查基础语言，最后回退到原文。
- `qualities` 依赖 `stream`，`shareHosts` 依赖 `resolveShare`。`requiresAccount` 与 `permissions` 分别描述账号条件和宿主服务需求。完整清单见[岛屿电台示例](../templates/source/manifest.json)。

### 一次调用如何完成

`code` 是一个可放进括号求值的表达式，返回同步函数。可以用立即执行的函数创建私有闭包。不要在整个表达式末尾加分号，也不要返回 Promise。VM 不提供模块加载、NSH、文件系统、定时器或直接联网接口。只传普通 JSON 对象、数组、有限数值、字符串、布尔值和 `null`。

1. 宿主首次传入 `{ operation, input }`。例如调用 `searchSongs` 时，`input` 为 `{ keyword, offset, limit }`。
2. 立即完成时返回 `{ result: { value } }`。最外层只放 `result`。即使操作没有返回值，也要写 `{ result: { value: null } }`。数组和标量都放在 `value` 内。
3. 需要宿主服务时，只返回 `{ request, state? }` 或 `{ storage, state? }`。`state` 必须是对象。宿主处理完这一步，会用原来的 `operation`、`input`，加上这一步的 `state` 和 `reply` 再调用同一个函数。每轮只能选一种服务，最多 8 轮，再返回最终结果。

下面的 `settings` 实现只读一个偏好。声明 `"operations": ["settings"]` 和 `"permissions": { "storage": true }`，并由用户允许独立存储。模板的 `build.js` 可将此表达式写入 `code`。

```js
({ operation, state, reply }) => {
  if (operation !== "settings") throw Error("不支持的操作");
  if (!state) return { storage: { op: "get", name: "mood" }, state: { step: "read" } };
  const mood = reply.value === "dusk" ? "dusk" : "dawn";
  return { result: { value: { mood } } };
}
```

网络往返使用相同的流程。下表以 `catalog.example` 为例展示协议形状，独立音源可声明任意公网 HTTPS 443 域名并在用户授权后访问。

| 方向 | JSON 示例 |
| --- | --- |
| 清单声明 | `{"network":[{"host":"catalog.example","pathPrefix":"/v2","methods":["GET"]}]}`，放入 `permissions` |
| 音源请求 | `{"request":{"url":"https://catalog.example/v2/charts","responseType":"json"},"state":{"step":"charts"}}` |
| 宿主续调 | `{"operation":"charts","input":{},"state":{"step":"charts"},"reply":{"status":200,"data":{"items":[]}}}` |
| 音源完成 | `{"result":{"value":[]}}` |

实际实现先检查 `reply.status` 和 `reply.data` 形状，再把服务结果转换成宿主类型。不要把原始响应直接作为输出。

## 作用域、身份与分页

`key` 在整个安装中唯一，两种包不可互相覆盖。以小写字母开头，其余只用小写字母和数字，总长 1 至 32 个字符。避开 `local`、`toneply`、`file`、`blob`、`data`、`http`、`https`、`nsh` 以及对象原型名称。独立包还保留 `netease`、`qqmusic`、`kugou`。更新时保持 `key` 不变，递增 `build`。

| 对象 | 身份与返回要求 |
| --- | --- |
| 曲目 `Track` | `id` 为 `bay:123` 这样的来源键加安全正整数，或 `bay-open:00Ab` 这样的不透明编号。后者保留大小写、前导零，限定 1 至 256 个 ASCII 字母、数字或 `_+=/-`。两种编号空间互相独立 |
| 公开集合 `CollectionRef` | `source`、`kind`、正整数 `id` 共同标识。`kind` 为 `playlist`、`album` 或 `artist`。还需 `title`、`subtitle` 和非负整数 `count` |
| 账号歌单 `CloudList` | `id` 是当前账号内的字符串，另有 `title`、`count`、`owned`、可选 `fixed`。不要把它当公开集合的数字编号 |
| 评论、设备、节目 | 使用各自稳定的字符串编号。按[数据校验](../src/sourceData.ts)限制长度，勿放 URL、空白、查询串或片段 |

曲目要给出 `title`、`artist`、`album`、`duration`，时间单位为秒。可选 `artistID` 和 `albumID` 是安全正整数。只交付可公开显示和持久保存的元数据。独立包的曲目与集合、两类包的 `SourceIO` 结果都按类型复制或校验。签名扩展也应自行校验所有目录结果。标题、歌手和专辑名各最多 500 个字符，避免控制符和方向覆盖字符。常规封面受 [cleanArt](../src/library.ts) 的规范公网 HTTPS 地址检查约束，独立音源的封面和音频还须命中本来源已获授权的网络规则，并经宿主禁用重定向的代理拉取。不要把凭据、设备标识、临时播放链接或本机路径塞进任何字段。

### 查找与发现

- 当前浏览来源负责首页、榜单和推荐。其它已启用来源可以同时参与搜索，播放、歌词和集合详情按记录的来源分派。切换浏览来源不会把当前歌曲重定向到新来源。
- `charts`、`recommendations`、`songs` 分别接收 `{}`、`{ limit, category? }`、`{ list }`。`home({ page? })` 返回 `{ title, sections }`，每个区块用 `title` 和可选的 `tracks`、`lists` 表示。独立包用对象传参，签名扩展的 `catalog` 方法按[接口](../src/source.ts)接收位置参数和 `AbortSignal`。
- `searchSongs` 和 `searchCollections` 接收关键词、偏移、条数，集合搜索另带 `kind`。签名扩展的 `account.search` 在会话已连接时优先处理歌曲搜索。`suggest` 返回短文本，宿主会去重并过滤链接。已声明网络权限却尚未获准的独立包不参与聚合搜索。
- 聚合搜索按各来源原有排名交错展示，最多并行 3 个来源，默认每个来源 8 秒超时。各自保留游标和错误，单独重试失败来源。`shareHosts` 按精确主机名匹配。输入只能含一个链接，且只由唯一命中的来源解析。未命中或有歧义时，不把链接广播给其它来源。`resolveShare({ value })` 返回 `{ kind, id }` 或 `null`，单曲再由 `song({ id })` 读取。`shareHosts` 本身不授予网络权限。

偏移从 0 开始。搜索可返回数组，或 `{ rows, more, nextOffset }`。默认每次请求 30 条，未给 `more` 时按是否满页推断。未给 `nextOffset` 时按本次原始返回行数推进。若服务端读取 30 条、过滤后只剩 12 条，返回 `{ rows, more: true, nextOffset: offset + 30 }`。显式游标必须前进。宿主按完整曲目 ID 或集合身份去重。

云歌单、历史、评论等 `SourceIO` 分页操作必须返回对象，并显式设置 `more: true` 才能继续。单页最多 500 条。音源中心会在游标不前进、下一偏移达到 100000 或已展示至少 5000 行时停止追加。详见[聚合搜索](../src/sourceSearch.ts)和[音源中心](../src/sourceCenter.ts)。

## 权限和受控写入

安装、启用、登录和授予操作权限分别进行。音源只申请实际需要的能力。用户可在「权限与设置」逐项决定，授权只属于当前来源。`permissions: {}` 依然可能触发云端、设备或匹配请求。

| 权限 | 如何声明 | 宿主允许的操作 |
| --- | --- | --- |
| `network` | `permissions.network` 中列出 HTTPS 主机、路径前缀和方法 | 在已批准的规则与应用网络策略范围内请求数据 |
| `storage` | `permissions.storage: true` | 读写当前 `key` 的独立 JSON 记录 |
| `cloud` | 根据实现的云端写操作推导 | 用户主动修改云歌单、喜欢、收藏、关注、订阅、播放记录或评论 |
| `devices` | 根据 `remoteUse`、`remotePlay`、`remotePause`、`remoteResume`、`remoteSeek`、`remoteVolume` 推导 | 用户主动控制远程设备 |
| `enrich` | 实现 `findLyrics` 或 `findCover` | 每次匹配前再显示要发送的曲目信息，用户确认后查找 |

### 账号与云数据

`profile({})` 返回 `{ name, bio?, membership? }` 或 `null`。`signIn({})` 成功时返回资料，`signOut({})` 清理会话。独立包没有索取密码、选择授权文件或自绘登录界面的宿主接口。需要原生账号流程时，使用经审核的签名扩展和 `SourceAccount`。账号过期及时通知 `api.changed(key, true)`，普通账号变化调用 `api.changed(key)`。只在 `api.settingsOpen(key)` 允许时继续需要设置页的交互。

将需要登录的操作列入 `requiresAccount`，例如 `["playlists", "createPlaylist", "stream", "lyrics"]`。它可引用已实现的 `SourceIO` 操作、`stream`、`lyrics` 和 `cover`。`lyrics` 也用于 `findLyrics`，`cover` 用于 `findCover`。不要在这里列 `findLyrics`、`findCover` 或目录查询名。目录浏览可独立于登录。账号已连接时，仍由服务方决定某个资源或操作是否可用。

完整的输入和结果对照见 [SourceIO](../src/source.ts)。签名扩展将对应函数放在 `actions` 中，独立包直接以相同操作名处理 `input`。

- 修改**云歌单**时，`playlists` 列表与 `playlist` 详情使用账号内 ID。只有自己拥有且未固定的歌单可修改。`createPlaylist` 返回新 `CloudList`，`renamePlaylist`、`deletePlaylist` 使用歌单 ID。增删和移动还用完整 `trackId`，移除带原 `index`，相邻移动带 `from`、`to`。按展示顺序从 0 计数，提交前核对位置上的曲目，防止重复曲目或旧页面误改。删除歌单、移除曲目要再次确认。
- 处理**收藏与评论**时要区分编号。`like`、`likeEpisode` 用完整曲目 ID，`saveAlbum`、`followArtist`、`savePlaylist` 用公开数字 ID 的字符串形式。`on` 表示目标状态，重复设置要保持结果一致。`postComment` 使用确认框所示的 `trackId` 和文本，最多 2000 字符，成功返回发布的评论。取消时不提交。`played` 也是云端写入，不能从本机播放记录静默同步。
- **电台和播客**的返回类型取决于操作。`fm`、`stationNext` 返回曲目数组，`stations`、`shows`、`show` 使用分页对象。
- 读取**远程设备**和状态可用 `devices` 与 `remoteState`。控制设备时核对 `deviceId`，`remotePlay` 使用当前来源的完整曲目 ID 和秒数，`remoteVolume` 使用 0 至 100 的音量值。设备授权与云端授权互相独立。

### 网络与存储往返

独立包的 `request` 只接受 `url`、`method?`、`body?`、`responseType?`。默认使用 GET 和 JSON。网络授权不会使只读操作取得 POST 能力。

- 主机必须完整、精确、小写，最多声明 16 条规则。路径前缀按完整路径段匹配，例如 `/v2` 匹配 `/v2/item`，不匹配 `/v20`。使用规范 HTTPS URL，最多 4096 字符。不要附用户信息、端口、片段或编码路径，不使用双斜杠路径、点段和反斜杠。请求不携带宿主 Cookie，不能自设请求头，也不会跟随重定向。
- 只有用户触发且通过检查的云写入、设备控制、`signIn`、`signOut`、`setSetting`，才允许在一次独立包调用中发送至多一次 POST。还需相应网络规则明确包含 POST。`body` 为最多 32 KiB 的 JSON 字符串，宿主设置 `Content-Type: application/json`。不要用 GET 更改服务端状态。
- 响应最多 64 KiB，`responseType` 可为 `json`、`text` 或 `base64`，二进制按 Base64 字符串返回。重定向、超限或解码失败会中止操作。可解析的 4xx、5xx 也会产生 `{ status, data }`，要检查状态码。播放音频应返回获准的流信息，勿通过该代理下载媒体。
- `storage` 支持 `{ op: "get", name }`、`{ op: "set", name, value }`、`{ op: "remove", name }`，回复为 `{ value }`。不存在、设置成功和删除成功都返回 `null` 值。名称以字母或数字开头，只含 ASCII 字母、数字、点、下划线、连字符，最多 64 字符，避开原型名称。整个命名空间含键名与 JSON 开销共 64 KiB。只保存偏好等非敏感数据，切勿存储密钥、令牌或临时媒体地址。

签名扩展可选用 `api.services(key)` 提供的 `get`、`set`、`remove` 和只读 `request`，同样受[运行时规则](../src/sourceRuntime.ts)约束。它直接调用 NSH 时仍需遵守应用权限，以及自己向用户说明的用途。

## 播放与配文

只有提供播放能力时才实现独立包的 `stream({ track, quality? })` 或签名扩展的 `resolve(track, signal, quality?)`。纯目录来源省略它们。签名扩展可额外实现 `url(kind, id)`，供用户主动打开 HTTPS 详情页。

- `qualities` 每项为 `{ id, label, lossless? }`。用户按来源选择首选档位。返回的 `quality`、`format`、`bitrate`（位每秒）、`sampleRate`（赫兹）、`bitDepth` 描述实际交付的版本。未知字段可省略，勿将首选值当成实际值。
- `Stream.url` 使用获准的 HTTPS 地址，不带账号信息、非默认端口或片段。独立包还要通过自身 GET 规则，并由宿主以禁用重定向的方式校验音频格式与魔数后载入播放（单曲音频上限 64 MiB，封面图片上限 8 MiB，封面与业务/播放分池并发）。`toneply:sample` 专用于宿主内置原创试听。地址仅交给播放器，队列和曲库保留稳定 ID。可选 `expiresAt` 使用 Unix 毫秒，播放中到期会重新解析，暂停时不主动刷新。收到新的解析请求时重新核对播放资格。
- 试听音频由服务端预先裁剪，`preview: { start, end }` 用原曲的绝对秒数，满足 `0 ≤ start < end ≤ 86400`。直播（`live: true`，不可定位且不能与试听并用）仅适用于签名扩展，独立音源不支持未缓冲直播流。详见[流校验](../src/audioSource.ts)与[播放器](../src/playback.ts)。
- 本来源曲目通过 `lyrics({ track })` 查询。独立包返回 `{ lrc, translation? }` 或 `null`，签名扩展返回符合 [LyricDocument](../src/lyrics.ts) 的对象或 `undefined`。按需匹配使用 `findLyrics` 或 `findCover`，输入直接为 `{ title, artist, album, duration }`。不会提供本机路径、音频、播放地址或曲目 ID。匹配不确定时返回空结果。封面 URL 必须通过当前来源的 GET 规则。
- 跨源替补播放可使用可选的 `findStream(query, signal, quality?)`（独立包操作名 `findStream`），输入 `{ title, artist, album, duration, id? }` 与可选档位，返回完整（非试听）的 `Stream` 或空值。未实现 `findStream` 的可播放来源也可由宿主在用户开启「灰歌 / 试听自动跨源替补」后自动通过 `searchSongs` 与 `resolve` 匹配替补。
- 歌词匹配可撤销。切歌、同一首重新开始、失去授权或账号失效后，迟到的匹配不能覆盖当前内容。主题选择订阅 `sources` 时只能读取[裁剪后的来源和播放摘要](../src/themes/sources.ts)，不会取得账号、凭据、请求、播放地址或过期时间。需要确认的动作交给宿主面板。

## 生命周期、资源与错误

没有保存偏好时，唯一可用的签名来源可自动启用，多个来源等待选择。首次安装且尚无浏览来源时会启用新来源，随后安装的其它来源由用户启用。切换浏览来源只改变发现页归属。停用、卸载和账号失效按来源处理，离线会暂停所有音源。

签名扩展要在发起请求前核对 `api.online(key)`，向底层传递 `AbortSignal`，异步返回后再次检查是否取消。`deactivate` 和账号的 `disconnect` 要能重复执行，释放请求、缓存、定时器和登录状态，重新启用时按需初始化。卸载时注销扩展。不要仅因用户浏览其它来源就切断播放来源的会话。

独立包在首次调用时创建 VM。声明 `profile`、`signIn`、`setSetting`、云写入或设备控制的包可在成功调用之间保留闭包，其余包用后释放。中断执行、超时、改动网络或存储授权、停用和卸载都可能销毁实例。不要依赖闭包永久存在，保留实例丢失时宿主会清除相应登录资料。

| 当前实现限制 | 预算 |
| --- | --- |
| 音源 VM | 最多 6 个，同时运行的主题另计。每个 VM 堆 8 MiB，栈 256 KiB |
| 同步执行 | 初始加载 100 毫秒，每轮调用 20 毫秒 |
| 独立包操作 | 每个实例串行处理，包含执行中任务最多 8 项，一次完整操作含排队最多 15 秒 |
| 消息 | 每次往返单向最多 128 KiB，JSON 深度最多 24，节点最多 8192。`input`、`state` 与 `reply` 共用续调消息的限额 |
| 受控服务 | 每个运行时最多 4 个并发请求，存储串行队列最多 8 项。单次请求或存储操作上限 8 秒 |

更新独立包时，宿主写入临时文件、回读核对，再用重命名替换旧文件。授权和音质偏好与构建号绑定，独立包另核对规范化内容的 SHA-256 摘要。发现文件变化时需重新核对与启用。撤销存储权会停止访问，卸载时宿主尝试清除该音源的独立记录，本机歌单和收藏保留。

### 出错时先检查

| 现象 | 检查方法 |
| --- | --- |
| 无法安装或注册 | 检查文件格式、实际大小、唯一 `key`、构建号、API 和 `sources` 运行时。签名包还需核对宿主 ID、证书和 2 MiB 的单包上限 |
| 功能入口未出现 | 比较 `operations` 与实际实现，检查是否启用、是否处于离线模式、是否需要账号或权限。空目录和只提供补词的来源都是可用配置 |
| 请求被拒或 VM 退出 | 检查路径段、方法、重定向、体积、往返次数和同步耗时。在本机用虚构输入重放，确认每一步都是合法对象，最终结果含 `value` |
| 写入后断线或关闭面板 | 取消等待无法撤回服务端已处理的操作。恢复后先重新读取状态，再由用户决定是否重试，避免重复评论或删除 |
| 无法播放 | 核对精确来源、曲目版本、服务端授权、音质、试听范围和链接时效。不要改用同名曲目或其它来源绕过失败 |

签名扩展经会话调用时可用 [SourceError 的 reason](../src/audioSource.ts) 表示 `signIn`、`expired`、`denied`、`unmatched`、`limit` 等已知状态。`catalog.describe` 只能返回自拟的安全文案。独立 VM 的异常对外统一处理，不存在自定义错误消息通道。任何实现都不要在日志、用户提示或错误对象中携带服务器原文、请求体、账号或 URL。

## 离线验收清单

1. 先运行相应模板的检查。导入 `island` 与 `islandwords`，分别启用。搜索「渡轮」，打开首页，修改「首页氛围」。播放示例时切换浏览来源，确认仍由原来源处理播放和歌词。
2. 不授权云写入时尝试修改歌单，再用示例的模拟账号和逐项授权完成新建、改名、排序和删除。先取消删除与公开评论，再确认一次。检查只读歌单、设备控制和按需匹配各自的限制。
3. 对内置《潮汐来信》选择「岛屿配文」，核对确认框、应用和撤销。匹配期间切歌或撤权，验证旧结果不会应用。停用、重新启用、更新和卸载后核对其它来源的会话与本机收藏。
4. 开发宿主时，从主仓根目录执行下面的聚焦检查。准备好离线 NSH、TypeScript、Rust 和 Cargo 缓存后，可按当前桌面平台选一条原生验收命令。[原生探针](../tests/SourceProbe.tsx)用临时宿主运行两个内置示例，不授予网络或音频权限，不访问真实账号。

```sh
nsh --offline test src/sourceFiles.test.ts src/sourceRuntime.test.ts src/sourceGuest.test.ts
nsh --offline test src/plugins.test.ts src/sourceSession.test.ts src/sourceSearch.test.ts src/sourceCenter.test.ts
# 仅 macOS
node scripts/source-smoke.mjs --target macos
# 仅 Windows
node scripts/source-smoke.mjs --target windows
```

[会话](../src/sourceSession.ts) · [安装和路由](../src/plugins.ts) · [独立包调用](../src/sourceGuest.ts) · [原生 QuickJS 限制](../ext/toneply-native/src/theme_vm.rs) · [原生验收脚本](../scripts/source-smoke.mjs)

## 行为与流程参考

开发时参考了 [MyGo Music 示例插件](https://github.com/egoist/mygo-music/tree/main/examples/demo-plugin)、[网易云音乐示例](https://github.com/AkinoKaede/mygo-music-netease-cloud-music)、[酷狗轻量示例](https://github.com/bitbyte404/mygo-music-kugou-lite)、[QQ 音乐示例](https://github.com/Lorpaves/mygo-music-qqmusic)和[跨来源示例](https://github.com/hiSlowMo/neteaseXqqmusic)的行为与使用流程。Toneply 使用自己的接口和执行环境，未移植这些项目的代码。参考项目不代表服务授权，相关包不能直接安装到 Toneply。
