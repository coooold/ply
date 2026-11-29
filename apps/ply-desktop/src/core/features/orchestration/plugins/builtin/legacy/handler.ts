import { z } from 'zod';
import {
  assertEvent,
  deliver,
  publish,
  read,
  waitForm,
} from '../../../api/plugins/handler-support';
import type { NodeHandler } from '../../../api/plugins/protocol';
import { legacyRecordSchema } from '../../../api/plugins/schemas';

export const legacyHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],
  run: (_ctx, host) => waitForm(host, 'legacy', 'legacy.record', '记录旧模板节点的执行结果'),
  async resume(ctx, checkpoint, event, host) {
    const { formId } = await read(host, checkpoint, z.object({ formId: z.string() }));
    assertEvent(event, 'form', formId);
    const data = legacyRecordSchema.parse(event.value);
    const record = await publish(host, 'legacy-output', 'legacy.record', data);
    return deliver(ctx, host, '已保留旧模板执行记录（不补记签收）', {
      outputs: { record: [record] },
    });
  },
};
