import { assertScope } from '../../../api/plugins/handler-support';
import { developmentPlanSchema } from '../../../api/plugins/schemas';
import { documentHandler, markdownListBlock } from '../_shared/document-handler';

export const developmentPlanHandler = documentHandler({
  kind: 'development.plan',
  title: '开发计划',
  output: 'plan',
  form: developmentPlanSchema,
  markdownFromFields: ({ milestones }) =>
    [
      '# 开发计划',
      ...milestones.flatMap((milestone) => [
        `## ${milestone.id} · ${milestone.title}`,
        milestone.goal,
        markdownListBlock('验收条件', milestone.acceptance, 3),
        ...milestone.tasks.map((task) =>
          markdownListBlock(
            '任务 ' + task.id,
            [
              '仓库：' + task.repositoryId,
              '目标：' + task.goal,
              ...(task.modulePaths.length ? ['模块范围：' + task.modulePaths.join('、')] : []),
              ...(task.dependencies?.length
                ? [
                    '前置依赖：' +
                      task.dependencies.map(({ taskId, gate }) => `${taskId} (${gate})`).join('、'),
                  ]
                : []),
              ...(task.consumes?.length ? ['依赖提交：' + task.consumes.join('、')] : []),
              ...(task.consumesInterfaces ? ['基于接口约定开发'] : []),
            ],
            3
          )
        ),
      ]),
    ].join('\n\n'),
  prepare(ctx, _host, body) {
    assertScope(
      ctx,
      body.milestones.flatMap((milestone) => milestone.tasks.map((task) => task.repositoryId))
    );
    return [];
  },
});
