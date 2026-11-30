import { serializedHostRefSchema } from '@ply/core/primitives/host/api';
import {
  runtimeResolveErrorSchema,
  type RuntimeResolveError,
} from '@ply/core/primitives/runtime-resolution/api';
import {
  acpApiContract,
  acpSessionStartModeSchema,
  acpSetOptionErrorSchema,
  providerOptionValuesSchema,
  sessionSummarySchema,
  setOptionResultSchema,
} from '@ply/core/runtimes/acp/api/client';
import { conversationAttachmentsContract } from '@ply/core/services/attachments/api';
import type { Result } from '@ply/shared';
import {
  defineContract,
  downloadFile,
  eventStream,
  fallible,
  liveLog,
  liveModel,
  liveState,
  procedure,
  uploadFile,
} from '@ply/wire/rpc';
import { z } from 'zod';
import {
  projectAttachmentErrorSchema,
  type ProjectAttachmentError,
} from '@core/features/projects/api/attachments';
import type {
  Conversation,
  ConversationEvent,
  CreateConversationParams,
  HostConversationRow,
} from '@core/primitives/conversations/api';
import { providerSettingsContract } from './provider-settings';

const conversationKey = z.object({ conversationId: z.string() });
const conversationLocation = z.object({
  projectId: z.string(),
  taskId: z.string().nullable(),
  conversationId: z.string(),
});
const createConversationInput = z.object({
  id: z.string(),
  projectId: z.string(),
  taskId: z.string().nullable(),
  provider: z.string(),
  title: z.string(),
  options: providerOptionValuesSchema.optional(),
  isInitialConversation: z.boolean().optional(),
  initialQueue: z
    .array(
      z.object({
        text: z.string(),
        hiddenContext: z.string().optional(),
      })
    )
    .optional(),
}) satisfies z.ZodType<CreateConversationParams>;
const attachmentKey = conversationKey.extend({ attachmentId: z.string() });
const hostSessionsKey = z.object({
  host: serializedHostRefSchema,
  projectId: z.string(),
});

const projectAttachmentFailureSchema = z.object({
  success: z.literal(false),
  error: projectAttachmentErrorSchema,
});
const runtimeResolveFailureSchema = z.object({
  success: z.literal(false),
  error: runtimeResolveErrorSchema,
});

type ProjectRuntimeResult<OutputSchema extends z.ZodTypeAny> =
  z.output<OutputSchema> extends Result<infer Data, infer Error>
    ? Result<Data, Error | RuntimeResolveError | ProjectAttachmentError>
    : never;

function runtimeFallibleProcedure<
  InputSchema extends z.ZodTypeAny,
  OutputSchema extends z.ZodTypeAny,
>(input: InputSchema, output: OutputSchema) {
  return procedure({
    input,
    output: z.union([
      output,
      runtimeResolveFailureSchema,
      projectAttachmentFailureSchema,
    ]) as z.ZodType<ProjectRuntimeResult<OutputSchema>>,
  });
}

function projectAttachmentErrorUnion<ErrorSchema extends z.ZodTypeAny>(error: ErrorSchema) {
  return z.union([error, runtimeResolveErrorSchema, projectAttachmentErrorSchema]);
}

const desktopAcpSessions = liveModel({
  key: hostSessionsKey,
  states: {
    list: liveState({ data: z.record(z.string(), sessionSummarySchema) }),
  },
});

