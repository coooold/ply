# SkillHub 客户端辅助包

此包保留历史包名，仅提供 SkillHub 快照读取和 Agent 上下文格式化，不含技能正文。
默认内容源为 [ply-skills](https://git.xiaojukeji.com/fangming/ply-skills)，用户可在技能设置中修改。

桌面应用在启动时后台检查源的默认分支，也可以手动检查更新。开发和构建时不拉取技能，
也不会读取维护者的本地仓库 checkout。应用只读取
`skills/<id>/SKILL.md`，不执行仓库脚本。网络、身份验证或读取失败时继续使用同一来源
上次成功的快照；不同来源不混用。没有有效快照仍可启动应用和使用 Agent。
请只设置可信仓库：Codex 和 Claude Code 会按当前任务收到这些文本作为参考，
不会因此获得新的权限。不会向 CLI 安装技能或更改 hook 信任设置。
发送给 Agent 的整份技能参考（含标题）限 24 KiB。

本机工作台后台任务、ACP 和 ply 管理的 TUI 使用同一来源。
独立运行的 workspace server 不会使用桌面 Git 身份或自行拉取 SkillHub。
保留旧 ACP 隐藏标记，避免把历史技能说明显示为用户发言。
