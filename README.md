# Ply2 桌面工作台

Ply2 是面向 macOS 和 Windows 的桌面工作台。左侧选择独立会话、需求或任务，中间的对话栏随窗口大小自动调整，最窄为 400 px。右侧是项目文件树和多标签编辑器。

## 使用桌面版

Windows 需要 WebView2 和 Git。标准打包输出为 `artifacts/Ply2.exe`。升级后会恢复本机工作区。

1. 在左侧点「新建会话」或「新建需求」。会话和需求都可暂不关联项目。右键点击需求，选择「工作空间配置」来管理关联项目和主项目，无需切换当前任务。独立会话仍使用名称旁的链接图标。可以选择已有项目，或添加本机 Git 项目根目录。首个关联项目为主项目。普通文件夹、Git 仓库的子目录和只填名称的项目均无法关联。旧版普通目录不再获得访问权限，原目录不受影响。
2. 点击「开发计划拆解」旁的加号新建任务。每个任务和流程节点各自保留对话、发送设置和输入草稿。同一需求共用项目文件树、编辑器标签和未保存的文件改动。切换普通会话时，当前文件、光标和差异视图保持不变。点「产品方案设计」或「技术方案设计」会打开或选中对应的文件标签。不同需求与独立会话各自保留编辑器状态。
3. 在右侧展开目录、打开文件。点击标签或使用左右方向键切换，标签过多时从「更多」中选择。点击「查看差异」比较改动。用保存按钮或 ⌘ / Ctrl + S 保存。写回前会核对原始内容和 Git HEAD，不自动暂存、提交或推送。发生冲突时会保留草稿。
4. 双击 Shift 搜索文件、符号、需求、任务、会话和设置，Esc 关闭。文件结果限当前会话的工作区。用 ⌘ / Ctrl + , 打开全局设置，可调整工作空间名称、主工作目录、字号和发送方式等所有需求与会话共用的配置。
5. 右键点击侧栏条目，或聚焦后按 Shift + F10 打开菜单。可以重命名会话、需求和任务，跳转到前置任务，或复制文件路径。用上下方向键选择操作，Enter 执行，Esc 关闭。标题和工具栏等界面文字不可拖选，输入框、对话正文、代码和差异正文仍可选取复制。

## 编辑 Markdown

项目中的 `.md`、`.markdown` 文件、产品和技术方案、自定义 Skill 正文默认以「所见即所得」模式打开。选中文字后，可用工具栏设置标题、加粗、链接、列表等格式。「源码」和「所见即所得」共用一份草稿。保存的文件仍是 Markdown。

- 点击「插入表格」创建带表头的表格。在单元格中直接输入，用 Tab 切到下一格。选中单元格后可增删行、列或删除整张表。
- 点击「插入 Mermaid 图表」添加示例，或在源码里写入 `mermaid` 代码块。点击「编辑图表」修改定义，预览会随输入更新。语法错误会显示在图表下方，修正后自动重绘。点击「完成编辑」收起定义。图表在本机渲染。
- 文件的行号、查找替换和代码折叠可在「源码」中使用。跳转到指定行时会自动打开源码模式。

## 定义跳转、补全与 Git 状态

在「设置 → LSP 语言支持」检测本机语言服务器，也可以双击 Shift 搜索 `LSP`。点「安装」后，Ply2 将服务器安装到应用数据目录下的 `language-servers`，所有项目共享，完成后下次跳转或补全即可使用。

| 语言 | 语言服务器 | 安装环境 |
| --- | --- | --- |
| JavaScript / TypeScript（含 JSX、TSX） | typescript-language-server 和 TypeScript 6 | Node.js 22.22.2 或更新版本、npm |
| Go | gopls | Go 工具链 |
| PHP | Intelephense | Node.js、npm |

