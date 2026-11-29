import { assertScope } from '../../../api/plugins/handler-support';
import { PluginError } from '../../../api/plugins/protocol';
import { testPlanSchema } from '../../../api/plugins/schemas';
import { documentHandler } from '../_shared/document-handler';

export const testDesignHandler = documentHandler({
  kind: 'test.plan',
  title: '测试方案',
  output: 'plan',
  form: testPlanSchema,
  prepare(ctx, _host, body) {
    if (new Set(body.scenarios.map(({ id }) => id)).size !== body.scenarios.length) {
      throw new PluginError('INVALID_DOCUMENT', '测试场景 ID 不能重复');
    }
    for (const scenario of body.scenarios) {
      assertScope(ctx, scenario.repositoryIds);
      const cardinality = new Set(scenario.repositoryIds).size;
      if (
        cardinality !== scenario.repositoryIds.length ||
        (scenario.scope === 'repository' ? cardinality !== 1 : cardinality < 2)
      ) {
        throw new PluginError('INVALID_DOCUMENT', '测试场景与仓库范围不匹配：' + scenario.id);
      }
    }
    return [];
  },
});
