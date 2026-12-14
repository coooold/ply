# 设置与扩展

[返回首页](../README.md) · [桌面使用指南](guide.md) · [工作区与存储](product/workspace.md)

点左下角「设置」或按 ⌘ / Ctrl + ,。双击 Shift 也可直接搜索设置项。

| 设置页 | 调整内容 | 生效范围 |
| --- | --- | --- |
| 常规 | 主工作目录 | 保存并重启后迁移 |
| Agent 与调度 | 最大并发数、新需求默认 Agent 和模型 | 调低上限不会中断已有请求。默认模型用于新需求的方案生成 |
| 编辑器 | 编辑器主题、字号、制表符宽度、自动换行、行号 | 主题用于代码和 Markdown 编辑区，字号等显示选项也用于差异视图 |
| 对话 | 默认 Agent、消息字号、发送方式 | 默认 Agent 只影响新独立会话，字号和发送方式适用于所有对话 |
| Agent 工具 | 查看 Ply2 内置会话工具和流程工具 | Agent 根据会话、流程节点和当前状态获得可用工具 |
| Skill 管理、MCP 管理 | 自定义指令与工具服务 | 保存后从下一次请求生效 |
| LSP 语言支持 | 检测和安装语言服务器 | 所有项目共享，详见[安装环境](guide.md#语言服务与代码编辑) |

## 编辑器主题

点「设置 → 编辑器」，或双击 Shift 搜索「编辑器主题」。默认使用深色。选择浅色或深色时，示例和当前编辑区会立即预览。点「保存设置」后，所有项目和会话的新旧文件都会沿用这一偏好，重启后仍生效。点「取消」、关闭窗口或按 Esc 恢复原配色。侧栏、对话和差异视图沿用工作台配色。

## 主工作目录

默认目录在 macOS 为 `~/ply2`，在 Windows 为 `%USERPROFILE%\ply2`。在「设置 → 常规 → 主工作目录」选择目录、保存并重启。工作区、方案快照、对话、草稿、项目授权、偏好、Skill 和 MCP 配置都保存在该目录的 `ply2.sqlite3` 中。已有工作树继续使用 Git 登记的原路径，新工作树使用新目录。

升级后，打开已关联项目的旧需求会将工作区方案补写到项目中。原先散落在不同任务和节点会话的标签会合并。同一文件有多份不同的未保存内容时，优先保留当前会话的草稿，其余内容可在「需求文档 → 旧版会话草稿」中找到。

首次升级会迁移原应用数据目录下的数据库。迁移会校验副本并保留旧库作备份，目标冲突时继续使用原库。系统应用数据目录保留目录配置和进程锁。原项目中的旧版方案文件会保留，导入时优先读取磁盘内容。若与已送审或有草稿的方案不同，磁盘版本另存到「旧版磁盘副本」。若无法读取原文件，使用工作区中的快照。

## 全局 Skill 和 MCP

在「设置」中选择「Skill 管理」或「MCP 管理」，也可以双击 Shift 搜索这两项。点「保存设置」后，本机 Ply2 的所有项目、新旧会话和方案生成都会从下一次 Codex 或 Claude 请求开始使用启用项。正在执行的请求保留原配置。取消或关闭设置会丢弃未保存的修改。

- **Skill 管理**支持新建、编辑、启停和删除。导入 `SKILL.md` 时保存该文件的 Markdown 文本快照，可从文件头读取名称。不会自动同步源文件、加载旁边的脚本或安装依赖。每次请求都会将所有已启用的 Skill 正文随问题发送给 Agent，由它按需使用。最多 32 项，正文合计 64 KiB。
- **MCP 管理**支持 STDIO 和 HTTP。STDIO 的启动命令填写可执行文件，参数每行一个，含空格的路径无需再加引号。请优先使用绝对路径，避免相对路径随项目目录变化。HTTP 填写 MCP 服务的完整 HTTP(S) 地址。最多 16 项，配置合计 8 KiB。
- 新增的 MCP 服务默认停用。启用并保存后，Agent 可在下一次请求中直接调用。

配置以明文单独保存在应用的 SQLite 数据库中，不写入项目或更改 CLI 用户配置。

## 内置 pstack 技能

在「设置 → Skill 管理 → 内置 pstack」选择流程节点和技能，可以查看、滚动和复制完整的 `SKILL.md`。执行需求节点或任务时，Codex 和 Claude 会收到当前环节的技能原文与使用指引。节点调用工具后的续轮沿用原节点的技能。

| 环节 | 使用的技能 | 关注点 |
| --- | --- | --- |
| 初始方案 | `in-your-own-words`、`principle-experience-first`、`architect`、`principle-test-behavior-not-implementation` | 从用户目标推导可验证的方案，沿用初始方案 JSON 格式 |
| 产品方案 | `in-your-own-words`、`principle-experience-first` | 用户场景、范围和成功条件 |
| 技术方案 | `architect`、`principle-foundational-thinking` | 接口、状态归属和项目分工 |
| 开发计划 | `principle-sequence-verifiable-units`、`principle-separate-before-serializing-shared-state` | 可验证任务、真实依赖和并行写入范围 |
| 任务开发 | `principle-model-the-domain`、`principle-fix-root-causes`、`tdd`、`principle-prove-it-works` | 建模、定位根因和实测。明确要求或缺陷易复现时采用 TDD |
| 代码评审、任务审查 | `interrogate`、`blast-radius`、`in-your-own-words`、`unslop` | 重述意图，用反例复核问题，追踪下游影响并整理结论 |
| 任务测试 | `principle-test-behavior-not-implementation`、`principle-prove-it-works` | 通过公开接口核对实际行为 |
| 验收、已验收、需求归档 | `principle-prove-it-works` | 核对版本、审查及测试证据，列出缺口 |

[节点与任务映射](../src/domain/pstack.ts) 使用节点 ID 和任务阶段。[桌面端](../src-tauri/src/pstack.rs) 在编译时嵌入 Markdown，无需安装 Cursor 插件。更新文件后重新构建桌面版即可生效。内置技能与用户全局设置分开，不占用全局 Skill 配额。

[skills/pstack](../skills/pstack) 保存了 Lauren Tan 的 [Cursor pstack 0.15.51](https://github.com/cursor/plugins/tree/c6a1d764ee9eb0308ee099e17c04e566c76128b9/pstack) 中 14 项技能的完整原文，包括文件头和 [MIT 许可](../skills/pstack/LICENSE)。[上游清单](../skills/pstack/upstream.json) 记录固定提交和每份文件的 Git 对象 ID，`npm test` 离线核对全文。Ply2 在原文外补充运行说明。涉及 `arena` 的方案比较和评审按当前 Codex 或 Claude 的实际并行能力执行，单会话时逐项核验。
