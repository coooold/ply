import type { z } from 'zod';
import { draftCheckpointSchema, finishDraft, startDraft } from '../../../api/plugins/authoring';
import { assertEvent, deliver, publish, read } from '../../../api/plugins/handler-support';
import {
  type AttemptContext,
  type Bindings,
  type GrantedHost,
  type NodeHandler,
  PluginError,
} from '../../../api/plugins/protocol';
import type { DraftKind } from '../../../api/plugins/schemas';

/** The draft/checkpoint loop is shared; each node owns what its document means. */
export function documentHandler<T>(options: {
  kind: DraftKind;
  title: string;
  output: string;
  form: z.ZodType<T>;
  beforeDraft?: (ctx: AttemptContext, host: GrantedHost) => Promise<void>;
  prepare?: (
    ctx: AttemptContext,
    host: GrantedHost,
    body: T,
    outputs: Bindings
  ) => Promise<string[]> | string[];
}): NodeHandler {
  const { kind, title, output, form, beforeDraft, prepare } = options;
  return {
    mode: 'resumable',
    validate: () => [],
    async run(ctx, host) {
      await beforeDraft?.(ctx, host);
      return startDraft(ctx, host, kind, title);
    },
    async resume(ctx, checkpoint, event, host) {
      const { formId, jobId } = await read(host, checkpoint, draftCheckpointSchema);
      if (jobId) return finishDraft(host, event, jobId, kind, title, form);
      if (formId !== kind) throw new PluginError('STALE_ATTEMPT', '表单类型与节点不匹配');
      assertEvent(event, 'form', formId);
      const body = form.parse(event.value);
      const outputs: Bindings = {};
      const questions = (await prepare?.(ctx, host, body, outputs)) ?? [];
      const ref = await publish(host, 'document', kind, body);
      outputs[output] = [ref];
      return deliver(ctx, host, '已形成' + title, { outputs, questions });
    },
  };
}
