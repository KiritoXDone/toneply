# 音乐来源插件仓库

Toneply 0.1.5 使用 `sources/` 目录，要求音源 API 1.0，音源包构建号至少为 2。0.1.0 旧客户端继续使用原 `v1/` 目录。主程序不预装来源。安装后的插件可独立运行，无需保留仓库文件或登录 GitHub。

## 从应用里安装

1. 从设置中的「音乐来源」打开「插件仓库」。首次使用时也可以点首页下方的「插件仓库」。开启「允许联网」时会加载 [Kindness-Net 官方仓库](https://github.com/Kindness-Net/toneply-plugins)的签名目录。安装前请确认显示「目录签名已验证」。
2. 点「安装」或「更新」，核对名称、版本、大小、功能和权限。确认后只下载选中的包。下载可以取消。首次安装会选用该来源，之后安装的来源可手动选用。要卸载，请回到「音乐来源」。
3. 选择「打开本地仓库…」可离线读取 `Toneply-Plugins.toneplyrepo`，也可选「从本机安装插件…」打开单个 `.nshpkg` 或独立音源 `.toneplysource`。主窗与仓库页也支持拖入文件。一次只能拖一个插件文件。
4. 点击「提交插件」打开[投稿说明与源码上传表单](https://github.com/Kindness-Net/toneply-plugins#提交插件)。贡献者可下载模板并上传源码 ZIP。请勿提交凭据、用户数据、未授权素材或私钥。维护者审核并签名后，发行版才能安装。

签名 NSH 插件与应用共享进程、文件选择授权及运行时权限。独立音源在单独的虚拟机运行，由用户按来源授权。只安装可信来源。关闭仓库页会释放目录与包数据。应用不保存仓库路径，不监视目录，也不定时检查更新。

## 目录与校验

- `sources/index.tpr` 只含 TPR1 帧头、签名和 JSON 目录。目录最多 256 KiB、64 条。线上包路径为 `sources/packages/<sha256>.nshpkg`，摘要只能是 64 位小写十六进制。单包最多 2 MiB，含目录的完整仓库最多 16 MiB。离线文件在目录后附加按顺序拼接的包。
- 客户端先尝试 GitHub Contents API 的原始内容响应。连不上或遇到 403、429 时，最多尝试一次同一仓库的 Raw 地址。本页后续下载沿用成功的地址。两个端点都限定 HTTPS GET 和项目的固定目录，不携带登录信息，不跟随跳转。取消、目录签名错误或包校验失败时不会再试另一端。
- 安装前逐项比对签名目录、包长度、SHA-256 和 NSHP 清单。NSH 另行检查扩展签名、宿主、API、权限与版本。收到旧版或同构建号的不同版本时，不提供降级操作。

## 验证分发

`make smoke-repository` 用临时密钥测试签名、下载、取消及损坏输入。`make smoke-repository-ui` 使用本机发行仓库，在无网络权限的测试宿主内重放真实字节，验证 Mac 和 Windows 的确认与取消流程。

上述界面测试和下一项集成测试需要先将[独立分发仓库提供的离线包](https://raw.githubusercontent.com/Kindness-Net/toneply-plugins/main/sources/Toneply-Plugins.toneplyrepo)放到 `dist/sources/Toneply-Plugins-0.1.5.toneplyrepo`。主程序构建和普通测试均不依赖这个文件。

Mac 上的 `make smoke-repository-release` 使用正式信任公钥和原始发行包，在独立临时数据目录里实际安装目录中的插件，重启后分别选用、卸载，再次启动确认没有残留注册。无需任何发布私钥。

如需核对线上发行物，在有本机发行包的 Mac 上运行 `TONEPLY_LIVE_REPOSITORY=1 node scripts/verify-official.mjs`。它只请求官方签名目录和该目录中的发行包，用真实 NSH 请求和签名检查逐字节对照本地发行物，不安装扩展。这项验证不会随日常构建自动运行。

## 开发和发布

[签名扩展模板](../templates/music-source/)、[独立音源示例](../templates/source/)与[接口说明](../docs/SOURCES.md)提供独立开发入口。主程序只包含宿主代码、模板和测试。插件源代码、审核和签发流程独立维护。目录发布的存储结构和核验方法见[分发仓库](https://github.com/Kindness-Net/toneply-plugins)。

应用从 [nsh.json](../nsh.json) 读取扩展信任根，从 [repositoryKey.ts](../src/repositoryKey.ts) 读取目录验签公钥。发布更新时必须增加构建号。不得用同一构建号覆盖已有安装包。
