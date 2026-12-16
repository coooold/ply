# Ply 桌面工作台

Ply 是面向 Windows 和 macOS 的多项目开发工作台。你可以先与 Codex 或 Claude 讨论需求，再关联本地 Git 仓库、拆分任务，跟踪每个版本的代码变更、审查、测试与验收。

[桌面使用指南](docs/guide.md) · [设置与扩展](docs/settings.md) · [架构导航](ARCHITECTURE.md) · [构建与交付](docs/delivery.md)

## 第一次使用

从 [GitHub Releases](https://github.com/coooold/ply/releases) 查看已发布版本。Windows 版直接运行 `Ply.exe`，需要 WebView2。macOS 使用 DMG。关联项目需要本机 Git，使用 Agent 前请安装并登录对应的 Codex 或 Claude CLI。

| 想做什么 | 从哪里开始 | 接下来会发生什么 |
| --- | --- | --- |
| 先讨论想法或读代码 | 「独立会话」旁点加号 | 可直接提问。需要代码时，点链接图标选仓库，或从回复中的候选项目点击关联 |
| 自己安排开发和验收 | 「新建需求」→「创建需求」 | 生成产品与技术方案。打开流程节点推进计划，按任务或依赖启动开发 |
| 自动完成一个需求 | 「新建需求」→ 关联 Git 项目 →「自动交付」 | 拆解任务、开发、独立审查并运行项目测试。通过后自动验收、整体评审和归档 |

左侧切换会话、需求节点和任务。打开项目后，右侧可浏览文件、编辑代码和查看差异。**双击 Shift** 搜索文件、符号、正文、历史消息或设置，按 Esc 关闭。

任务没有继续时，点左下角的运行数查看队列和等待原因，或在「收件箱」进入需要处理的任务。打开「变更」可逐行评论、查看执行轮次和提交文件。在任务会话查看版本与测试证据，在「需求归档」节点会话查看归档结论。

## 按问题查阅

| 问题 | 文档 |
| --- | --- |
| 如何从聊天转为需求、引用文件和查看用量？ | [独立会话与对话](docs/guide.md#从独立会话开始) |
| 多个需求同时改一个仓库，如何选择分支、工作树与合并方式？ | [Git 开发方式](docs/guide.md#git-开发方式) · [工作区与项目](docs/product/workspace.md) |
| 怎么接管任务、恢复某轮修改，或确认接口变化对下游的影响？ | [需求与任务](docs/product/requirements.md) · [方案同步](docs/decisions/plan-synchronization.md) |
| 如何比较草稿、磁盘和 Git 版本，搜索代码或编辑 Markdown？ | [文件与差异](docs/guide.md#文件与差异) · [编辑器](docs/product/editor.md) |
| 如何修改数据目录、默认 Agent、并发上限、Skill 或 MCP？ | [设置与扩展](docs/settings.md) |

## 从源码运行

使用 Node.js 24、npm、Git、Rust stable 和本机 Tauri 构建环境。平台依赖见[首次安装](docs/delivery.md#第一次运行)。

```sh
npm ci
npm run doctor
npm run desktop
```

`npm run desktop` 启动橙色图标的测试版，默认使用 `~/ply-test`，可与正式版（`~/ply`）同时运行。详见[用正式版开发 Ply](docs/isolated.md)。

修改前用 `npm run work -- start` 记录需求基线，调试时用 `npm run work -- quick`，完成后用 `npm run work` 按本次差异验证。界面调试可用 `npm run dev:isolated` 复用带测试仓库和独立数据库的[隔离实例](docs/isolated.md)。用 `npm run cache -- stats` 查看缓存占用。

- [架构导航](ARCHITECTURE.md)按用户操作定位源码、状态与原生命令。新增流程节点或工具见[工作流扩展](docs/architecture/workflow.md)。
- [验证与交付](docs/delivery.md)说明专项回归、真实集成、打包与发布。仅打包用 `npm run package`，完整验证并打包用 `npm run deliver`。
- [自动开发 Ply 仓库](docs/autopilot.md)介绍 `npm run auto` 如何从一条需求生成补丁与本地桌面包。比较 Agent 的修复效果见[研发评测](benchmarks/README.md)。
