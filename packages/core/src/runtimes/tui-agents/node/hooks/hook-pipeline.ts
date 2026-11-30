import { MAX_SKILL_HUB_CONTEXT_LENGTH, supportsSkillHubContext } from '@ply/builtin-skills';
import type { Logger } from '@ply/shared/logger';
import type { CanonicalHookEvent, ResolvedTuiProvider } from '#services/agent-plugins/api/plugins';
import { defaultHookEventParser } from '#services/agent-plugins/api/plugins/helpers';
import type { HookResponse, RawHookRequest } from './types';

export type HookConversationConfig = {
  conversationId: string;
  providerId: string;
};

export type TuiHookPipelineOptions = {
  getConversationConfig(conversationId: string): HookConversationConfig | null;
  getProvider(providerId: string): ResolvedTuiProvider | null;
  getSkillHubContext?(providerId: string): string | undefined | Promise<string | undefined>;
  applyCanonicalEvent(conversationId: string, providerId: string, event: CanonicalHookEvent): void;
  logger: Logger;
};

export class TuiHookPipeline {
  constructor(private readonly options: TuiHookPipelineOptions) {}

  async handle(raw: RawHookRequest): Promise<HookResponse | undefined> {
    const config = this.options.getConversationConfig(raw.ptyId);
    if (!config) {
      this.options.logger.warn('TuiHookPipeline: unrecognized hook conversation id', {
        ptyId: raw.ptyId,
        type: raw.type,
      });
      return;
    }

    const provider = this.options.getProvider(config.providerId);
    if (!provider) {
      this.options.logger.warn('TuiHookPipeline: hook provider is unavailable', {
        conversationId: config.conversationId,
        providerId: config.providerId,
        type: raw.type,
      });
      return;
    }

    const body = parseHookBody(raw.body);
    let event = provider.parseHookEvent?.(raw.type, body) ?? defaultHookEventParser(raw.type, body);
    const validateSessionId = provider.validateSessionId;
    if (event.kind === 'session') {
      if (validateSessionId && !validateSessionId(event.providerSessionId)) return;
    } else if (
      event.kind === 'status' &&
      event.providerSessionId !== undefined &&
      validateSessionId &&
      !validateSessionId(event.providerSessionId)
    ) {
      const { providerSessionId: _invalid, ...rest } = event;
      event = rest;
    }

    this.options.applyCanonicalEvent(config.conversationId, config.providerId, event);

    if (
      raw.type !== 'session-start' ||
      event.kind !== 'session' ||
      !supportsSkillHubContext(config.providerId)
    )
      return;
    try {
      const context = await this.options.getSkillHubContext?.(config.providerId);
      if (context && context.length <= MAX_SKILL_HUB_CONTEXT_LENGTH) {
        return {
          hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
        };
      }
    } catch {
      // This is optional reference text. A reader failure must not prevent the
      // hook's session-id report or leak details from the source into logs.
      this.options.logger.debug('TuiHookPipeline: SkillHub context unavailable');
    }
  }
}

function parseHookBody(body: string): Record<string, unknown> {
  if (!body) return {};
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  } catch {}
  return {};
}
