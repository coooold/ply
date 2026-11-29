import { assertScope, binding, read } from '../../../api/plugins/handler-support';
import { requirementBriefSchema, requirementDocumentSchema } from '../../../api/plugins/schemas';
import { documentHandler } from '../_shared/document-handler';

export const requirementsHandler = documentHandler({
  kind: 'requirement.doc',
  title: '需求文档',
  output: 'document',
  form: requirementDocumentSchema,
  async beforeDraft(ctx, host) {
    const brief = await read(host, binding(ctx, 'brief'), requirementBriefSchema);
    assertScope(
      ctx,
      brief.repositories.map((repo) => repo.repositoryId)
    );
  },
  prepare: (_ctx, _host, body) => body.questions,
});
