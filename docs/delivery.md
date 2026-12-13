# Ply2 自身的验证与交付

要让 Agent 修改并打包本仓库，执行 `npm run auto -- "需求"`。它会组织独立的开发、测试、审查、返修与验收，成功后执行本页的完整交付，详见[自动交付指南](autopilot.md)。

| 目标 | 入口 | 产物 |
| --- | --- | --- |
| 启动开发版 | `npm run desktop` 或[隔离实例](isolated.md) | 本机桌面窗口 |
| 仅打包当前源码 | `npm run package` | Windows 的 `artifacts/Ply2.exe` 或 macOS 的 `src-tauri/target/release/bundle/dmg/` |
| 验证并打包 | `npm run deliver` | `artifacts/<运行编号>/` 下的包、报告和校验清单 |
| 从需求开发到打包 | `npm run auto -- "需求"` | `artifacts/auto-<编号>/` 下的交付物、工作流记录和补丁 |

## 第一次运行

在 Git 工作树根目录使用 Node.js 24、Git、Rust stable 和本平台的 Tauri 编译环境。Windows 需要 WebView2、MSVC、Windows SDK 和 PowerShell 7，macOS 需要 Xcode 命令行工具。

```sh
npm ci
npm run doctor
npm run check
```

`doctor` 检查 Git 基线、锁定的直接依赖和编译工具。首次安装及 Cargo 缓存未就绪时需要网络。真实模型或语言服务器集成通过[真实集成验证](#真实集成验证)的独立命令执行。

## 开发与本地打包

安装依赖后运行 `npm run desktop`。单独运行 `npm run build` 只生成 `dist` 前端资源。桌面命令使用 npm 锁定的 Tauri CLI 2。Windows 也可以双击 [package-windows.bat](../package-windows.bat)，脚本会依次执行 `npm ci` 和 `npm run package`，传入 `/no-pause` 可跳过结束时的暂停。

首次打包需要下载平台工具。非 CI 环境的桌面脚本为 Rustup 设置 RSProxy 默认值，桌面壳使用 [Cargo 配置](../src-tauri/.cargo/config.toml) 中的稀疏索引。独立 native 库仍可使用 crates.io 缓存。

如需在 Windows 当前用户的所有项目中应用国内源，可在有用户目录和注册表写权限的 PowerShell 中执行下列脚本。已有 Cargo 配置会先备份，如发现冲突的源定义则中止。脚本设置用户级 npm、Cargo、Rustup。重新打开终端后生效。

```powershell
.\scripts\use-cn-mirrors.ps1
```

## 选择验证范围

| 目标 | 命令 | 证据范围 |
| --- | --- | --- |
| 快速反馈 | `npm run check` | TypeScript 类型、领域与脚本单测 |
| 改动选测 | `npm run verify -- changed` | 包含暂存、未暂存及未跟踪文件，工作树干净时使用最近提交 |
| 指定版本对比 | `npm run verify -- changed --base main` | 将指定提交与当前工作区直接比较，含本地改动 |
| 专项 | `npm run verify -- editor`、`requirements`、`workspace` | TypeScript 类型检查和对应范围的 Node 单测 |
| 本地服务 | `npm run verify -- native` | 快速检查、前端构建、Rust 库与桌面壳测试 |
| 原生窗口 | `npm run test:windows -- -ProjectsOnly` | 真实 Windows 项目选择、预览、重启和迁移 |
| 全量回归 | `npm run verify:all` | 类型、全量 Node 单测、前端构建、两个 Cargo 测试套件 |
| 自动交付 | `npm run deliver` | 全量回归、三项缺陷对照、桌面打包、版本和文件校验 |

运行 `npm run verify -- --list` 查看实时列表。脚本可用 `npm run --silent verify -- --list --json` 获取 `targets`。仅改普通文档时，`changed` 运行类型检查。内置 `skills/` 是产品资源，参与选测。

`changed` 始终检查类型，并通过测试的源码依赖选测。前端改动会构建前端，原生改动会运行 Cargo 验证，无法确定影响范围的改动会执行全量回归。顶层 `tests/*.test.mjs` 自动纳入全量回归。范围映射见 [suites.mjs](../scripts/validation/suites.mjs)，新增用例沿用[黄金单测](../AGENTS.md#黄金单测)的筛选标准。

## 根据证据修复

每次执行输出独立的 `.cache/runs/<运行编号>/report.json`。报告记录源码提交、工作区摘要、验证选择、命令、退出码、耗时和重跑入口。每项有独立日志，某套测试失败后继续执行其他可运行项，最终退出码仍为非零。构建失败会跳过依赖该构建的验证。

源码、已安装依赖、工具和验证配置一致时，类型检查、Node 单测和前端构建复用通过结果。新报告通过 `cache.hit` 和分项日志记录复用情况。自动交付的隔离快照使用同一验证缓存，最终交付仍执行原生测试、当前平台的打包，以及启用时的 Windows 窗口烟测。

1. 从失败项的 `output.log` 找到首个断言失败或命令错误。
2. 修复后用报告中的重跑命令复核，再运行受影响的回归。涉及系统窗口时，在隔离实例中记录操作与实际结果。

并行开发为独立改动使用独立 Git 工作树。每个工作树用 `npm ci` 准备依赖。[隔离开发命令](isolated.md)提供独立 WebView、数据库、测试仓库和端口。审查时按原始需求核对受影响入口，参考 [Skill](../.agents/skills/ply2-delivery/SKILL.md) 与 [AI 研发评测](../benchmarks/README.md)。

## 真实集成验证

运行 `npm run test:lsp` 可用临时项目检查 JavaScript、TypeScript、Go 和 PHP 的定义跳转及未保存文本补全。缺少的语言服务器会安装到临时目录，可能需要联网。

以下命令会调用已登录的 Codex CLI，Windows 测试还会生成需求方案，消耗模型额度。只使用自动创建的临时 Git 项目。运行前确保 Git、Node.js、Rust、Codex 均在 PATH 中。

```sh
npm run test:live
npm run test:windows
```

- `test:live` 使用两个独立的临时 Git 项目，验证 Codex 能读取各自的随机标识并交叉写入文件。另一个用例检查 Node.js 测试失败、Codex 提议修复、写回、Git 差异和测试通过的完整流程。
- `test:windows` 还需要 Windows、PowerShell 7、WebView2 和可交互的桌面。脚本使用独立的应用标识、SQLite 数据库和 WebView 配置，检查原生目录授权、创建需求、绑定任务、采纳 Codex 建议、写回、审查、项目测试、验收和重启恢复。测试保留临时仓库及隔离数据以便复查，不使用正式工作区。

无模型的 Windows 原生验收见[隔离开发指南](isolated.md#windows-原生验收)。

## 交付物

本地 Windows 的 `npm run deliver` 默认还会打开独立的桌面测试实例，执行无模型的项目烟测。CI 环境没有默认的交互桌面，按需用 `--windows-smoke` 指定。真实 Codex、LSP 及人工产品验收各自记录。macOS 的交付入口在 macOS 上执行。

通过检查后，Tauri 读取本轮已测前端。Cargo 按工具链复用依赖编译产物，刷新项目自身的编译产物后构建桌面包。打包期间源码、Git 提交或前端摘要变化会使交付失败。成功后从 `artifacts/<运行编号>/` 取出 `Ply2.exe` 或 DMG、`report.json` 和 `SHA256SUMS`。在该目录运行 PowerShell `Get-FileHash -Algorithm SHA256 .\Ply2.exe` 对照清单，macOS 使用 `shasum -a 256 -c SHA256SUMS`。交付记录中的 `source.changes` 非空表示构建包含本地改动，复现时需要相同文件内容。

推送到 `main` 后，[GitHub Actions](../.github/workflows/desktop.yml) 自动运行快速验证，通过后在 macOS 和 Windows 并行执行完整验证和打包。手动运行工作流也会打包。普通分支推送和 PR 运行快速验证。

在 GitHub 的 **Actions → Desktop verification and delivery** 打开对应提交的运行记录，展开 **Artifacts** 下载：

- `Ply2-macos-latest` 包含 macOS DMG。
- `Ply2-windows-latest` 包含可直接运行的 `Ply2.exe`。
- 两个下载包都包含 `report.json` 和 `SHA256SUMS`，用于核对提交和文件校验值。失败时可打开对应任务的日志，或下载 `evidence-<平台>` 查看验证报告和失败现场。

发布版本时，在目标提交创建与 `src-tauri/tauri.conf.json` 中版本一致的标签，例如 `git tag -a v0.3.0 -m "Ply2 v0.3.0"`，再运行 `git push origin v0.3.0`。标签注释用作发行说明。标签触发的工作流在两端交付通过后核对提交和校验值，再将 DMG、`Ply2.exe` 和 `SHA256SUMS` 发布到 [GitHub Releases](https://github.com/coooold/ply/releases)。如果上传中途失败，可在 Actions 重跑失败任务，从草稿继续上传。

产物未配置发行签名，macOS DMG 未公证。
