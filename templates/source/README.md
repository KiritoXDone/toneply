# Toneply 社区音源示例

本目录可以单独复制。只需 Node.js 18+ 和 npm，无需安装依赖、编译 Toneply 或提供账号。两个包只使用内置数据，运行时不发网络请求，也不访问文件或持久化存储。

在本目录运行以下命令。

```sh
npm test
npm run build
```

测试会构建两次并比较产物，再用独立的 Node VM 传递 JSON，检查登录、读写、播放解析和补词。构建后可在支持 Source API 1.0 的 Toneply 中分别导入这两个文件。

| 输出文件 | 可以试什么 |
| --- | --- |
| `dist/island.toneplysource` | 「岛屿电台 · 示例」提供完整的离线模拟，适合从曲库和播放入手。 |
| `dist/islandwords.toneplysource` | 「岛屿配文 · 示例」仅提供 `findLyrics`，适合先学一个操作。无需登录，也不提供曲库。 |

## 试用

1. 打开「码头推荐」，搜索「渡轮」或「浮标」。把「首页氛围」切到「暮色」，再看首页选曲。也可以打开「岛上唱片架」、试听榜、电台、FM 或播客「岛民手记」。
2. 播放任意示例条目，切换演示 A 和 B，查看逐字高亮和英文翻译。所有虚构曲目和节目都指向 `toneply:sample`，由宿主播放随包的 66.5 秒原创器乐《潮汐来信》。两档使用同一份 MP3，音质相同。双语短句是自拟的计时示例。
3. 登录模拟账户，试试建歌单、移动曲目、喜欢、收藏、关注、订阅、留言或切换音箱。关注的音乐人和喜欢的单集会出现在「岛上唱片架」。音箱只记住模拟进度和音量，不控制真实设备，进度不会按时钟自动前进。
4. 单独试配文包时，选择 Toneply 自带的《潮汐来信》并主动选用「岛屿配文 · 示例」。它检查曲名、艺术家和时长，若传了 ID 还要求它是 `toneply:tide`。其他曲目返回 `null`。

两个清单都声明 `"permissions": {}`。宿主仍可单独询问是否允许云端写入、设备控制或按需补词。示例中的会员、歌单、播放历史、评论和设备都在当前 VM 内模拟。退出后个人功能不可用，同一 VM 内重新登录可看到原有修改。VM 关闭或重建后回到初始数据。

## 从一个操作开始

先看 [words/index.js](words/index.js) 和 [words/manifest.json](words/manifest.json)。每个包由一份清单和一个 JavaScript 表达式组成。[build.js](build.js) 把源码按原样写进 JSON 的 `code` 字段，统一使用 LF 换行。构建产物位于本目录的 `dist/`，可随时重新生成。

表达式在 VM 创建时执行一次，返回同步函数。每次调用接收一个对象，最简单的处理方式如下。

```js
(() => {
  return ({ operation, input }) => {
    const value = operation === "suggest" && input.keyword === "海" ? ["海岛"] : [];
    return { result: { value } };
  };
})()
```

这个小例子只需在清单中声明 `"operations": ["suggest"]`。没有返回值的操作也要给出 `{ result: { value: null } }`。本例无需中途请求，因而省略了可选的 `state` 和 `reply`。表达式末尾不要加分号。音源代码只使用 VM 中的标准 JavaScript，不使用模块加载器、文件、网络、时钟或随机数。

## 扩展完整示例

在 [manifest.json](manifest.json) 中填写自己的小写 `key`、名称和版本，同步修改 [index.js](index.js) 顶部的 `source`。更新已安装的同名包时递增 `build`。只保留实际实现的操作，把需要登录的操作列入 `requiresAccount`。页面、选项和档位的英文翻译以中文原文为键，放在 `locales.en` 中。

| 操作 | 输入与返回约定 |
| --- | --- |
| `song`、`stream`、`lyrics` | 用 `{ id: 1 }` 获取 `id` 为 `"island:1"` 的曲目。解析播放传 `{ track, quality }`，曲目配文传 `{ track }`。 |
| `charts`、`recommendations`、`songs` | 分别传 `{}`、`{ limit, category? }`、`{ list }`。目录集合的 `id` 是数字，`source` 是音源键。 |
| `searchSongs`、`searchCollections` | 传 `{ keyword, offset, limit }`。搜索集合还要传 `kind`，可选 `playlist`、`album`、`artist`。本例直接返回数组。 |
| `playlist`、`show` 等分页读取 | 传 `{ id, offset }`。云歌单和节目 ID 是字符串。示例每页最多三条，返回 `{ rows, more }`，下一页按实际条数增加偏移。 |
| `like`、`saveAlbum` 等开关 | 传 `{ id, on }`。喜欢曲目用完整 ID，收藏目录集合用数字 ID 的字符串形式。重复设置同一值不会反转状态。 |
| `findLyrics` | 直接传 `{ title, artist, album, duration, id? }`。命中时返回 `{ lrc, translation? }`。 |

完整调用示例见 [test.js](test.js)。改动清单、目录数据或打包入口后，同步调整对应的测试数据，再运行 `npm test`。若只保留一个音源，也记得修改 [build.js](build.js) 中的目录列表。
