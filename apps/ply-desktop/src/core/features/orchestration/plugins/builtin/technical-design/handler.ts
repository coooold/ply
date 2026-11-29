import { assertScope, publish } from '../../../api/plugins/handler-support';
import { PluginError } from '../../../api/plugins/protocol';
import { technicalDocumentSchema } from '../../../api/plugins/schemas';
import { documentHandler, markdownListBlock } from '../_shared/document-handler';

export const technicalDesignHandler = documentHandler({
  kind: 'technical.doc',
  title: '技术方案',
  output: 'document',
  form: technicalDocumentSchema,
  markdownFromFields: ({ summary, modules, interfaces, questions }) =>
    [
      '# 技术方案',
      '## 方案概述\n\n' + summary,
      markdownListBlock(
        '模块与改动',
        modules.map(
          ({ repositoryId, path, description }) => `${repositoryId}/${path}：${description}`
        )
      ),
      markdownListBlock(
        '接口约定',
        interfaces.map(({ id, title, contract }) => `${id} · ${title}：${contract}`)
      ),
      markdownListBlock('待确认问题', questions),
    ]
      .filter(Boolean)
      .join('\n\n'),
  async prepare(ctx, host, body, outputs) {
    assertScope(
      ctx,
      body.modules.map((item) => item.repositoryId)
    );
    if (new Set(body.interfaces.map(({ id }) => id)).size !== body.interfaces.length) {
      throw new PluginError('INVALID_DOCUMENT', '接口约定 ID 不能重复');
    }
    const interfaces = await publish(host, 'interfaces', 'technical.interfaces', {
      interfaces: body.interfaces,
    });
    outputs.interfaces = [interfaces];
    return body.questions;
  },
});