- 鼠标停在可跳转的符号上时，蓝色下划线和浮层会显示目标位置或候选数。按 F12 转到定义，或按住 ⌘ / Ctrl 单击。跳转后目标会短暂高亮。按 Alt + ← / → 后退或前进。
- 右键符号或按 Shift + F10，可转到声明、类型定义、实现（⌘ / Ctrl + F12），也可查找所有引用（Shift + F12）。多个位置可用方向键选择，Enter 跳转，Esc 取消。跨文件结果取决于语言服务，同一文件内的 TypeScript 接口、抽象类和实现也可用本地语法分析定位。
- 右键菜单还提供撤销、重做、剪切、复制、粘贴、注释、查找替换和转到行。按住 Alt 单击可添加光标，点击行号旁的箭头可折叠代码，点击底部行列位置可转到指定行。切换标签后会保留内容未变的文件的撤销记录和折叠状态。
- 输入代码时自动显示补全，也可按 Ctrl + 空格或点击工具栏的「代码补全」。用上下方向键选择，Tab 或 Enter 接受，Esc 关闭。语言服务器读取当前文件的未保存文本，其他文件按磁盘内容分析。没有可用的服务时，仍可使用当前文件的单词补全和常见声明跳转。
- 从项目文件工具栏或右键项目、文件夹选择「新建文件」或「新建文件夹」。输入名称或相对路径（如 `src/pricing/index.ts`），Enter 创建，Esc 取消。新文件会自动打开，新目录可以继续添加文件。工具栏优先使用选中的目录，其次使用当前文件所在目录。项目列表沿用 Git 忽略规则。
- 点击文件树的「定位当前文件」或从标签右键菜单定位，会自动展开并聚焦对应的文件。标签右键菜单还支持复制路径、关闭其他标签、关闭右侧标签，中键可关闭单个标签。
- 文件树在项目和目录旁显示变更文件数。文件旁的 M、A、D、R、U 和 ! 分别表示修改、新增、删除、重命名、未跟踪和冲突。右键「查看 Git 差异」在独立标签中对比 HEAD 与磁盘文件，删除项可直接单击。重复查看会选中已有差异标签，源码标签和未保存草稿保留。编辑器保存或 Agent 执行完毕会刷新项目，外部改动可点击项目旁的刷新按钮。

## 新建需求

输入需求描述或公开的 HTTP 或 HTTPS 链接，按顺序选项目，点「创建需求」。从独立会话创建需求会带入已关联项目，也可在会话中输入「新建需求 支持订单导出」预填表单。

在「设置 → Agent 与调度」选择默认 Agent 和模型。创建时会将项目名、目录路径和需求正文交给本机 CLI 生成初始方案。链接读取不携带登录凭据，最多读取 512 KiB 并选用正文前 7000 个字符。未关联项目时，方案保存在工作区的「需求文档」中。关联主项目后，方案同步到对应工作目录的 `.ply2/requirements/<需求 ID>/`。

产品方案保存为 `product.md`，技术方案保存为 `technical.md`。每个需求有固定 ID，重命名或同项目并行开发时路径不变。多项目需求只在主项目保存一份，使用独立 Worktree 时写入该需求的工作树。文件树显示需求名称，悬停可查看完整相对路径。方案生成、节点写入和编辑器保存使用同一份文件。

### 需求流程

展开左侧需求，可以看到「产品方案设计 → 技术方案设计 → 开发计划拆解 → 代码评审 → 需求归档」。可以选择当前和已完成的节点。未到达的节点显示为灰色，不能打开或执行。点击节点名称查看会话，点右侧的运行按钮会打开会话并立即让 Agent 执行。打开设计节点时，编辑器会定位到相应的方案文档。

「开发计划拆解」下的任务树由你和 Agent 共同维护。即使流程还没到这一步，也能用加号提前添加任务。计划旁的加号在末尾追加顶层任务，任务旁的加号在该任务下方插入同级任务。右键可添加子任务或删除任务。删除父任务会将其直接子任务提升一级，并移除其他任务对已删除任务的依赖。拖到目标行的上沿或下沿可调整顺序，拖到中间可移为子任务。拖动会带上整棵子树，保留原有的执行依赖。

