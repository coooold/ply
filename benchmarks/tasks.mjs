export const tasks = {
  E03: {
    title: '需求节点顺序',
    request: '需求只允许当前流程节点执行写入和推进。未来节点试图提前推进时，保留当前节点和已有产物。正常节点仍应能按顺序推进。',
    file: 'src/domain/requestFlow.ts',
    original: "        if(!query&&flowOf(target).current!==selectedNode)throw new LocalizedError('chat.flow.currentOnly')\n",
    broken: '',
    check: ['--experimental-strip-types', '--test', 'tests/request-flow.test.mjs'],
    failure: /Missing expected exception/u
  },
  E05: {
    title: '大量文件搜索性能',
    request: '同一搜索条件下分 20 批加入 5,000 个文件。保留正确的总结果、排行和分页上限，避免已完成批次的重复扫描。',
    file: 'src/domain/searchContent.ts',
    original: '    for(const file of message.files??[])this.add(file)\n',
    broken: "    if(message.files?.length)this.previous=''\n    for(const file of message.files??[])this.add(file)\n",
    check: ['--experimental-strip-types', 'benchmarks/search.mjs'],
    failure: /E05.*重复扫描/u
  },
  E06: {
    title: '并发方案更新',
    request: '同一项目的两个需求同时保存方案时保留各自文件。暂停不撤销已经写盘的结果，但迟到的回复不能推进节点。恢复后读取已保存的方案继续。',
    file: 'src/domain/requestFlow.ts',
    original: "    if(r.paused)throw new LocalizedError('chat.flow.paused')\n",
    broken: '',
    check: ['--experimental-strip-types', 'benchmarks/parallel-plans.mjs'],
    failure: /E06 暂停期间不能推进节点/u
  }
}
