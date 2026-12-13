# 编辑器

从项目文件树、设计节点、任务或全局搜索进入文件。需求中的节点和任务共享该需求的标签与草稿，独立会话有自己的编辑器。Markdown 默认打开可视编辑模式，可切换源码。双击 Shift 打开全局搜索，Esc 关闭。

| 用户行为 | 入口 | 状态权威 |
| --- | --- | --- |
| 打开、切换、关闭或恢复标签 | [Editor](../../src/ui/Editor.tsx)、[ProjectFiles](../../src/ui/ProjectFiles.tsx) → [sessionEditor](../../src/domain/sessionEditor.ts) | `Workspace`、`Request` 或 `SoloChat` 上的 `EditorState`。`sameDocument` 按项目根与规范化路径识别本地文件，Git Diff 标签有独立标识 |
| 编辑、保存、发生外部修改 | [Editor](../../src/ui/Editor.tsx)、[CodeEditor](../../src/ui/CodeEditor.tsx)、[MarkdownEditor](../../src/ui/MarkdownEditor.tsx) | `EditorTab.draft` 与 `original` 持有编辑缓冲及读取基线。[项目写入](../architecture/desktop-ipc.md)使用预期内容及 Git 版本核对磁盘。方案经过[方案同步](../decisions/plan-synchronization.md) |
| 搜索与定位文件或符号 | [main](../../src/main.tsx) 快捷键 → [GlobalSearch](../../src/ui/GlobalSearch.tsx) → [useSearch](../../src/ui/useSearch.ts)、[searchWorker](../../src/searchWorker.ts) | 文件范围来自工作区及已挂载项目。当前编辑缓冲可以参与内容搜索，结果使用 `openDocument` 跳转 |
| 检查 Git 文件差异和任务变更 | [Editor](../../src/ui/Editor.tsx) 文件差异、[TaskChanges](../../src/ui/TaskChanges.tsx) 任务差异 | 文件差异读取 Git 或编辑基线。任务差异以任务捕获的变更和版本记录为依据 |

项目文件的标签草稿和人工接管的任务草稿分别保存在编辑器与任务字段。接管及交还的版本规则见[需求与任务](requirements.md)。

## Markdown 写作

`.md` 和 `.markdown` 文件默认打开所见即所得模式。文件栏的编辑和代码图标用于切换模式，两个视图共享同一份草稿。

- 在空白段落输入 `/` 或 `／`，按方向键选择，回车插入。可直接输入 `/表格`、`/mermaid` 或 `/code` 筛选。按 Esc 保留输入的文字。
- 选中文字按 Ctrl+K 设置链接，在已有链接上按同一快捷键可以修改或移除链接。
- 从电子表格复制多列数据，粘到正文可创建表格，粘到单元格则从该位置填入。选中单元格后，工具栏可增删行列或设置整列对齐。窄窗口下可以从“更多格式”中找到折叠的操作。
- 新建 Mermaid 图表会选中示例源码，可直接输入替换。按 Ctrl+Enter 回到正文。图表支持放大查看，语法错误时保留上次成功渲染的预览。
- 按 Ctrl+F 在文档中查找，Enter 和 Shift+Enter 跳到下一处和上一处。展开替换可逐处或一次替换全部，Ctrl+Z 可撤销整次替换。

macOS 使用 ⌘ 代替 Ctrl。

## 验证

- `npm run verify -- editor` 覆盖文件树、键盘、标签、Markdown、搜索及布局。
- `npm run scenario -- save-conflict` 检查外部修改、冲突提示、磁盘内容和草稿。`npm run scenario -- save-conflict --hold` 可在场景结束后手工检查窗口。
- `npm run scenario -- editor-unsaved` 和 `npm run scenario -- workspace-restore` 检查放弃编辑、重新加载、标签及草稿恢复。布局断言见 [layout.mjs](../../tests/layout.mjs)。
