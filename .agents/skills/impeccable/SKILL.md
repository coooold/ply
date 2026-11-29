---
name: impeccable
description: 使用 Impeccable 的离线指南打磨 ply 现有桌面 UI。适用于界面走查、发布前视觉打磨，以及排版、对齐、间距、状态、主题一致性和键盘可访问性问题。不用于未经请求的整体重设计。
metadata:
  upstream-version: "4.12.0"
---

# Impeccable：ply 离线打磨版

这是项目对上游技能的文档版适配，只使用本地指南，不包含上游启动器、运行时、自动检测或浏览器注入。不要执行参考文档中的 Impeccable 命令，也不要下载其运行时、安装钩子或修改配置。

1. 先读仓库根目录的 `AGENTS.md` 和 `agents/conventions/ui-styling.md`。以 VS Code 工作台为参照，遵守 ply 既有布局、导航、组件和主题 token。没有用户明确要求或同意，不新增折叠、可见边框线或分隔线。
2. 读 [polish](reference/polish.md) 做打磨；需要工作台信息密度和交互层级参考时读 [Operate 模式](reference/operate.md)。修改 UI 前读 [质量底线](reference/craft-floor.md)，仅采用适用于 ply 且不与项目规则冲突的条目。
3. 用项目现有 Electron、Storybook 或浏览器测试走查真实路径。优先修复阻断操作、焦点和状态问题，再处理间距、排版和对齐。核对明暗主题、窗口尺寸、键盘焦点和长内容；不能运行时，明确说明未验证项。
4. 只改请求范围内的内容，最后检查 diff，去掉意外的视觉与交互变化。
