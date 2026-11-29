# ply

ply 是一款面向 Apple Silicon Mac 的开源桌面应用，可在本机的独立 Git 工作树中并行运行 Codex 和 Claude Code。

<div align="center">

[发行版](https://github.com/coooold/ply/releases) · [下载源码（ZIP）](https://github.com/coooold/ply/archive/refs/heads/main2.zip) · [问题反馈](https://github.com/coooold/ply/issues) · [参与贡献](CONTRIBUTING.md)

</div>

![ply 简体中文项目与任务界面](docs/images/ply-desktop-zh.png)

## 当前分支的功能

- 无需登录即可打开本地项目、通过 URL 克隆仓库，以及查看和提交 Git 改动。应用内登录，以及 GitHub、GitLab、Linear、Jira、Plane、Trello 等仓库托管与议题平台集成已移除；克隆、拉取和推送使用本机 Git 凭据。
- 在独立的 Git 工作树和分支中并行运行多个智能体，可直接在应用内管理任务和终端。
- 开发任务、工作区和应用预览均在本机运行。SSH 远程开发与端口转发已移除。已有的 SSH 项目会显示为不可用，可手动移除本机记录。
- 首页、菜单、项目、任务、设置、编辑器、终端和聊天的主要界面采用简体中文。

## 安装

安装包发布后可在 [GitHub Releases](https://github.com/coooold/ply/releases) 下载。当前可 [下载 `main2` 源码（ZIP）](https://github.com/coooold/ply/archive/refs/heads/main2.zip)，或通过 Git 获取源码后自行构建。

### 从源码构建

在 Mac 上检出 `main2` 后，在仓库根目录运行以下命令。安装包生成在 `apps/ply-desktop/release/`。

```bash
pnpm install
make build
```

`make build` 在 Apple Silicon Mac 上生成 `arm64` DMG，使用临时签名，不公证、不上传、不发布。

Apple Silicon 上反复打包自测时，可以运行 `make fast-build`。它优先使用原生预编译件，
只有 SQLite 缺少预编译件时才编译并缓存，并用更快的压缩生成
`apps/ply-desktop/release-fast/ply-arm64.dmg`。DMG 可能更大，不生成更新包，
但仍检查包内语言服务、SQLite 和终端；普通构建和正式发布不变。

要从源码编译并替换本机的 ply，先退出 ply，再在仓库根目录执行：

```bash
make install
```

这会直接打包 `.app`（不生成 DMG），并替换 `/Applications/ply.app`，不会改动用户数据。
如果 ply 装在其他已有目录，例如 `~/Applications`，使用
`make install INSTALL_DIR="$HOME/Applications"`。

### 本地开发

首次运行先执行 `pnpm install`，随后在仓库根目录执行：

```bash
make dev
```

这会启动 Electron 应用并自动打开开发者工具，支持渲染页面热更新；不是独立浏览器网页。
在终端按 `Ctrl+C` 停止。执行 `make help` 查看命令说明。

### 自动发布

GitHub Actions 只构建 macOS Apple Silicon 安装包。安装请选择 `ply-arm64.dmg`。自动更新使用单独上传的 ZIP 和更新清单。DMG 和更新 ZIP 均须小于 200 MB。可在 `main2` 手动运行工作流并下载构建产物。[Package and release desktop](https://github.com/coooold/ply/actions/workflows/release-desktop.yml)

正式发行时，在 `main2` 提交 `apps/ply-desktop/package.json` 的版本改动，把提交和对应的 `vX.Y.Z` 标签推送到仓库。打包和体积检查通过后，工作流会发布 GitHub Release，并附带 `SHA256SUMS` 校验文件。

```bash
version=$(node -p "require('./apps/ply-desktop/package.json').version")
git push origin main2
git tag "v$version"
git push origin "v$version"
```

macOS 安装包使用临时签名，首次安装可能出现系统安全提示。

## 多项目需求工作台

在需求侧栏点「新增需求」，填写需求思路或粘贴完整的需求文档链接，再为每个参与的本地 Git 项目选择基线分支。独立的只读 Agent 会生成需求名称、目标简述和符合命名规范的集成分支名。先核对预览，确认后才会创建需求；返回修改或取消不会创建。公开且可匿名访问的文档链接可用于生成摘要；私有链接会原样保留，但建议粘贴正文以生成准确预览。新建完整流程后，工作台自动生成第一版需求 Markdown。打开详情可直接在排版后的正文中修改；停顿或离开编辑区会自动保存，无需点保存按钮。也可以在底部输入框告诉 Agent 要改哪里。遇到澄清问题，弹窗一次只问一题。选择合适的选项，或选「其他」补充自己的答案；答完后，整组答案会与最新正文一起交给 Agent。Agent 执行时正文只读，可实时查看修改、中断本轮；核对完整版本后点「开始验收」。失败时保留详情和已有草稿，通过弹窗前往「设置 → 常规 → 通用 Agent 任务」选择 Codex 或 Claude Code、模型和思考强度并测试，再回到原处重试。测试只发送一条固定的连通性指令，不使用需求正文。

同一条需求会显示在每个参与项目中；普通目录或尚无提交的仓库不能参与。需求锁定提交时的基线和全局模板版本，不会随分支移动或设置修改而变化。

从需求卡进入「工作流」查看文档、编辑计划、检查交付和签收。开发任务有各自的分支、工作树和 IDE 窗口；关闭窗口不会取消宿主作业。单仓提交、跨仓组合通过验证和负责人签收是三件不同的事。修订和回退保留旧报告与签收版本；工作树不安全时保留待清理。旧正式需求沿用原工作流，扫描发现的空树卡不会变成新需求。

**执行与恢复。** 新工作流的后台开发任务使用 Codex CLI，并在派工前确认其工作区权限模式；无法确认时不执行。已投递但结果不明的作业会暂停核对，不会自动重发。回退后，普通任务树若仍可被 IDE 或终端重开，会留作待清理；确认没有改动后可手动移除，再回工作流重新核对。历史会话提供有长度限制的脱敏文本快照。

**交付策略。** 独立分支交付保留各仓已签收版本；合入主干交付要求负责人按正常流程合入，工作台核对每个目标分支，必要时复验实际组合。工作台不会替你推送。归档后可以从工作流导出 Markdown 报告。

**自动验证。** 测试方案的自动场景使用基线提交中 `.ply/verification.json` 声明的入口。场景 ID 必须一致；跨仓场景只需在其中一个参与仓声明一次。例如：

```json
{
  "cancel-twice": {
    "executable": "/bin/bash",
    "args": ["tests/cancel-twice.sh"],
    "tools": ["/usr/bin/cmp"]
  }
}
```

命令在固定候选提交的临时副本内执行。`PLY_VERIFICATION_WORKTREES` 是「仓库 ID → 本轮检出目录」的 JSON 映射。需要的子进程必须列入 `tools`；验证不使用开发者的网络、工作目录或凭据。缺少对应入口不能算测试通过。

## 项目配置

点击项目页右上角的齿轮图标打开「项目设置」。在这里可以编辑并共享仓库根目录下的 `.emdash.json`。该文件可随代码提交，供团队共享工作树创建后的初始化脚本等配置。

## 智能体

应用仅支持 Codex 和 Claude Code，会检测本机已安装的命令行工具并沿用现有配置。新建任务、会话和设置默认智能体时，可直接点选。若服务商要求认证，请通过对应的命令行工具完成配置。

旧版本中用其他智能体创建的记录不会被删除，但不能继续启动原智能体。请新建 Codex 或 Claude Code 会话，或在旧自动化、编排配置中手动重新选择。

对于支持生命周期钩子的智能体，应用会在其用户配置中添加带标记的条目。这些钩子用于跟踪状态、发送通知和恢复会话，只在应用启动的会话中生效。

可在「设置 → 智能体」查看应用已检测到的工具和配置。

## 隐私

应用采用本地优先方式，将应用状态保存在本机的 SQLite 数据库中。代码和聊天内容不会发送到 ply 服务器。

智能体命令行工具可能会将代码、提示和上下文发送给各自的服务商。数据处理方式取决于所选的服务商。

此版本已移除应用的使用统计与遥测上报。

## 参与贡献

欢迎参与贡献。开发和测试流程见 [贡献指南](CONTRIBUTING.md)。遇到问题或有功能建议，可以 [提交议题](https://github.com/coooold/ply/issues)。

## 许可证

本项目采用 [Apache-2.0 许可证](LICENSE.md)。
