# Example Music

一个可独立开发的 Toneply 音乐来源插件，面向 NSH 0.12 和 Toneply 扩展 API 1.0。三条虚构歌曲记录、周榜和精选歌单都在内存中。搜索「天文台」可以找到两首歌。分页示例见 [Plugin.test.ts](Plugin.test.ts)。示例没有音频、歌词、账号、外链或后台任务，权限集合为空。

## 在本地运行

解压源码 ZIP，进入含 `nsh.json` 的 `music-source` 目录。准备 NSH 0.12 CLI 和本地 TypeScript 7.1.2 编译器。离线检查前将 `NSH_TSC` 设为编译器可执行文件的绝对路径。无需安装 npm 依赖，也无需 Toneply 源码。

```sh
nsh --offline check
nsh --offline test
```

`Plugin.tsx` 的默认导出在激活时调用 `api.register`，返回的清理函数负责注销。`Plugin.test.ts` 模拟宿主，覆盖搜索、分页、取消和停用。`toneply.d.ts` 仅提供类型，请用 `import type` 引用。宿主 API 变化时，从相应版本的模板更新声明并重新检查。

## 改成自己的来源

1. 更改 `nsh.json` 的 `name`、`id` 及入口中的 `name`、`key`，同时更新测试。包名为 `io.github.kiritoxdone.toneply.<key>`。标识用小写字母开头，限 32 位小写字母或数字。避开 `local`、`toneply`、`file`、`blob`、`data`、`http`、`https`、`nsh` 等保留名。升级时保持标识不变并递增 `build`。
2. 用自己的合规目录替换示例。歌曲标识用 `<key>:<安全正整数>` 或 `<key>-open:<不透明编号>`。后一种保留原始大小写与前导零。歌单填写对应的 `source`。仅向宿主交付稳定元数据，禁止夹带凭据、签名地址或私人路径。
3. 仅提供目录时保留 `playback: "catalog"`。只有获得内容使用权和正式播放接口后，才接入 `account` 并启用原生播放。新增权限应限于必需的主机、HTTPS 方法和路径，且需宿主允许。不要把私钥或账号资料编入插件。
4. 每次请求前检查 `api.online(key)` 并传递宿主的 `AbortSignal`。有后台资源时用 `deactivate` 停止任务、清空会话，卸载时注销来源。不需要轮询宿主。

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
