# Ply2 自身的验证与交付

从一句需求开始执行 `npm run auto -- "需求"`。它会组织独立的开发、测试、审查、返修与验收，成功后执行本页的完整交付，详见[自动交付指南](autopilot.md)。

## 第一次运行

在 Git 工作树根目录使用 Node.js 24、Git、Rust stable 和本平台的 Tauri 编译环境。Windows 需要 WebView2、MSVC、Windows SDK 和 PowerShell 7，macOS 需要 Xcode 命令行工具。

```sh
npm ci
npx playwright install chromium
npm run doctor
npm run check
npm run verify -- smoke
```

`doctor` 检查 Git 基线、锁定的直接依赖、编译工具和 Chromium 启动。首次安装及 Cargo 缓存未就绪时需要网络。日常验证采用测试项目和模拟的模型响应，真实模型或语言服务器集成通过 [README](../README.md#真实集成验证) 的独立命令执行。

## 选择验证范围

| 目标 | 命令 | 证据范围 |
| --- | --- | --- |
| 快速反馈 | `npm run check` | TypeScript 类型、领域与脚本单测、领域运行时依赖检查 |
| 改动选测 | `npm run verify -- changed` | 包含暂存、未暂存及未跟踪文件，工作树干净时使用最近提交 |
| 分支对比 | `npm run verify -- changed --base main` | 从共同祖先到当前工作区，含本地改动 |
| 专项 | `npm run verify -- editor`、`requirements`、`workspace` | 快速检查及相关用户交互 |
| 本地服务 | `npm run verify -- native` | 快速检查、前端构建、Rust 库与桌面壳测试 |
| 界面 | `npm run test:ui`、`npm run verify -- ui/parallel-plans` | 自动构建，运行所有顶层浏览器测试或指定脚本 |
| 场景 | `npm run verify -- scenarios`、`npm run scenario -- save-conflict` | 一组独立场景或单独复现，追加 `--hold` 保留窗口 |
| 原生窗口 | `npm run verify -- smoke --windows-smoke` | 短浏览器回归及真实 Windows 项目选择、预览、重启、迁移 |
| 全量回归 | `npm run verify:all` | 类型、单测、构建、两个 Cargo 测试套件、所有场景及浏览器回归 |
| 自动交付 | `npm run deliver` | 全量回归、七项缺陷对照、桌面打包、版本和文件校验 |

运行 `npm run verify -- --list` 查看实时列表。影响范围映射在 [suites.mjs](../scripts/validation/suites.mjs)。改动涉及共享入口或未知源码时回退至全量。新增测试时，顶层 `tests/*.test.mjs` 由 Node 自动发现，其余顶层 `.mjs` 除共享桌面替身外均作为独立浏览器套件。浏览器用 [launchBrowser](../tests/diagnostics/evidence.mjs) 打开，调用 `browser.closePage(page)` 保存多窗口证据。场景通过 [index.mjs](../tests/scenarios/index.mjs) 登记，每步用 `step(名称, async 操作)` 描述。

## 根据证据修复

每次执行输出独立的 `.cache/runs/<运行编号>/report.json`。报告记录源码提交、工作区摘要、验证选择、命令、退出码、耗时和重跑入口。浏览器使用本轮专属的前端资源。每项有独立日志，某套测试失败后继续执行其他可运行项，最终退出码仍为非零。构建失败会跳过依赖该构建的验证。

1. 从失败项的 `output.log` 和 `steps.json` 找到首个行为差异。具名场景保留每一步完成后的截图和状态。
2. 用 `screenshot.png` 查看结束时的界面，`state.json` 对照替身工作区与磁盘，`ipc.json` 查看方法、路径、结果摘要、异常和耗时。`console.json` 保存页面错误。自定义替身可能只提供部分状态。
3. 用 `npx playwright show-trace <trace.zip 路径>` 检查操作时序。修复后先运行报告中的重跑命令，再运行受影响的回归。
4. 验证断言本身时执行 `npm run scenario -- save-conflict --inject-conflict`。该次仅在测试替身中模拟先覆盖磁盘再报错，应退出非零并显示两份内容的差异。去掉注入参数后应通过。

并行开发为独立改动使用独立 Git 工作树。每个工作树用 `npm ci` 准备依赖。[隔离开发命令](isolated.md)提供独立 WebView、数据库、测试仓库和端口。审查时按原始需求核对受影响入口，参考 [Skill](../.agents/skills/ply2-delivery/SKILL.md) 与 [AI 研发评测](../benchmarks/README.md)。

## 交付物

本地 Windows 的 `npm run deliver` 默认还会打开独立的桌面测试实例，执行无模型的项目烟测。CI 环境没有默认的交互桌面，按需用 `--windows-smoke` 指定。真实 Codex、LSP 及人工产品验收各自记录。macOS 的交付入口在 macOS 上执行。

通过检查后，Tauri 读取本轮已测前端并使用独立 Cargo 目标目录。打包期间源码、Git 提交或前端摘要变化会使交付失败。成功后从 `artifacts/<运行编号>/` 取出 `Ply2.exe` 或 DMG、`report.json` 和 `SHA256SUMS`。在该目录运行 PowerShell `Get-FileHash -Algorithm SHA256 .\Ply2.exe` 对照清单，macOS 使用 `shasum -a 256 -c SHA256SUMS`。交付记录中的 `source.changes` 非空表示构建包含本地改动，复现时需要相同文件内容。

推送到 `main` 后，[GitHub Actions](../.github/workflows/desktop.yml) 自动运行快速验证，通过后在 macOS 和 Windows 并行执行完整验证和打包。手动运行工作流也会打包。普通分支推送和 PR 运行快速验证。

在 GitHub 的 **Actions → Desktop verification and delivery** 打开对应提交的运行记录，展开 **Artifacts** 下载：

- `Ply2-macos-latest` 包含 macOS DMG。
- `Ply2-windows-latest` 包含可直接运行的 `Ply2.exe`。
- 两个下载包都包含 `report.json` 和 `SHA256SUMS`，用于核对提交和文件校验值。失败时可打开对应任务的日志，或下载 `evidence-<平台>` 查看验证报告和失败现场。

发布版本时，在目标提交创建与 `src-tauri/tauri.conf.json` 中版本一致的标签，例如 `git tag -a v0.3.0 -m "Ply2 v0.3.0"`，再运行 `git push origin v0.3.0`。标签注释用作发行说明。标签触发的工作流在两端交付通过后核对提交和校验值，再将 DMG、`Ply2.exe` 和 `SHA256SUMS` 发布到 [GitHub Releases](https://github.com/coooold/ply/releases)。如果上传中途失败，可在 Actions 重跑失败任务，从草稿继续上传。

产物未配置发行签名，macOS DMG 未公证。
