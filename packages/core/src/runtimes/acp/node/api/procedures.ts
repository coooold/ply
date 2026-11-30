import { ok, type Result, type SerializedError } from '@ply/shared';
import type {
  AcpCancelTurnError,
  AcpChangeQueuePromptOrderError,
  AcpDeleteQueuedPromptError,
  AcpEditQueuedPromptError,
  AcpExportRawLogError,
  AcpExportTranscriptError,
  AcpInputDecision,
  AcpLoadHistoryError,
  AcpResolveInputRequestError,
  AcpResolvePermissionError,
  AcpSendPromptError,
  AcpSetOptionError,
  AcpSessionStartMode,
  AcpStartInputWire,
  AcpTerminateError,
  HistoryPage,
  PromptInput,
  PromptPlacement,
} from '#runtimes/acp/api';
import { acpErr } from '#runtimes/acp/api';
import type { AcpSetOptionResult } from '#runtimes/acp/api/schemas';
import type { AcpRuntime } from '#runtimes/acp/node/runtime/runtime';
import { isAcpWakeFailure, type AcpWakeFailure } from '#runtimes/acp/node/runtime/session-manager';

export type SessionDescriptorInput = AcpStartInputWire;

export function createAcpProcedures(runtime: AcpRuntime) {
  return {
    attach(
      input: SessionDescriptorInput & { skillHubContext?: string | null }
    ): ReturnType<AcpRuntime['attachSession']> {
      const { skillHubContext, ...descriptor } = input;
      return runtime.attachSession(descriptor, skillHubContext);
    },
    startSession(
      input: SessionDescriptorInput & { mode: AcpSessionStartMode; skillHubContext?: string | null }
    ): ReturnType<AcpRuntime['startSession']> {
      const { mode, skillHubContext, ...descriptor } = input;
      return runtime.startSession(descriptor, mode, skillHubContext);
    },
    terminate(input: { conversationId: string }): Promise<Result<void, AcpTerminateError>> {
      return runtime.terminateSession(input.conversationId);
    },
    sendPrompt(input: {
      conversationId: string;
      promptId: string;
      prompt: PromptInput;
      placement?: PromptPlacement;
      skillHubContext?: string | null;
    }): Promise<Result<{ queued: boolean }, AcpSendPromptError>> {
      return runtime.sendPrompt(
        input.conversationId,
        input.prompt,
        input.placement,
        input.promptId,
        input.skillHubContext
      );
    },
    editQueuedPrompt(input: {
      conversationId: string;
      id: string;
      input: PromptInput;
    }): Result<void, AcpEditQueuedPromptError> {
      return runtime.editQueuedPrompt(input.conversationId, input.id, input.input);
    },
    deleteQueuedPrompt(input: {
      conversationId: string;
      id: string;
    }): Result<void, AcpDeleteQueuedPromptError> {
      return runtime.deleteQueuedPrompt(input.conversationId, input.id);
    },
    changeQueuePromptOrder(input: {
      conversationId: string;
      ids: string[];
    }): Result<void, AcpChangeQueuePromptOrderError> {
      return runtime.changeQueuePromptOrder(input.conversationId, input.ids);
    },
    cancelTurn(input: { conversationId: string }): Promise<Result<void, AcpCancelTurnError>> {
      return runtime.cancelTurn(input.conversationId);
    },
    async setOption(input: {
      conversationId: string;
      configId: string;
      value: string | boolean;
    }): Promise<Result<AcpSetOptionResult, AcpSetOptionError>> {
      const result = await runtime.setOption(input.conversationId, input.configId, input.value);
      if (!result.success && isAcpWakeFailure(result.error))
        return acpErr.setConfigFailed(wakeFailureCause(result.error));
      return result as Result<AcpSetOptionResult, AcpSetOptionError>;
    },
    resolvePermission(input: {
      conversationId: string;
      requestId: string;
      optionId: string;
    }): Result<void, AcpResolvePermissionError> {
      return runtime.resolvePermission(input.conversationId, input.requestId, input.optionId);
    },
    resolveInputRequest(
      input: { conversationId: string; requestId: string } & AcpInputDecision
    ): Result<void, AcpResolveInputRequestError> {
      const { conversationId, requestId, ...decision } = input;
      return runtime.resolveInputRequest(conversationId, requestId, decision);
    },
    exportAcpTranscript(input: {
      conversationId: string;
    }): Result<{ transcript: string }, AcpExportTranscriptError> {
      const result = runtime.exportParsedTranscript(input.conversationId);
      return result.success ? ok({ transcript: result.data }) : result;
    },
    exportRawAcpLog(input: {
      conversationId: string;
    }): Result<{ log: string }, AcpExportRawLogError> {
      const result = runtime.exportRawAcpLog(input.conversationId);
      return result.success ? ok({ log: result.data }) : result;
    },
    loadHistory(input: {
      conversationId: string;
      before?: number;
      limit: number;
    }): Promise<Result<HistoryPage, AcpLoadHistoryError>> {
      return runtime.loadHistory(input.conversationId, input.before, input.limit);
    },
  };
}

export type AcpProcedures = ReturnType<typeof createAcpProcedures>;

function wakeFailureCause(failure: AcpWakeFailure): SerializedError {
  if ('cause' in failure.error && failure.error.cause) return failure.error.cause;
  return {
    name: 'AcpStartError',
    message: failure.error.message ?? failure.error.type,
  };
}
