import type { z } from 'zod';
import { draftCheckpointSchema, finishDraft, startDraft } from '../../../api/plugins/authoring';
import { assertEvent, deliver, publish, read } from '../../../api/plugins/handler-support';
import {
  type AttemptContext,
  type Bindings,
  type GrantedHost,
  type Json,
  type NodeHandler,
  PluginError,
} from '../../../api/plugins/protocol';
import {
  documentAuthoringConfigSchema,
  markdownDocumentSchema,
  type DraftKind,
} from '../../../api/plugins/schemas';

/** Format structured information without making claims not supported by the input. */
export function markdownListBlock(title: string, lines: readonly string[], level = 2): string {
  return lines.length > 0
    ? '#'.repeat(level) +
        ' ' +
        title +
        '\n\n' +
        lines.map((line) => '- ' + line.replaceAll('\n', '\n  ')).join('\n')
    : '';
}

/** The draft/checkpoint loop is shared; each node owns what its document means. */
export function documentHandler<T extends { markdown?: string }>(options: {
  kind: DraftKind;
  title: string;
  output: string;
  form: z.ZodType<T>;
  markdownFromFields: (body: T) => string;
  beforeDraft?: (ctx: AttemptContext, host: GrantedHost) => Promise<void>;
  prepare?: (
    ctx: AttemptContext,
    host: GrantedHost,
    body: T,
    outputs: Bindings
  ) => Promise<string[]> | string[];
}): NodeHandler {
  const { kind, title, output, form, markdownFromFields, beforeDraft, prepare } = options;
  return {
    mode: 'resumable',
    validate: () => [],
    async run(ctx, host) {
      await beforeDraft?.(ctx, host);
      const { documentInstructions } = documentAuthoringConfigSchema.parse(ctx.config);
      const checkpoint: Record<string, Json> =
        documentInstructions === undefined ? {} : { documentInstructions };
      return startDraft(ctx, host, kind, title, checkpoint, documentInstructions);
    },
    async resume(ctx, checkpoint, event, host) {
      const { formId, jobId, documentInstructions } = await read(
        host,
        checkpoint,
        draftCheckpointSchema
      );
      if (jobId) {
        const saved: Record<string, Json> =
          documentInstructions === undefined ? {} : { documentInstructions };
        return finishDraft(host, event, jobId, kind, title, form, saved);
      }
      if (formId !== kind) throw new PluginError('STALE_ATTEMPT', '表单类型与节点不匹配');
      assertEvent(event, 'form', formId);
      const body = form.parse(event.value);
      const document =
        documentInstructions === undefined || body.markdown !== undefined
          ? body
          : { ...body, markdown: markdownDocumentSchema.parse(markdownFromFields(body)) };
      const outputs: Bindings = {};
      const questions = (await prepare?.(ctx, host, body, outputs)) ?? [];
      const ref = await publish(host, 'document', kind, document);
      outputs[output] = [ref];
      return deliver(ctx, host, '已形成' + title, { outputs, questions });
    },
  };
}
