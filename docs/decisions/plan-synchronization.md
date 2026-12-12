# 方案同步

当前实现允许通过编辑器、节点工具和项目恢复更新同一份产品或技术方案。关联主项目时，磁盘路径为 `.ply2/requirements/<需求 ID>/{product,technical}.md`。设计任务的 `Source` 保存当前方案及比较基线，`Task.rev` 记录任务版本。

## 决策

- [planFiles.ts](../../src/domain/planFiles.ts) 解析方案身份及稳定目录。[planChanges.ts](../../src/domain/planChanges.ts) 同步任务和现有文档副本的文本与基线，并调用领域失效逻辑。同一文本重复提交保留原版本。
- 入口仍持有各自的校验。编辑器检查草稿原文和失效范围，`write_plan` 检查节点、人工编辑及验收修订状态，恢复比较当前方案与磁盘读回的快照。
- [planActions.ts](../../src/application/planActions.ts) 以需求为单位串行化保存与恢复，在异步项目读写前后重新检查作用域。节点的完整调用先在副本上预演，写盘成功且回复仍有效时才提交工作区和推进节点。失效后按已写入的版本尝试恢复旧文本，条件写入保护其间出现的其他磁盘改动。恢复失败会显式报告。
- [planStorage.ts](../../src/platform/planStorage.ts) 和 [repository.rs](../../native/src/repository.rs) 保持磁盘协议，校验分支、HEAD 和预期文本。[持久化说明](../architecture/persistence.md)记录工作区快照的保存机制。

## 验证

`npm run verify -- ui/parallel-plans` 覆盖相同项目下的需求隔离、人工和节点写入、失败后暂停与恢复、磁盘冲突及重载草稿。[领域测试](../../tests/flow-deliverables.test.mjs) 核对旧文档别名同步、版本失效、重复保存和防止覆盖分歧内容。
