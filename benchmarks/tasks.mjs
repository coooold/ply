export const tasks = {
  E01: {
    title: '保存冲突',
    request: '打开项目文件并留下本地修改。文件在外部更新后，保存应提示冲突，磁盘保留外部内容，编辑器继续保留当前草稿。',
    file: 'src/ui/Editor.tsx',
    original: 'expected:source.text,head:source.head',
    broken: 'expected:(await readFile(tab.root,tab.path)).text,head:source.head',
    check: ['benchmarks/ui.mjs', 'E01'],
    failure: /E01.*外部文件内容/u,
    build: true
  },
  E02: {
    title: '文件树键盘交互',
    request: '文件树的方向键应能展开文件夹、聚焦子项、从文件返回父文件夹，并在折叠目录时保留已打开的文件。',
    file: 'src/ui/ProjectFiles.tsx',
    original: "const parent=target.closest('.ide-children')?.previousElementSibling",
    broken: "const parent=target.closest('.ide-children')?.nextElementSibling",
    check: ['benchmarks/ui.mjs', 'E02'],
    failure: /E02.*父文件夹/u,
    build: true
  },
  E03: {
    title: '需求节点顺序',
    request: '需求只允许当前流程节点执行写入和推进。未来节点试图提前推进时，保留当前节点和已有产物。正常节点仍应能按顺序推进。',
    file: 'src/domain/requestFlow.ts',
    original: "        if(!query&&flow.current!==selectedNode)throw Error('只能推进当前流程节点')\n",
    broken: '',
    check: ['--experimental-strip-types', '--test', 'tests/request-flow.test.mjs'],
    failure: /Missing expected exception/u
  },
  E04: {
    title: '重启恢复草稿',
    request: '在当前需求任务中编辑文件并输入未发送消息。重新加载工作区后，仍应选中原任务和文件，并恢复两份草稿。',
    file: 'src/platform/persistence.ts',
    original: '  const workspace=upgrade(w)\n',
    broken: "  const workspace=upgrade(w)\n  for(const request of workspace.requests)for(const task of request.tasks)task.talk.draft=''\n",
    check: ['benchmarks/ui.mjs', 'E04'],
    failure: /重新启动后继续检查订单筛选/u,
    build: true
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
    request: '同一项目的两个需求同时生成方案时保留各自文件。若正在更新的需求在写盘期间被暂停，应恢复该次写入，并保留已有人工编辑和当前节点。',
    file: 'src/application/planActions.ts',
    original: [
      '    for(const {root,path,before,saved} of written.reverse()){',
      '      try{await writePlan(r,root,path,before,saved)}',
      "      catch(rollback){throw Error(String(error)+'\\n方案文件恢复失败 · '+String(rollback))}",
      '    }',
      ''
    ].join('\n'),
    broken: '',
    check: ['tests/parallel-plans.mjs'],
    failure: /AssertionError[\s\S]*修订的产品目标[\s\S]*人工补充/u,
    build: true
  },
  E07: {
    title: '紧凑窗口布局',
    request: '在 980 × 620 和 1280 × 800 下，工作区、文件树、编辑器及发送设置均能在各自面板内显示，编辑与发送操作保持可达。',
    file: 'src/projects.css',
    original: 'grid-template-columns:clamp(156px,14vw,214px) minmax(0,1fr)',
    broken: 'grid-template-columns:1040px minmax(0,1fr)',
    check: ['benchmarks/ui.mjs', 'E07'],
    failure: /E07.*文件树/u,
    build: true
  }
}
