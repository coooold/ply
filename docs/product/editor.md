# 编辑器

## 编辑器主题

在[设置 → 编辑器](../settings.md#编辑器主题)切换深色和浅色。代码、Markdown 源码、Markdown 所见即所得和设置示例即时预览。保存后由 `Workspace.settings.editorTheme` 持有偏好，旧工作区默认深色。预览值随设置窗口关闭而清除。CodeMirror 通过 `Compartment` 就地换色，Markdown 使用局部样式，切换时保留草稿、选区、撤销历史和读写状态。

### 共享配色接入

[主题目录](../../src/domain/editorThemes.ts)定义显示顺序、主题 ID 和深浅属性。`Workspace.settings.editorTheme` 保存 ID，工作区加载时通过 `resolveEditorTheme` 解析。缺失或未知值使用 `dark`。

[共享配色表](../../src/ui/editor-theme.css)按 ID 列出完整的变量和值。设置示例、源码编辑区和文件 Markdown 编辑区各自在容器上设置 `data-editor-theme={editorTheme}`，子元素按需继承变量。设置对话框、工作台、差异视图和技能编辑器沿用各自的配色。

| 变量 | 用途 |
| --- | --- |
| `--editor-color-scheme` | 编辑器容器的原生控件深浅模式，用于局部 `color-scheme`。 |
| `--code-editor-*` | 源码和设置示例的背景、正文、行号和分隔线。也包含光标、选区、搜索命中、补全和导航等状态配色。 |
| `--code-token-*` | 设置示例和源码共用的关键字、字符串、数字、类型、注释和函数配色。 |
| `--md-*` | 所见即所得 Markdown 的正文、标题、链接、代码块、工具栏、选区和查找配色。 |

源码编辑器用目录中的 `dark` 属性选择 CodeMirror 深浅基底，保留现有 `Compartment` 更新路径。组件在原有容器上更新主题属性，并保留编辑器实例和文件标识。

## 打开文件和管理标签

- 在项目文件树单击文件，或双击 Shift 打开全局搜索。搜索可按文件、类与类型、符号、文本、需求与会话、操作筛选。在文件类别中，路径末尾可加 `:行:列` 定位。内容搜索可以匹配尚未保存的编辑缓冲。按 Esc 关闭搜索。
- 在项目或文件夹右键菜单可以新建文件和文件夹。用文件树顶部的「定位当前文件」展开路径并滚动到当前文件。对话打开时，可将文件或源码选区添加到当前对话。
- 同一需求的流程节点和任务共享文件标签、活动文件及编辑草稿，每个对话各自保留消息草稿。独立会话有自己的文件标签和草稿。同名文件按项目根目录和相对路径区分。移除关联会隐藏对应文件标签，重新关联可恢复尚存的草稿。

## 编辑、保存和查看差异

- 产品方案和技术方案编辑后直接更新正文并自动写入关联项目，不保留草稿。已验收内容修订仍需确认影响。
- 普通项目文件用 Ctrl+S（macOS 为 ⌘S）保存。Agent 正在使用该项目目录时，编辑区进入只读状态。保存时核对读取基线、Git HEAD 和分支，遇到冲突保留磁盘文件和编辑草稿。关闭未保存的文件时，可继续编辑或放弃草稿。
- 工具栏的「查看差异」有草稿时显示未保存改动，无草稿时比较当前内容与文件基线。文件树显示 Git 状态，右键「查看 Git 差异」打开单独的 HEAD → 工作区标签。任务「变更」按任务记录展示文件、执行轮次、评论与提交，入口见[需求与任务](requirements.md)。
- 源码编辑器可用右键菜单查找和替换、转到行、补全和导航。F12 或 Ctrl / ⌘ + 单击转到定义，Alt + ← / → 在跳转位置间前后移动。语言服务器可在「设置 → LSP 语言支持」检测和安装。

文件树列出 Git 已跟踪及未忽略的未跟踪文件，路径列表上限为 4,000 条。全局搜索每个项目最多枚举 20,000 个候选项。编辑器支持 256 KiB 以内的 UTF-8 普通文本文件。详见[搜索与定位](../guide.md#全局搜索)。

## 实现入口

| 用户行为 | 入口 | 状态权威 |
| --- | --- | --- |
| 打开、切换、关闭或恢复标签 | [Editor](../../src/ui/Editor.tsx)、[ProjectFiles](../../src/ui/ProjectFiles.tsx) → [sessionEditor](../../src/domain/sessionEditor.ts) | `Workspace`、`Request` 或 `SoloChat` 上的 `EditorState`。`sameDocument` 按项目根与规范化路径识别本地文件，Git Diff 标签有独立标识 |
| 编辑、保存、发生外部修改 | [Editor](../../src/ui/Editor.tsx)、[CodeEditor](../../src/ui/CodeEditor.tsx)、[MarkdownEditor](../../src/ui/MarkdownEditor.tsx) | `EditorTab.draft` 与 `original` 持有编辑缓冲及读取基线。[项目写入](../architecture/desktop-ipc.md)使用预期内容及 Git 版本核对磁盘。方案经过[方案同步](../decisions/plan-synchronization.md) |
| 搜索与定位文件或符号 | [main](../../src/main.tsx) 快捷键 → [GlobalSearch](../../src/ui/GlobalSearch.tsx) → [useSearch](../../src/ui/useSearch.ts)、[searchWorker](../../src/searchWorker.ts) | 首页可搜索已添加的项目，进入会话后按关联项目和会话文件计算范围。文件结果使用 `openDocument` 跳转 |
| 检查 Git 文件差异和任务变更 | [Editor](../../src/ui/Editor.tsx) 文件差异、[TaskChanges](../../src/ui/TaskChanges.tsx) 任务差异 | 文件差异读取 Git 或编辑基线。任务差异以任务捕获的变更和版本记录为依据 |

## Markdown 写作

`.md` 和 `.markdown` 文件默认打开所见即所得模式。文件栏的编辑和代码图标用于切换模式，两个视图共享当前内容。

- 在空白段落输入 `/` 或 `／`，按方向键选择，回车插入。可直接输入 `/表格`、`/mermaid` 或 `/code` 筛选。按 Esc 保留输入的文字。
- 选中文字按 Ctrl+K 设置链接，在已有链接上按同一快捷键可以修改或移除链接。
- 从电子表格复制多列数据，粘到正文可创建表格，粘到单元格则从该位置填入。选中单元格后，工具栏可增删行列或设置整列对齐。窄窗口下可以从“更多格式”中找到折叠的操作。
- 新建 Mermaid 图表会选中示例源码，可直接输入替换。按 Ctrl+Enter 回到正文。图表支持放大查看，语法错误时保留上次成功渲染的预览。
- 按 Ctrl+F 在文档中查找，Enter 和 Shift+Enter 跳到下一处和上一处。展开替换可逐处或一次替换全部，Ctrl+Z 可撤销整次替换。

macOS 使用 ⌘ 代替 Ctrl。

## 验证

- `npm run verify -- editor` 运行类型检查及文档、编辑器状态、搜索和定位相关单测。
- `npm run test:windows -- -ProjectsOnly` 检查原生窗口中的浅色偏好保存和重启恢复。
- 在[隔离桌面实例](../isolated.md)核对窗口布局、主题预览、键盘操作、只读与草稿恢复。在外部修改文件后尝试保存，核对冲突提示、磁盘内容和编辑草稿。