Agent 可以询问信息、写入方案、按项目和依赖创建任务。只有当前节点的 Agent 明确提交成果后，流程才会前进。会话保留在原节点，方便核对结果。点击下一节点的运行按钮开始下一轮。归档后仍可查看各节点记录。节点完成与任务验收各自记录，推进节点不会把任务标为已验收。

#### 扩展工作流

`src/domain/flowDefinition.ts` 中的 `FlowDefinition` 用有序节点定义流程。每个节点有稳定的 `id`、显示名称 `title`、执行说明 `instruction`，还可以指定专用工具 `tools` 和初次打开的文档 `document`。创建需求时可用 `createRequirement` 的第五个参数传入另一套定义。定义随需求保存，模板改动不会打乱已有需求。

Codex 和 Claude 的节点会话共用 `src/domain/requestFlow.ts` 中的 `nodeCapability`。每轮请求携带完整流程、当前与选中节点、前序成果、项目、任务、方案和工具参数格式。桌面端解析 CLI 的 JSON 回复并执行工具。普通文本只作为消息显示。

```json
{
  "message": "已核对产品范围。",
  "calls": [
    {"name": "advance_node", "arguments": {"summary": "按地区筛选订单，导出内容与列表筛选结果一致。"}}
  ]
}
```

通用工具 `get_workflow` 和 `read_task` 的结果通过下一轮请求的 `outputs` 返回给 Agent。`advance_node` 放在调用列表末尾，按定义顺序移交成果。专用工具按节点声明加载，实现在 `src/domain/flowDeliverables.ts`。设计节点用 `write_plan` 写入方案。开发计划节点通过 `workflow.plan.tasks` 获取当前任务树，用 `create_tasks` 批量创建任务，用 `parentId` 指定上级，用 `deps` 指定执行依赖。`arrange_tasks` 接收 `moves` 数组，每项包含 `taskId`、`targetId` 和 `position`，支持 `before`、`after`、`inside`。扩展时为工具提供名称、说明、JSON Schema 和执行函数，在节点的 `tools` 中引用名称即可复用现有侧栏与会话。

### Git 开发方式

选择关联项目后，可以在「新建需求」里选择开发方式。创建成功后，项目和对应的工作目录随需求保存。每个项目独立识别默认分支，优先使用本地记录的 `origin/HEAD`，其次查找 `main`、`master` 或唯一的非 Ply2 本地分支。不能确认时会提示原因。

| 开发方式 | 工作位置 |
| --- | --- |
| 默认分支 | 原目录的默认分支。已在该分支时保留未提交的改动。刚初始化、尚无提交的仓库也能使用。 |
| 独立分支 | 在原目录从默认分支创建并切换到 `ply2/<需求 ID>`。 |
| 独立 Worktree | 从默认分支创建独立分支，在 `<主工作目录>/worktrees/<需求 ID>/p1` 等目录开发，每个关联项目单独一个工作树。原目录的分支不变。 |

独立分支和工作树需要仓库至少有一次提交。切换原目录分支前请保存草稿、处理未提交和未跟踪文件。返回另一个需求时，若原目录仍停留在其他分支，请右键点击需求，在「工作空间配置」中选择「切换到需求分支」。任务对话、文件树、搜索和编辑器使用需求对应的工作目录。

独立开发时可以预选「完成开发后合并到默认分支」，默认不合并。开发结束后，右键点击需求，在「工作空间配置」中确认合并或保留。合并前需自行在 Git 中提交改动，Ply2 会检查各项目的分支、工作区和冲突。多项目预检查失败时不会开始合并。若实际合并途中发生错误，提示会列出已完成的项目。操作只影响本地，保留需求分支与工作树，不推送远端。建议使用 Git 2.38 或更新版本，以支持分叉历史的冲突预检。

### 主工作目录

默认目录在 macOS 为 `~/ply2`，在 Windows 为 `%USERPROFILE%\ply2`。在「设置 → 常规 → 主工作目录」选择目录、保存并重启。工作区、方案快照、对话、草稿、项目授权、偏好、Skill 和 MCP 配置都保存在该目录的 `ply2.sqlite3` 中。已有工作树继续使用 Git 登记的原路径，新工作树使用新目录。

