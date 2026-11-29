import { assertScope } from '../../../api/plugins/handler-support';
import { developmentPlanSchema } from '../../../api/plugins/schemas';
import { documentHandler } from '../_shared/document-handler';

export const developmentPlanHandler = documentHandler({
  kind: 'development.plan',
  title: '开发计划',
  output: 'plan',
  form: developmentPlanSchema,
  prepare(ctx, _host, body) {
    assertScope(
      ctx,
      body.milestones.flatMap((milestone) => milestone.tasks.map((task) => task.repositoryId))
    );
    return [];
  },
});
