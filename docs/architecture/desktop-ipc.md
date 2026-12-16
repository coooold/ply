# 桌面 IPC

前端通过 [persistence.ts](../../src/platform/persistence.ts) 封装的 `invoke` 调用 `window.__TAURI__.core.invoke`。[Tauri 入口](../../src-tauri/src/main.rs) 装配 SQLite、项目授权和语言工具，并通过 `generate_handler!` 注册可用命令。

| 行为 | 前端与命令 | 原生服务 |
| --- | --- | --- |
| 工作区与独立存储 | [persistence](../../src/platform/persistence.ts) → `load`、`save`、`load_extensions`、`save_extensions`、`save_chat_image`、`read_chat_image` | [Store](../../native/src/lib.rs) 在 SQLite 校验快照修订并读写各类数据 |
| 文件管理与外部打开 | [projects](../../src/platform/projects.ts) → `rename_project_entry`、`delete_project_entry`、`reveal_project_entry`、`open_project_html` | 项目根与相对路径定位磁盘项。重命名传入新名称并返回新相对路径，删除移入系统回收站；文件管理器定位和浏览器打开不写入编辑草稿 |
| 项目文件、搜索和方案 | [projects](../../src/platform/projects.ts)、[useSearch](../../src/ui/useSearch.ts)、[planStorage](../../src/platform/planStorage.ts) → `read_project`、`search_project_files`、`write_project`、`read_plan_file`、`write_plan_file` 等 | [repository](../../native/src/repository.rs) 解析授权根及相对路径，核对文件或方案各自的写入快照 |
| 分支、工作树与需求清理 | [gitFlow](../../src/platform/gitFlow.ts) → `prepare_git_flow`、`verify_git_flow`、`activate_git_flow`、`finish_git_flow`、`auto_merge_git_flow`。[DeleteRequirement](../../src/ui/DeleteRequirement.tsx) → `delete_requirement` | [Tauri workflow](../../src-tauri/src/workflow.rs) 协调授权、SQLite 与 [git_flow](../../native/src/git_flow.rs) |
| 归档 Git 状态 | [gitFlow](../../src/platform/gitFlow.ts) → `git_workspace_status`，传入 `root` | [repository](../../native/src/repository.rs) 返回授权工作区当前的 `branch`、`head` 和完整 `changes`。状态包含暂存、工作树修改、未跟踪、删除和子模块，重命名项包含 `originalPath` |
| 任务快照、提交与轮次恢复 | [taskChanges](../../src/platform/taskChanges.ts) → `snapshot_task_changes`、`commit_task_changes`、`restore_task_checkpoint` | [Tauri workflow](../../src-tauri/src/workflow.rs) 和 [checkpoints](../../src-tauri/src/checkpoints.rs) 校验项目归属，[task_changes](../../native/src/task_changes.rs) 核对 Git 写入时的分支、HEAD、暂存区和文件快照 |
| 项目测试 | [autoTests](../../src/platform/autoTests.ts) → `run_auto_tests`。[projects](../../src/platform/projects.ts) → `run_tests`，传入 `root` 和 `runner`（`node` 或 `cargo`） | [auto_tests](../../native/src/auto_tests.rs) 自动识别测试套件，[runner](../../native/src/runner.rs) 执行显式选择的测试命令。两者都在授权工作区运行并返回测试结果、命令输出及可本地化的诊断 |
| Agent 进度、取消与图片上下文 | [ChatRun](../../src/ui/ChatRun.ts)、[persistence](../../src/platform/persistence.ts) → `ask`、`cancel_ask` | [Tauri 入口](../../src-tauri/src/main.rs) 按 `runId` 管理取消、按图片 ID 读取附件。[agent](../../native/src/agent.rs) 启动 Codex 或 Claude。实时事件经 `Channel` 发送，最终响应补充带序号的事件 |
| 语言支持 | [editorIntelligence](../../src/ui/editorIntelligence.ts)、[LanguageSettings](../../src/ui/LanguageSettings.tsx) → `lsp_status`、`install_lsp`、`lsp_request` | [Tauri language_tools](../../src-tauri/src/language_tools.rs) 转交 [lsp](../../native/src/lsp.rs) 与 [languages](../../native/src/languages.rs) |

改动命令时同步核对前端参数、Rust 注册、返回值和错误形状。用 `npm run verify -- native` 检查 Rust 和桌面壳。WebView、系统对话框和已安装 CLI 的行为按[隔离开发](../isolated.md)验收，Windows 用 `npm run test:windows`。