升级后，打开已关联项目的旧需求会将工作区方案补写到项目中。原先散落在不同任务和节点会话的标签会合并。同一文件有多份不同的未保存内容时，优先保留当前会话的草稿，其余内容可在「需求文档 → 旧版会话草稿」中找到。

首次升级会迁移原应用数据目录下的数据库。迁移会校验副本并保留旧库作备份，目标冲突时继续使用原库。系统应用数据目录保留目录配置和进程锁。原项目中的旧版方案文件会保留，导入时优先读取磁盘内容。若与已送审或有草稿的方案不同，磁盘版本另存到「旧版磁盘副本」。若无法读取原文件，使用工作区中的快照。

## 对话与导航

- 独立会话、任务和流程节点共用对话栏。回复上方显示当前动作和耗时，点操作数展开或收起记录，查看文件、命令、工具和执行结果。步骤来自本机 CLI 和 Ply2 工作流，随本轮对话保存。没有工具动作时只显示回复状态或耗时。
- 生成期间点输入框右下角的方形按钮停止当前轮次。停止后保留已显示的部分回复和下一条草稿。失败或停止后可以重试。独立会话和任务的最新回复支持重新生成，会按原问题发起新一轮，先前回复仍可查看。
- 悬停消息可复制原文、将提问放回输入框编辑，或引用回复继续追问。代码块可以单独复制。上翻时暂停跟随，点下箭头回到最新消息。

- 输入框左下角可切换 Agent、模型、推理强度和 Fast。支持用 `@Codex` 或 `@Claude` 指定本条消息的执行者。每次请求最多附带当前会话最近 8 轮完整问答，历史内容上限 8 KiB。
- Codex 和 Claude 使用本机已登录的 CLI。首个项目是工作目录，其余项目通过 `--add-dir` 传入。Agent 可调用工具，查看和修改关联项目的文件。每轮对话结束后自动刷新文件树和已打开的文件，保留编辑器草稿。
- Windows 上，Codex 按当前系统账户权限运行（`danger-full-access`），可访问关联项目以外的路径。macOS 上使用 `workspace-write`。Claude 使用 `acceptEdits`。Ply2 只为本次进程传参，不修改本机 CLI 配置。
- 打开会话时自动加载已关联项目并核对目录身份。解除关联会隐藏该项目的标签，重新关联原目录可继续编辑。

## 内置 pstack 技能

在「设置 → Skill 管理 → 内置 pstack」选择流程节点和技能，可以查看、滚动和复制完整的 `SKILL.md`。这里的选择仅用于浏览。生成方案、执行节点或发送任务消息时，Codex 和 Claude 会收到当前环节的全部技能原文与使用指引。节点调用工具后的续轮保留原节点的技能。查看节点不会发起请求，独立会话不附加这些技能。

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

[节点与任务映射](src/domain/pstack.ts) 使用节点 ID 和任务阶段。[桌面端](src-tauri/src/pstack.rs) 在编译时嵌入 Markdown，无需安装 Cursor 插件。更新文件后重新构建桌面版即可生效。内置技能与用户全局设置分开，不占用全局 Skill 配额。

