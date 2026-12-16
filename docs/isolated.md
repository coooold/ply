# Ply 隔离开发和原生验收

## 用正式版开发 Ply

在正式版中打开 Ply 源码项目。进入实际修改代码的工作树，准备好 Node.js 24、Git、Rust 和 Tauri 平台构建依赖，首次运行 `npm ci`，再运行 `npm run desktop`。保留正式版窗口，在橙色图标的「Ply · 测试」窗口验收改动，回到正式版继续修改。前端改动自动刷新，原生改动由 Tauri 重新编译。关闭测试窗口不会退出正式版。

| 入口 | 默认主工作目录 | 用途 |
| --- | --- | --- |
| 正式应用 Ply（蓝色） | `~/ply` | 日常使用；已有自定义目录和旧版迁移规则不变 |
| `npm run desktop`（橙色） | `~/ply-test` | 固定测试环境，重启保留测试会话和设置 |
| `npm run dev:isolated -- --name editor`（橙色） | `.cache/isolated/dev-editor/data` | 按工作树、实例名并行验收，附带 Git 测试项目 |

这里的 `~` 表示用户主目录。各环境独立保存数据库、主目录配置及托管工作树，不会复制已添加的 Git 项目。如果两边手动打开同一份源码，改动仍会写入同一目录。测试文件写入或 Git 操作时，可使用下面的独立测试项目。

## 并行验收

```shell
npm run dev:isolated
npm run dev:isolated -- --name editor
```

日常直接复用默认实例。在同一个工作树中再次执行同名命令，会核验开发服务器并打印已有地址，不再启动第二个 Tauri 或 Cargo。修改前端源码或 index.html 后，开发页在重新构建成功时自动刷新；原生变更仍由 Tauri 处理。

应用标题包含实例名。启动日志会输出应用 ID、前端地址、数据目录和测试项目路径。前端每次启动由系统分配回环端口，同一个地址传给 esbuild 和 Tauri。实例 ID 由工作树路径和实例名生成，默认实例名为 `default`。可用不同的实例名或工作树并行开发。首次编译会填充实例的 Rust 构建缓存。

在应用内使用「添加本地项目」，选择日志中的 `project` 路径。它是独立的 Git 仓库，包含可用 `node --test` 验证的示例。关闭窗口或在启动进程里按 Ctrl+C 即可结束实例。同一工作树用同一实例名重开会保留项目、数据库和工作树。若被强制结束，确认实例已停止后可删除 `running.lock` 再启动。需要全新测试数据时换一个实例名。

| 路径（相对于 `.cache/isolated/dev-<name>/`） | 内容 |
| --- | --- |
| `data/` | SQLite、存储目录配置、托管工作树、语言工具 |
| `webview/` | Windows 和 Linux 的 WebView 数据 |
| `project/` | Git 测试项目 |
| `dist/`、`target/` | 前端和 Rust 构建产物 |
| `tauri.dev.json` | 本次启动使用的 Tauri 配置 |

macOS 14 及以上使用由实例 ID 派生的 WKWebView 数据配置。隔离实例仍通过正常界面操作项目，验收时选择提供的测试仓库。

## Windows 原生验收

在 Windows 交互桌面上运行以下命令，以 WebView2、原生目录选择器、Git 和 SQLite 验证项目流程。

```powershell
npm run test:windows -- -ProjectsOnly
```

项目模式使用独立应用 ID 和临时 Git 项目，验证取消添加、打开与预览 Git 项目、拒绝普通文件夹、重启恢复，以及更改存储目录后的项目恢复。项目模式无需登录模型 CLI，不消耗模型额度。构建使用 `.cache/isolated/smoke-target/`，本次测试的前端产物和可执行文件保存在 `.cache/isolated/app.ply.smoke*/`。日志的 `Launching isolated` 行包含实例 ID 和临时项目路径。