const conversationsAcpContract = defineContract({
  attach: runtimeFallibleProcedure(conversationKey, acpApiContract.attach.output),
  startSession: runtimeFallibleProcedure(
    conversationKey.extend({ mode: acpSessionStartModeSchema }),
    acpApiContract.startSession.output
  ),
  terminate: runtimeFallibleProcedure(
    acpApiContract.terminate.input,
    acpApiContract.terminate.output
  ),
  sendPrompt: runtimeFallibleProcedure(
    acpApiContract.sendPrompt.input.omit({ skillHubContext: true }),
    acpApiContract.sendPrompt.output
  ),
  editQueuedPrompt: runtimeFallibleProcedure(
    acpApiContract.editQueuedPrompt.input,
    acpApiContract.editQueuedPrompt.output
  ),
  deleteQueuedPrompt: runtimeFallibleProcedure(
    acpApiContract.deleteQueuedPrompt.input,
    acpApiContract.deleteQueuedPrompt.output
  ),
  changeQueuePromptOrder: runtimeFallibleProcedure(
    acpApiContract.changeQueuePromptOrder.input,
    acpApiContract.changeQueuePromptOrder.output
  ),
  cancelTurn: runtimeFallibleProcedure(
    acpApiContract.cancelTurn.input,
    acpApiContract.cancelTurn.output
  ),
  setOption: fallible({
    input: acpApiContract.setOption.input,
    data: setOptionResultSchema.extend({ preferenceSaveError: z.string().optional() }),
    error: projectAttachmentErrorUnion(acpSetOptionErrorSchema),
  }),
  resolvePermission: runtimeFallibleProcedure(
    acpApiContract.resolvePermission.input,
    acpApiContract.resolvePermission.output
  ),
  resolveInputRequest: runtimeFallibleProcedure(
    acpApiContract.resolveInputRequest.input,
    acpApiContract.resolveInputRequest.output
  ),
  exportAcpTranscript: runtimeFallibleProcedure(
    acpApiContract.exportAcpTranscript.input,
    acpApiContract.exportAcpTranscript.output
  ),
  exportRawAcpLog: runtimeFallibleProcedure(
    acpApiContract.exportRawAcpLog.input,
    acpApiContract.exportRawAcpLog.output
  ),
  loadHistory: runtimeFallibleProcedure(
    acpApiContract.loadHistory.input,
    acpApiContract.loadHistory.output
  ),
  sessions: desktopAcpSessions,
  session: acpApiContract.session,
  terminalOutput: liveLog({
    key: conversationKey.extend({ terminalId: z.string() }),
  }),
});

export const conversationsDomain = 'conversations' as const;

export const conversationsContract = defineContract({
  providerSettings: providerSettingsContract,
  attachments: defineContract({
    upload: uploadFile({
      input: conversationAttachmentsContract.attachments.upload.input,
      maxSize: conversationAttachmentsContract.attachments.upload.maxSize,
      result: conversationAttachmentsContract.attachments.upload.result,
      error: projectAttachmentErrorUnion(conversationAttachmentsContract.attachments.upload.error),
    }),
    download: downloadFile({
      input: attachmentKey,
      meta: conversationAttachmentsContract.attachments.download.meta,
      error: projectAttachmentErrorUnion(
        conversationAttachmentsContract.attachments.download.error
      ),
    }),
    delete: runtimeFallibleProcedure(
      attachmentKey,
      conversationAttachmentsContract.attachments.delete.output
    ),
  }),
  getConversations: procedure({
    input: z.void(),
    output: z.custom<Conversation<string>[]>(),
  }),
  createConversation: fallible({
    input: createConversationInput,
    data: z.custom<Conversation>(),
    error: projectAttachmentErrorSchema,
  }),
  deleteConversation: procedure({
    input: conversationLocation,
    output: z.void(),
  }),
  renameConversation: procedure({
    input: z.object({ conversationId: z.string(), name: z.string() }),
    output: z.void(),
  }),
  getConversationsForTask: procedure({
    input: z.object({ projectId: z.string(), taskId: z.string() }),
    output: z.custom<Conversation<string>[]>(),
  }),
  getConversationsForProject: procedure({
    input: z.object({ projectId: z.string() }),
    output: z.custom<Conversation<string>[]>(),
  }),
  getProjectRootConversations: procedure({
    input: z.object({ projectId: z.string() }),
    output: z.custom<Conversation<null>[]>(),
  }),
  markConversationSeen: procedure({
    input: z.object({ conversationId: z.string() }),
    output: z.void(),
  }),
  // Machine-page surface (spec §8): host-scoped registry reads plus link-free management.
  listHostConversations: procedure({
    input: z.object({
      location: z.enum(['local', 'remote']),
      sshConnectionId: z.string().nullable(),
    }),
    output: z.custom<HostConversationRow[]>(),
  }),
  linkConversationToTask: procedure({
    input: z.object({ conversationId: z.string(), projectId: z.string(), taskId: z.string() }),
    output: z.void(),
  }),
  deleteHostConversation: procedure({
    input: z.object({ conversationId: z.string() }),
    output: z.void(),
  }),
  events: eventStream({ key: z.void(), event: z.custom<ConversationEvent>() }),
  acp: conversationsAcpContract,
});

export type ConversationsContract = typeof conversationsContract;
