import { z } from 'zod';
import { AUTHORING_DRAFT } from './capabilities';
import { assertEvent, waitForm, waitJob } from './handler-support';
import {
  type AttemptContext,
  type GrantedHost,
  type Json,
  type ResumeEvent,
  idSchema,
  pluginSettingTextSchema,
} from './protocol';
import { type DraftKind, authoringResultSchema } from './schemas';

export const draftCheckpointSchema = z.object({
  jobId: idSchema.optional(),
  formId: idSchema.optional(),
  documentInstructions: pluginSettingTextSchema.optional(),
});

export function startDraft(
  ctx: AttemptContext,
  host: GrantedHost,
  kind: DraftKind,
  label: string,
  checkpoint: Record<string, Json> = {},
  documentInstructions?: string
) {
  if (!host.jobs?.has(AUTHORING_DRAFT)) {
    return waitForm(host, 'edit', kind, '请填写' + label, checkpoint);
  }
  return waitJob(
    host,
    'draft',
    AUTHORING_DRAFT,
    '等待生成只读草案：' + label,
    {
      kind,
      inputs: ctx.inputs,
      ...(documentInstructions === undefined ? {} : { documentInstructions }),
    },
    checkpoint
  );
}

export function finishDraft(
  host: GrantedHost,
  event: ResumeEvent,
  jobId: string,
  kind: DraftKind,
  label: string,
  schema: z.ZodType,
  checkpoint: Record<string, Json> = {}
) {
  assertEvent(event, 'job', jobId);
  const result = authoringResultSchema.parse(event.value);
  if (result.kind === 'runner-error') {
    return waitForm(host, 'edit', kind, '只读草案未生成，请手动填写' + label, {
      ...checkpoint,
      draftError: result.message,
    });
  }
  const draft = schema.safeParse(result.value);
  if (!draft.success) {
    return waitForm(host, 'edit', kind, '草案结构不完整，请手动填写' + label, {
      ...checkpoint,
      draftError: '输出不符合当前表单结构',
    });
  }
  return waitForm(host, 'edit', kind, '请核对并编辑只读草案：' + label, {
    ...checkpoint,
    suggestion: result.value,
  });
}
