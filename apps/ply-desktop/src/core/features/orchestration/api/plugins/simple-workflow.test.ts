import { describe, expect, it } from 'vitest';
import { createBuiltinRegistry, createDefaultTemplate } from './builtins';
import { lockTemplate, validateInitialTemplate } from './graph';
import { bindSimpleWorkflow, createSimpleTemplate } from './simple-workflow';

describe('简化流程模板', () => {
  const registry = createBuiltinRegistry();

  it('将开发节点绑定到各仓库，测试必须等全部开发签收', () => {
    const template = createSimpleTemplate();
    validateInitialTemplate(registry, template);
    const scenario = { kind: 'test.plan', schemaVersion: 1, id: 'manual', revision: '1' };
    const graph = lockTemplate(
      registry,
      bindSimpleWorkflow(
        template,
        [{ repositoryId: 'api', modules: ['src/server'] }, { repositoryId: 'web' }],
        '更新说明',
        scenario
      ),
      ['api', 'web']
    );
    const [api, web, test, archive] = graph.nodes;
    expect(api).toMatchObject({
      scope: { repositoryId: 'api' },
      config: { goal: '更新说明', modulePaths: ['src/server'] },
    });
    expect(web).toMatchObject({ scope: { repositoryId: 'web' } });
    expect(test.deps).toEqual([api, web].map(({ id }) => ({ nodeId: id, gate: 'accepted' })));
    expect(archive.inputs.scenarios).toEqual([{ kind: 'artifact', ref: scenario }]);
    expect(archive.deps).toEqual([{ nodeId: test.id, gate: 'accepted' }]);
  });

  it('拒绝移除测试签收条件', () => {
    const template = createSimpleTemplate();
    template.nodes[2].deps = [];
    expect(() => validateInitialTemplate(registry, template)).toThrow('测试签收');
  });

  it.each(['ply.repo-task', 'ply.manual-acceptance'])(
    '拒绝把简化插件 %s 锁进完整版模板',
    (type) => {
      const template = createDefaultTemplate();
      template.developmentPlugins = { ...template.developmentPlugins, [type]: '2.0.0' };
      expect(() => validateInitialTemplate(registry, template)).toThrow('完整流程不能使用');
    }
  );
});
