import { assertScope, binding, read } from '../../../api/plugins/handler-support';
import { requirementBriefSchema, requirementDocumentSchema } from '../../../api/plugins/schemas';
import { documentHandler, markdownListBlock } from '../_shared/document-handler';

export const requirementsHandler = documentHandler({
  kind: 'requirement.doc',
  title: '需求文档',
  output: 'document',
  form: requirementDocumentSchema,
  markdownFromFields: ({ title, goals, successCriteria, outOfScope, questions }) =>
    [
      '# ' + title,
      markdownListBlock('目标', goals),
      markdownListBlock('验收标准', successCriteria),
      markdownListBlock('边界与非目标', outOfScope),
      markdownListBlock('待确认问题', questions),
    ]
      .filter(Boolean)
      .join('\n\n'),
  async beforeDraft(ctx, host) {
    const brief = await read(host, binding(ctx, 'brief'), requirementBriefSchema);
    assertScope(
      ctx,
      brief.repositories.map((repo) => repo.repositoryId)
    );
  },
  prepare: (_ctx, _host, body) => body.questions,
});
