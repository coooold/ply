import { assertScope, publish } from '../../../api/plugins/handler-support';
import { PluginError } from '../../../api/plugins/protocol';
import { technicalDocumentSchema } from '../../../api/plugins/schemas';
import { documentHandler } from '../_shared/document-handler';

export const technicalDesignHandler = documentHandler({
  kind: 'technical.doc',
  title: '技术方案',
  output: 'document',
  form: technicalDocumentSchema,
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
