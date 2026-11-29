# 流程节点插件开发指引

流程节点负责决定“根据这些输入，下一步要产生什么”；工作台宿主负责“是否允许执行，如何读写数据、调度作业、记录交付、恢复与取消”。插件不是数据库扩展。用户在设置左侧选择「插件」，即可查看类型、版本并启停插件。流程节点的类型标记是 `workflow-node`（流程节点插件）；不要把 ACP provider、MCP server 或旧版需求记录误注册为这种插件。

## 从一个节点开始

以下路径相对于桌面应用的 [orchestration slice](../../apps/ply-desktop/src/core/features/orchestration/)：

1. 在 `plugins/builtin/<短名>/` 建立独立目录。`manifest.ts` 只放元数据：稳定 ID（例如 `ply.requirements`）、独立语义版本、协议号、名称、作用域、输入/输出端口、配置 schema、能力及是否需要负责人签收。目录名用于定位源文件，**设置和存档不以目录名或显示名称为键**。
2. 在本目录实现 `NodeHandler`，由 `index.ts` 将 manifest 和 handler 组装为 `NodePlugin`。简单的人工作业可参考 [旧模板兼容节点](../../apps/ply-desktop/src/core/features/orchestration/plugins/builtin/legacy/)：`run` 返回表单等待，`resume` 核对事件与检查点、校验输入、发布制品，再返回交付。仅真正通用的纯逻辑才放到 `_shared`，不要互相导入其他插件的实现。
3. 在 `api/plugins/builtin-catalog.ts` 登记 **manifest** 供设置读取；在 `api/plugins/builtins.ts` 登记 **插件入口** 供引擎解析。前者不应依赖 handler 或任何 Node API。目录、可见清单与注册器须一致。注册不会自动改变已有需求的流程图。
4. 为新节点定义可复用的数据契约。通用结构引用已注册的 `{kind, schemaVersion}`；仅该插件拥有的结构可以通过 `NodePlugin.schemas` 提供，kind 必须以 `<插件ID>.` 开头。端口明确 `one / optional / many` 和必要的最少数量。配置及制品是可校验的 JSON，不是数据库行或可变实体。
5. 如要在新流程中使用节点，再更新对应模板或计划展开规则。不要改写已锁定的流程、旧制品或历史签收来接入新节点。

## 能力契约：申请什么，才能调用什么

权威定义见 [协议](../../apps/ply-desktop/src/core/features/orchestration/api/plugins/protocol.ts)、[能力标识](../../apps/ply-desktop/src/core/features/orchestration/api/plugins/capabilities.ts) 和 [负载校验](../../apps/ply-desktop/src/core/features/orchestration/api/plugins/schemas.ts)。能力以 `{id, major}` 精确协商，不按节点名分配。manifest 应只声明所需能力；必需能力不满足则不能执行，可选能力不可用时要有明确的降级路径。

| 能力（当前均为主版本 1） | 插件侧用法与边界 |
| --- | --- |
| `artifact.read` | 用 `host.artifact?.read` 读取绑定输入或本次执行已发布的制品。引用含 kind、schemaVersion、id、revision；不要猜 ID、跨执行读取或取“最新”。 |
| `artifact.publish` | 用 `host.artifact?.publish` 按稳定操作键发布经过 schema 校验的值；得到新的制品引用，不能就地覆盖历史。 |
| `authoring.draft` | 请求文档草稿。可选：缺失时可退回人工表单；草稿不是最终签收。 |
| `repo.task` / `repo.integrate` | 请求宿主执行单仓开发或同仓整合，不传入任意进程、工作树路径或数据库句柄。 |
| `verification.run` / `delivery.inspect` | 对明确的候选与场景请求验证或交付核对；返回的作业句柄不是结果，须按事件继续。 |

作业统一通过 `host.jobs?.has(ref)` 探测，通过 `host.jobs.startOrGet(key, ref, request)` 启动或找回。使用能力常量而非随处拼写服务名。例如，可选草稿先检测 `host.jobs?.has(AUTHORING_DRAFT)`，否则直接返回人工表单。`handler-support.ts` 中已有读写、等待、交付等助手。**不要**新增通用 SQL、任意文件读写、任意命令执行或“按名字调用内部服务”的逃生口。

添加宿主能力时，从业务操作而非特定节点出发：先定义稳定 ID/major、输入与结果 schema、作用域和所需权限，再实现宿主适配器的范围校验、幂等、副作用、取消与恢复。请求和结果均须验证。插件只看授权后的接口和 JSON，不得导入宿主、数据库、Electron、文件系统、网络、Git 或进程实现。当前是经审核、随应用构建的可信源码；接口隔离和依赖测试**不是**执行不可信第三方 JavaScript 的安全沙箱。

## 生命周期、版本与开关

- `validate(config, inputs)` 无副作用；`mode: 'once'` 只能返回 delivered/failed，可恢复节点还可返回 waiting（checkpoint + job/form 请求）。持久状态只通过宿主返回值与制品引用表达，不寄存在模块全局变量里。
- 不修改上下文、输入、检查点或事件；遵守 `ctx.signal`，不要缓存这次调用的 host 供回调后使用。所有写入/作业使用可重放的操作键：同一执行的同一步重试使用同一 key、同一负载；不要每次随机生成 key。作业记录保留实际调用的能力 major，恢复时按原版本解析，旧记录按 v1 处理；同一操作键不可跨 major。作业结果、重复事件、过期事件、取消与崩溃后重入都要有测试。
- 严格区分插件版本、节点/锁定数据协议版本、源码 SDK 版本、能力 major、制品 schemaVersion。此次首次公开源码 SDK v1；旧内部 handler 的顶层 host 方法已迁入 artifact/jobs 分组，不影响既有流程锁定、检查点和制品格式。升级插件不改稳定 ID；保留仍被锁定的旧版本实现，通过精确的 ID + version 找回，绝不能自动以“最近版本”代替。破坏性结构变更另升 schemaVersion；更新新模板，不覆盖已发布版本。
- 开关按插件 **ID** 作用于所有版本。禁用不是卸载：保留模板、历史、作业和检查点，拒绝新的调用，不强停已经进入的调用。取消、历史查询与回退由宿主执行。再次启用后，已有工作流按原有调度和检查点继续；需要人工输入的步骤仍等待人工提交。独立目录支持分别维护和随构建升级，不提供在线安装或热替换。

## 提交前

从桌面应用目录执行 `pnpm exec vitest run --project node src/core/features/orchestration/api/plugins src/core/features/orchestration/node/engine` 与 `pnpm run typecheck`。涉及持久化或权限时补真实工作台/SQLite 路径；涉及设置时覆盖浏览器开关、失败反馈、实际调度和重启持久化。至少验证一个允许路径和一个拒绝路径，并验证禁用不会删除历史。评审中说明新增能力的权限边界、版本兼容性与已跑的检查。
