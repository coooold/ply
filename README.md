# ply

ply 是一款开源桌面应用，可在本机的独立 Git 工作树中并行运行 Claude Code、Codex、OpenCode 等编程智能体，支持 macOS、Windows 和 Linux。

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

`make build` 默认生成当前 Mac 架构的 DMG（Apple Silicon 为 `arm64`，Intel 为
`x64`），使用临时签名，不公证、不上传、不发布。也可用 `make build ARCH=arm64`
或 `make build ARCH=x64` 指定目标架构；跨架构构建无法在本机执行打包后的运行验证。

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

## 项目配置

可在项目设置中编辑并共享仓库根目录下的 `.emdash.json`。该文件可随代码提交，供团队共享工作树创建后的初始化脚本等配置。

## 智能体

应用会检测本机已安装的智能体命令行工具，并沿用现有配置。若服务商要求认证，请通过对应的命令行工具完成配置。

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
