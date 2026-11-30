import type { CreateElicitationRequest } from '@agentclientprotocol/sdk';
import {
  ACP_FORM_CUSTOM_ANSWER_META_KEY,
  ACP_FORM_SECRET_META_KEY,
  ACP_FORM_TIMEOUT_META_KEY,
  stripFlattenedBundledSkillContext,
  type EnrichHook,
} from '@ply/core/runtimes/acp/api';

/** Adapt the Codex extension without leaking provider metadata into the form model. */
export function enrichCodexInputRequest(
  params: CreateElicitationRequest
): CreateElicitationRequest {
  if (params.mode !== 'form') return params;
  const metadata = codexMeta(params._meta);
  const timeout =
    metadata && 'autoResolutionMs' in metadata ? metadata.autoResolutionMs : undefined;
  const fields = Object.entries(params.requestedSchema.properties ?? {});
  let fieldsChanged = false;
  for (const [index, [id, field]] of fields.entries()) {
    const hints = codexMeta(field._meta);
    if (field.type !== 'string' || !hints) continue;
    const secret = 'isSecret' in hints && hints.isSecret === true;
    const noteFor =
      'role' in hints &&
      hints.role === 'user_note' &&
      'questionId' in hints &&
      typeof hints.questionId === 'string'
        ? hints.questionId
        : undefined;
    if (!secret && !noteFor) continue;
    fieldsChanged = true;
    fields[index] = [
      id,
      {
        ...field,
        _meta: {
          ...field._meta,
          ...(secret && { [ACP_FORM_SECRET_META_KEY]: true }),
          ...(noteFor && {
            [ACP_FORM_CUSTOM_ANSWER_META_KEY]: {
              questionId: noteFor,
              isCustomAnswer: true,
              optionValue: 'None of the above',
            },
          }),
        },
      },
    ];
  }
  const timed = typeof timeout === 'number' && Number.isFinite(timeout);
  if (!timed && !fieldsChanged) return params;
  return {
    ...params,
    ...(timed && {
      _meta: { ...params._meta, [ACP_FORM_TIMEOUT_META_KEY]: Math.max(0, Math.floor(timeout)) },
    }),
    ...(fieldsChanged && {
      requestedSchema: { ...params.requestedSchema, properties: Object.fromEntries(fields) },
    }),
  };
}

function codexMeta(meta: CreateElicitationRequest['_meta']): object | null {
  const value = meta?.codex;
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
}

export const enrichCodexUpdate: EnrichHook = (event, raw) => {
  if (event.kind === 'title') {
    // codex-acp's fallback title can include all flattened prompt text blocks.
    const title = stripFlattenedBundledSkillContext(event.title);
    if (title === event.title) return event;
    return title ? { ...event, title } : { kind: 'ignored' };
  }

  // codex-acp represents startup diagnostics as synthetic failed tool calls.
  if (
    event.kind !== 'tool_call' ||
    event.status !== 'failed' ||
    event.toolKind !== 'other' ||
    event.parentToolCallId !== null ||
    !event.toolCallId.startsWith('mcp_startup.')
  )
    return event;

  let server: string;
  try {
    server = decodeURIComponent(event.toolCallId.slice('mcp_startup.'.length));
  } catch {
    return event;
  }
  if (!server || event.title !== `mcp__${server}__startup`) return event;
  const error =
    raw.sessionUpdate === 'tool_call'
      ? raw.content
          ?.flatMap((entry) =>
            entry.type === 'content' && entry.content.type === 'text' ? [entry.content.text] : []
          )
          .join('\n')
      : undefined;
  return {
    kind: 'mcp_startup_failure',
    server,
    error: error || 'MCP server failed to start.',
  };
};
