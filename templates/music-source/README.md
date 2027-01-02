# Example Music

这个模板用于开发由受信发布者签名的 Toneply `.nshpkg` 扩展。它使用 NSH 0.12、Toneply 扩展 API 1.0 和 `sources` 运行时。示例版本为 0.1.0，构建号为 2。

「示例精选」首页、三条虚构歌曲记录和两张歌单都在内存中。搜索「天文台」可以找到两首歌，分页示例见 [Plugin.test.ts](Plugin.test.ts)。示例不访问网络和存储，也不提供音频、歌词、账号或外链。

## 在本地运行

解压源码 ZIP，进入含 `nsh.json` 的 `music-source` 目录。准备 NSH 0.12 CLI 和本地 TypeScript 7.1.2 编译器。离线检查前将 `NSH_TSC` 设为编译器可执行文件的绝对路径。无需安装 npm 依赖，也无需 Toneply 源码。

```sh
nsh --offline check
nsh --offline test
```

`Plugin.tsx` 的默认导出检查 `api.runtime` 后调用 `api.register`，返回的清理函数负责注销。每个来源都要声明 `runtime: "sources"`。`Plugin.test.ts` 模拟宿主，覆盖首页、搜索建议、分页、取消和停用。`toneply.d.ts` 仅提供类型，请用 `import type` 引用。宿主 API 变化时，从相应版本的模板更新声明并重新检查。

## 改成自己的来源

1. 更改 `nsh.json` 的 `name`、`id` 及入口中的 `name`、`key`，同时更新测试。包名为 `io.github.kiritoxdone.toneply.<key>`。标识用小写字母开头，限 32 位小写字母或数字。避开 `local`、`toneply`、`file`、`blob`、`data`、`http`、`https`、`nsh` 等保留名。升级时保持标识不变并递增 `build`。
2. 用自己的合规目录替换示例。歌曲标识用 `<key>:<安全正整数>` 或 `<key>-open:<不透明编号>`。后一种保留原始大小写与前导零。歌单填写对应的 `source`。仅向宿主交付稳定元数据，禁止夹带凭据、签名地址或私人路径。
3. 宿主通过函数判断能力。只实现能正常提供结果的方法。示例用 `pages` 和 `actions.home` 提供首页，用 `catalog.suggest` 返回搜索建议。分页结果可用 `{ rows, more, nextOffset }` 明确标记下一页的起点。仅提供曲库时省略 `resolve`，没有外链时省略 `url`。
4. 每次请求前检查 `api.online(key)` 并传递宿主的 `AbortSignal`。在 NSH 0.12 下需要联网的签名扩展应在 `nsh.json` 的 `capabilities.network.http` 中声明与宿主一致的 HTTPS 443 通配规则（`{ "host": "*", "methods": ["GET", "HEAD", "POST"], "scheme": "https", "port": 443 }`），并在来源的 `permissions` 中按需声明受控服务所需的地址或存储权限。停用时用 `deactivate` 清理后台资源，卸载时注销来源。不要把密钥或账号资料编入插件。

## 接入授权播放

取得内容使用权和正式播放接口后，可实现 `resolve(track, signal, quality?)`。用 `qualities` 列出可选音质，返回的 `quality`、`format`、`bitrate`（位每秒）、`sampleRate`（赫兹）和 `bitDepth` 应描述实际交付的音频。需要登录的能力通过 `requiresAccount` 标记，例如 `["stream"]`。

只向播放器返回经过授权的 HTTPS 地址。临时地址可带 `expiresAt`，单位为 Unix 毫秒。到期后宿主会重新请求，暂停时不会自动联网。试听必须由服务端裁好，`preview.start` 和 `preview.end` 使用原曲的绝对秒数。直播用 `live: true`，不能同时声明试听。请勿把播放地址写入曲库、日志或报错文本。

## 签名与安装

下面的 macOS 或 Linux 命令只用于本机演练。请在模板目录运行，确保系统临时目录位于源码和同步目录之外。它新建私有密钥目录，只为示例 ID 签发一天有效的证书，生成本地 `dist/example.nshpkg`，验签后自动清除测试密钥。修改 ID 后要同步改动 `--apps`。

```sh
(
  set -eu
  umask 077
  keys="$(mktemp -d)"
  trap 'rm -rf -- "$keys"' EXIT
  nsh --offline keygen "$keys/root"
  nsh --offline keygen "$keys/publisher"
  nsh --offline certify --root "$keys/root.secret" --key "$keys/publisher.pub" \
    --apps io.github.kiritoxdone.toneply.example --days 1 --out "$keys/publisher.cert"
  mkdir -p dist
  nsh --offline publish Plugin.tsx --extension --host io.github.kiritoxdone.toneply --api 1.0 \
    --key "$keys/publisher.secret" --cert "$keys/publisher.cert" \
    --source-map none --strip-debug --out dist/example.nshpkg
  nsh --offline verify dist/example.nshpkg --root "$keys/root.pub"
)
```

**正式发行版不会信任自行生成的测试根。** 安装到自行构建的开发宿主时，需事先将开发根公钥配置到该宿主。正式发布需经维护者审核，由正式宿主信任的根授权签发。只向维护者提供源码和发布公钥。私钥应单独保管在工作副本之外的私有目录，永不提交或分享。

拿到受信的 `.nshpkg` 后，从 Toneply 的来源设置选择安装插件，再选中来源。源码 ZIP 用于开发，不能直接安装。插件与宿主在同一进程运行，签名用于验证来源和完整性。只安装你信任且权限合理的插件。
