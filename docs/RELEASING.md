# 发布桌面版

[运行 Desktop release](https://github.com/KiritoXDone/toneply/actions/workflows/release.yml) · [工作流定义](../.github/workflows/release.yml) · [本机构建](../README.md#本机构建) · [下载已发布版本](https://github.com/KiritoXDone/toneply/releases)

## 先验证，再发布

在 Actions 中打开 **Desktop release**，选择 **Run workflow**。日常验证选 `main`，保持 `create_release` 未勾选。也可在本仓库执行下面的命令。

```sh
gh workflow run release.yml --ref main -f create_release=false
```

| 触发方式 | 结果 |
| --- | --- |
| 手动运行，未勾选 `create_release` | 构建两个平台并生成可下载的验证包，不写入 Releases |
| 手动运行，勾选 `create_release` | 仅接受已推送且版本匹配的标签。创建草稿，等待维护者确认 |
| 推送新的 `v*` 标签 | 校验版本后构建，默认创建草稿。只有仓库变量 `TONEPLY_AUTO_PUBLISH` 为 `true` 时才直接发布 |

1. 更新 [nsh.json](../nsh.json) 的版本和构建号，检查 README 下载地址、[第三方声明](THIRD_PARTY_NOTICES.txt)和[源码说明模板](SOURCE.txt)。更新依赖后重新核对两个目标的组件版本和声明。
2. 在预定提交上运行验证。下载名为 `Toneply-<版本>` 的汇总产物，解开外层 ZIP，依照下文核验。该产物保留 14 天。以 `intermediate-` 开头的是平台打包步骤的中间结果，尚未附带许可文件。
3. 确认主分支已包含待发布提交。以 `v` 加上完整的三段版本号为名创建标签，只推送这个标签。标签与清单必须完全匹配，例如清单中的 `0.1.0` 对应 `v0.1.0`。
4. 复核草稿里的五个附件、源码下载地址和变更说明。在两台机器上试用草稿中的包，再发布草稿。公开后用未登录的浏览器复查下载、校验值和对应源码。

同一引用的任务串行运行。准备、构建和汇总任务只有仓库读取权限。发布任务单独使用 GitHub 提供的写入权限，不检出源码，也无需个人令牌。发布前会重新检查标签指向。如果已有同标签的草稿或正式版，任务会保留原有附件并跳过写入。若上传中断，先查看草稿里缺少的文件和原始构建记录。不要移动已发布标签或覆盖已有附件。

## 构建与校验

[GitHub 托管运行器](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)分别使用 `macos-15`（Apple Silicon）和 `windows-2025`（x64）。工作流按 SHA-256 核验 [NSH 0.12.0 的两个官方 SDK](https://github.com/longbridge/nsh/releases/tag/v0.12.0)，安装 Rust 1.101.0。Windows 使用 GNU x64 工具链和 MinGW。打包时使用新的 Cargo 输出目录，以免复用测试阶段带有本地路径的二进制。

打包前用 `python3 -B scripts/desktop/lock.py` 准备 NSH 生成的两个工作区。脚本只写入缺失的锁文件。若现有文件与[随源码提供的快照](../scripts/desktop/Cargo.lock)不同，请在新检出的源码中构建。打包后用 `python3 -B scripts/desktop/lock.py --check` 核对版本和摘要均未改变。这个锁文件覆盖生成的桌面宿主，与仅供原生扩展独立测试的 [Cargo.lock](../ext/toneply-native/Cargo.lock) 用途不同。

两端都会执行 NSH 类型检查、无界面测试和 Rust 扩展测试。Mac 额外验证归档、启动测量脚本和性能统计工具。Windows 额外执行打包及归档回归测试。窗口焦点、真实输出设备、系统缩放和媒体键仍需[实机验证](PLATFORMS.md)。

要从两台实机生成同样结构的发布包，先按[本机构建](../README.md#本机构建)分别归档。新建 `intermediate/`，只放两份带版本和平台名的 ZIP 及各自的 `.zip.sha256`。在仓库根目录运行以下命令，目标 `release/` 应当尚不存在。

```sh
python3 -B tests/ReleaseAssets.py
version=$(python3 -B scripts/release-assets.py version)
python3 -B scripts/release-assets.py package intermediate release --tag "v$version"
python3 -B scripts/release-assets.py collect release --tag "v$version"
(cd release && shasum -a 256 -c SHA256SUMS)
```

[汇总脚本](../scripts/release-assets.py)检查文件清单、摘要、压缩包成员、CRC、应用标识和版本。它在应用旁附上 `LICENSE`、`THIRD_PARTY_NOTICES.txt` 和指向该标签源码的 `SOURCE.txt`，保留程序文件，再根据最终 ZIP 生成两份单独的校验文件和一份 `SHA256SUMS`。**发布时只使用汇总目录的五个文件。** 独立扩展和签名密钥不进入桌面发行包。

## 下载后检查

把本平台的 ZIP 和同名 `.sha256` 放在一个目录里，保留原文件名。以下命令以 0.1.0 为例。

**macOS** 在终端运行，确认文件名后显示 `OK`。

```sh
shasum -a 256 -c Toneply-0.1.0-macos-arm64.zip.sha256
```

**Windows** 在 PowerShell 中运行，摘要不一致时会报错。

```powershell
$file = 'Toneply-0.1.0-windows-x64.zip'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw) -split '\s+')[0]
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) {
    throw 'SHA-256 mismatch'
}
```

校验和用于对照下载的文件与发行页记录。Mac 包使用本机 ad hoc 签名，尚未做 Apple 公证。Windows 包未做 Authenticode 签名。