[skills/pstack](skills/pstack) 保存了 Lauren Tan 的 [Cursor pstack 0.15.51](https://github.com/cursor/plugins/tree/c6a1d764ee9eb0308ee099e17c04e566c76128b9/pstack) 中 14 项技能的完整原文，包括文件头和 [MIT 许可](skills/pstack/LICENSE)。[上游清单](skills/pstack/upstream.json) 记录固定提交和每份文件的 Git 对象 ID，`npm test` 离线核对全文。Ply2 在原文外补充运行说明。涉及 `arena` 的方案比较和评审按当前 Codex 或 Claude 的实际并行能力执行，单会话时逐项核验。

## 全局 Skill 和 MCP

在「设置」中选择「Skill 管理」或「MCP 管理」，也可以双击 Shift 搜索这两项。点「保存设置」后，本机 Ply2 的所有项目、新旧会话和方案生成都会从下一次 Codex 或 Claude 请求开始使用启用项。正在执行的请求保留原配置。取消或关闭设置会丢弃未保存的修改。

- **Skill 管理**支持新建、编辑、启停和删除。导入 `SKILL.md` 时保存该文件的 Markdown 文本快照，可从文件头读取名称。不会自动同步源文件、加载旁边的脚本或安装依赖。每次请求都会将所有已启用的 Skill 正文随问题发送给 Agent，由它按需使用。最多 32 项，正文合计 64 KiB。
- **MCP 管理**支持 STDIO 和 HTTP。STDIO 的启动命令填写可执行文件，参数每行一个，含空格的路径无需再加引号。请优先使用绝对路径，避免相对路径随项目目录变化。HTTP 填写 MCP 服务的完整 HTTP(S) 地址。最多 16 项，配置合计 8 KiB。
- 新增的 MCP 服务默认停用。启用并保存后，Agent 可在下一次请求中直接调用。

配置以明文单独保存在应用的 SQLite 数据库中，不写入项目或更改 CLI 用户配置。

## 开源组件选型

- [CodeMirror 6](https://codemirror.net/docs/guide/) 的模块化扩展提供语法高亮、查找替换、历史、光标及只读控制。esbuild 将语言模块打入应用包，运行时无需 CDN。[jsdiff](https://github.com/kpdecker/jsdiff) 用于同一套行差异预览。
- [Tauri 2](https://v2.tauri.app/develop/calling-rust/) 将文件与进程操作留在 Rust 命令层。[rusqlite](https://docs.rs/rusqlite/latest/rusqlite/struct.Transaction.html) 使用事务和版本比较保存本地状态。
- [cap-std](https://docs.rs/cap-std/latest/cap_std/fs/struct.Dir.html) 和 [cap-fs-ext](https://docs.rs/cap-fs-ext/latest/cap_fs_ext/trait.DirExt.html) 按授权目录句柄访问文件，逐级拒绝符号链接。[cap-tempfile](https://docs.rs/cap-tempfile/latest/cap_tempfile/struct.TempFile.html) 先在同目录写临时文件，再替换目标。仍需避免其他工具同时写入同一文件，最后一次核对和替换之间存在很短的竞争窗口。

## 目录和职责

| 模块 | 职责 |
|---|---|
| `src/domain/workflow.ts` | 任务、依赖、并发、单任务写入权、修订和版本验收 |
| `src/domain/sessionEditor.ts`、`src/domain/sessionPrompt.ts` | 需求共享编辑器、独立会话、草稿和问答上下文 |
| `src/domain/planFiles.ts`、`src/platform/planStorage.ts` | 方案目录规则、项目文件和工作区快照同步 |
| `src/domain/search.ts` | 按项目路径定位文件，扫描常见代码声明 |
| `src/ui` | React 视图、Lucide 图标、CodeMirror 编辑器和 jsdiff 对比 |
| `src/data` | 空工作区初始化与历史数据迁移 |
| `src/platform` | Tauri IPC 调用、本机文件选择和 SQLite 保存队列 |
| `native` | 独立 Rust 库。SQLite、Git 目录访问、受控写回、测试执行器和 Agent CLI 集成 |
| `src-tauri` | Tauri 2 单窗口、原生文件对话框、命令注册与打包配置 |
| `scripts`、`tests` | esbuild、桌面图标生成、状态机和 Playwright 验证 |

### 状态约束

- 文件按项目根目录和相对路径识别。同名文件分别保留，切换会话时不将未保存内容写回项目。
- 桌面端写入主工作目录的 `ply2.sqlite3`，使用事务及版本比较阻止旧窗口覆盖。工作区数据按明文保存，单个工作区上限 16 MiB。
- 桌面项目文件支持 Git 已跟踪和未忽略的未跟踪文件，限 256 KiB 内的 UTF-8 普通文件。文件树最多显示 4000 条，扫描上限 20000 条，超过上限时会提示列表不完整。
- 方案生成和任务对话继承需求的全部项目目录。首个项目作为工作目录。

## 开发和打包

使用 Node.js 24、npm、Rust stable、Git 和对应平台的 Tauri 构建环境。macOS 需 Xcode Command Line Tools，Windows 需 MSVC、Windows SDK 和 WebView2。首次打包需要联网下载 npm 和 Cargo 依赖，以及对应平台的打包工具。项目的桌面启动与打包脚本在非 CI 环境为 Rustup 设置 RSProxy 默认值。src-tauri/.cargo/config.toml 为桌面壳选择 RSProxy 稀疏索引。独立 native 库仍可用已有的 crates.io 缓存单独测试。

如需在 Windows 当前用户的所有项目中应用国内源，可在有用户目录和注册表写权限的 PowerShell 中执行下列脚本。已有 Cargo 配置会先备份，如发现冲突的源定义则中止。脚本设置用户级 npm、Cargo、Rustup。重新打开终端后生效。

```powershell
.\scripts\use-cn-mirrors.ps1
```

```sh
npm ci
npm run desktop
```

运行 `npm run build` 生成供 Tauri 使用的 `dist` 前端资源。桌面应用依赖原生命令，开发时使用 `npm run desktop`。

```sh
npm run package
```

Windows 下双击 `artifacts/Ply2.exe` 即可运行，无需安装 Ply2。运行环境需要 Microsoft Edge WebView2 Runtime。可在「设置 → 常规」查看当前主工作目录。

桌面命令使用 npm 锁定的 Tauri CLI 2。macOS 下输出 `src-tauri/target/release/bundle/dmg/`。前端、独立 Rust 库和桌面壳各有锁文件。GitHub Actions 在推送和 PR 时自动检查，主分支、版本标签及手动触发会执行双平台交付。产物未配置签名、公证或自动发布。

## 验证

开发 Ply2 自身可从[架构导航](ARCHITECTURE.md)定位代码和测试。首次安装依赖后运行以下命令。

```sh
npx playwright install chromium
npm run doctor
npm run check
npm run verify -- changed
npm run scenario -- save-conflict
```

`npm run verify:all` 执行全量回归。`npm run deliver` 额外验证故障样本并把已测前端打入桌面包，产物、报告和 SHA-256 位于 `artifacts/<运行编号>/`。Windows 本地交付会启动真实窗口。查看[交付指南](docs/delivery.md)、[独立开发实例](docs/isolated.md)和[七项研发评测](benchmarks/README.md)。

界面检查覆盖 980 × 620 至 1680 × 1050 的五种窗口尺寸。桌面 IPC 契约测试使用替身检查目录选择、保存顺序、读写范围和外部回复隔离。日常测试不会调用在线模型。

在 Windows 上运行 `pwsh -NoProfile -File scripts/test-windows.ps1 -ProjectsOnly` 可用独立应用标识和临时目录验证系统目录选择、取消、Git 工作树授权、普通文件夹拦截、文件预览及重启后自动加载。此检查不调用 Agent。

### 真实集成验证

运行 `npm run test:lsp` 可用临时项目检查 JavaScript、TypeScript、Go 和 PHP 的定义跳转及未保存文本补全。缺少的语言服务器会安装到临时目录，可能需要联网。

以下命令会调用已登录的 Codex CLI，Windows 测试还会生成需求方案，消耗模型额度。只使用自动创建的临时 Git 项目。运行前确保 Git、Node.js、Rust、Codex 均在 PATH 中。

```sh
npm run test:live
npm run test:windows
```

- `test:live` 使用两个独立的临时 Git 项目，验证 Codex 能读取各自的随机标识并交叉写入文件。另一个用例检查 Node.js 测试失败、Codex 提议修复、写回、Git 差异和测试通过的完整流程。
- `test:windows` 还需要 Windows、PowerShell 7、WebView2 和可交互的桌面。脚本使用独立的应用标识、SQLite 数据库和浏览器配置，检查原生目录授权、创建需求、绑定任务、采纳 Codex 建议、写回、审查、项目测试、验收和重启恢复。测试保留临时仓库及隔离数据以便复查，不使用正式工作区。
