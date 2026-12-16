# 工作区

## 独立会话和项目

- 左侧从上往下为「收件箱」「独立会话」「需求」。「独立会话」显示最近创建的至多 8 条会话，其余可从「更多」打开；选中较早的会话时，「更多」显示当前会话名称。
- 点击左侧「新建会话」即可直接对话。需要已有项目时，在会话中告诉 Agent 要关联的项目名称或路径。Agent 核对已登记的项目后调用工具完成关联，会话显示关联结果。下一轮使用新的项目目录并带上会话历史。在会话行打开「管理关联项目」也可以管理项目和添加本地 Git 项目。
- 尚未登记 Git 项目时，首页不显示 IDE，可直接开始对话或点击「添加本地项目」。目录选择后核对项目路径、当前分支、提交和显示名称，确认添加后即可使用项目文件树。已登记项目时，也可从项目文件树继续添加。关联多个项目时，主项目是 Agent 的工作目录，其他项目作为关联目录。
- 在会话行右键可重命名或删除会话。删除运行中的会话时，应用先停止该次运行并等待结束，再清除会话、标签、草稿和队列。项目及其文件保留在磁盘上。

## 需求的工作空间

右键需求，打开「工作空间配置」查看关联项目和 Git 分支。任务默认继承需求项目，新建任务时可以指定其中一个项目。已配置 Git 开发方式的需求继续使用创建时绑定的项目和分支。

| 开发方式 | 目录和分支 | 完成时 |
| --- | --- | --- |
| 默认分支 | 在项目原目录切到项目的默认分支 | 直接在默认分支开发 |
| 独立分支 | 在项目原目录从默认分支创建并切换到需求分支 | 可保留分支。启用自动合并后，全部开发任务验收、流程归档且会话空闲时尝试合并。自动交付会在归档时提交本需求的方案、交接文件与已验收改动 |
| 独立 Worktree | 从默认分支创建需求分支与独立工作树，原项目目录继续使用原分支 | 自动交付在归档时仅提交独立工作树内本需求的成果；在工作空间配置中选择保留分支或手动合并已提交的改动 |

侧栏底部显示当前项目与分支。分支与需求配置不符时，可以在「工作空间配置」切回需求分支。自动合并发生冲突时，配置中会显示冲突文件，并提供创建冲突处理任务的入口。

## 设置和恢复

从侧栏底部的齿轮或 Ctrl / ⌘ + 逗号打开设置。各选项与生效范围见[设置与扩展](../settings.md)。Skill 与 MCP 设置由所有项目共享。手动配置从保存后的下一次 Agent 请求生效，Skill 仓库内容在后台同步后生效。侧栏底部的「运行」计数可打开队列，查看运行与等待原因。

拖动侧边栏或对话栏的右边缘可调整宽度。聚焦分隔线后，左右方向键微调，Home 和 End 跳至允许的最窄和最宽。纯对话页面的对话栏填满侧栏右侧。窗口缩窄时，分栏会临时收窄以保留编辑空间。窗口变宽或重启后会在可用空间内恢复已保存的宽度。

在「设置 → 常规」选择主工作目录，保存后重启会迁移工作区数据、方案、会话与设置。新建工作树存放在主工作目录的 `worktrees` 子目录，已有工作树继续使用原路径。重启可恢复会话选择、文件标签及草稿，存储细节见[持久化](../architecture/persistence.md)。

## 实现入口

| 用户行为 | 入口 | 状态权威 |
| --- | --- | --- |
| 开始或删除独立会话 | [Navigation](../../src/ui/Navigation.tsx)、[DeleteChat](../../src/ui/DeleteChat.tsx) | `Workspace.chats` 保存独立会话及其项目范围、标签和草稿 |
| 讨论中关联项目 | [conversationTools](../../src/ui/conversationTools.ts)、[sessionActions](../../src/ui/sessionActions.ts) | 工具用本轮项目编号更新原会话的项目范围，并在会话中记录结果 |
| 添加项目、确认或取消 | [ProjectDialog](../../src/ui/ProjectDialog.tsx)、[main](../../src/main.tsx) | [Projects](../../native/src/repository.rs) 管理目录授权。`Workspace.projects` 保存前端目录及显示名，`useProjects` 加载 Git 路径、分支及 HEAD |
| 关联主项目、切会话或文件 | [ProjectLinks](../../src/ui/ProjectLinks.tsx)、[Navigation](../../src/ui/Navigation.tsx) | [directories](../../src/domain/directories.ts) 解析请求范围，`requestScope` 提供需求项目，[taskRuns](../../src/domain/taskRuns.ts) 计算任务执行范围。`sessionEditor` 负责可见标签和草稿归属 |
| 使用工作树、合并或保留 | [NewRequest](../../src/ui/NewRequest.tsx)、[GitCompletion](../../src/ui/GitCompletion.tsx) → [gitFlow](../../src/platform/gitFlow.ts) | `Request.gitFlow` 记录工作树、分支和完成状态，[Rust Git 流程](../../native/src/git_flow.rs) 执行实际 Git 操作 |
| 更改存储目录或重启 | [Settings](../../src/ui/Settings.tsx) → [桌面存储](../../src-tauri/src/storage.rs) | SQLite 快照恢复任务、会话和编辑器。存储目录选择及迁移由桌面端管理，项目文件仍在其 Git 工作树 |

## 验证

- `npm run verify -- workspace` 运行类型检查和项目、会话与恢复相关单测。
- `npm run test:windows -- -ProjectsOnly` 在隔离桌面检查目录选择、Git 项目预览、SQLite、存储迁移和重启。会话的项目作用域、删除和草稿恢复可在[隔离桌面实例](../isolated.md)操作核对。
