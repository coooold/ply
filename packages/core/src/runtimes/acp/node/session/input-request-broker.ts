import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationPropertySchema,
  EnumOption,
} from '@agentclientprotocol/sdk';
import type { Clock, TimerHandle } from '@ply/shared/scheduling';
import type {
  AcpInputDecision,
  AcpInputField,
  AcpInputRequest,
  AcpInputValue,
} from '#runtimes/acp/api';
import {
  ACP_FORM_CUSTOM_ANSWER_META_KEY,
  ACP_FORM_SECRET_META_KEY,
  ACP_FORM_TIMEOUT_META_KEY,
  matchesAcpInputTextFormat,
} from '#runtimes/acp/api/models/input-requests';

export type SessionFormRequest = Extract<CreateElicitationRequest, { mode: 'form' }> & {
  sessionId: string;
};

type FieldOption = Extract<AcpInputField, { type: 'single-select' }>['options'][number];

type Pending = {
  request: AcpInputRequest;
  resolve: (response: CreateElicitationResponse) => void;
  expire: () => void;
  expiresAt?: number;
  timer?: TimerHandle;
};

/** The protocol resolves a real outstanding agent call, not a follow-up chat message. */
export class InputRequestBroker {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly clock: Clock) {}

  open(
    id: string,
    params: SessionFormRequest,
    expire: () => void,
    timeout?: number
  ): { request: AcpInputRequest; response: Promise<CreateElicitationResponse> } | null {
    const fields: AcpInputField[] = [];
    for (const [key, property] of Object.entries(params.requestedSchema.properties ?? {})) {
      // Never execute patterns supplied by an agent in the runtime's event loop.
      if (key === '__proto__' || (property.type === 'string' && property.pattern != null))
        return null;
      const required = params.requestedSchema.required?.includes(key) ?? false;
      const field = toField(key, property, required);
      if ('options' in field && (field.options.length === 0 || !hasUniqueOptions(field.options)))
        return null;
      fields.push(field);
    }
    // Pair only explicitly identified companions that can represent an answer
    // without violating the original form. Unrecognized fields stay independent.
    const byId = new Map(fields.map((field) => [field.id, field]));
    const paired = new Set<string>();
    for (const field of fields) {
      if (field.type !== 'text' || field.required) continue;
      const hint =
        params.requestedSchema.properties?.[field.id]?._meta?.[ACP_FORM_CUSTOM_ANSWER_META_KEY];
      if (
        !hint ||
        typeof hint !== 'object' ||
        !('isCustomAnswer' in hint) ||
        hint.isCustomAnswer !== true ||
        !('questionId' in hint) ||
        typeof hint.questionId !== 'string'
      )
        continue;
      const target = byId.get(hint.questionId);
      if (!target || !('options' in target) || paired.has(target.id)) continue;
      const optionValue = 'optionValue' in hint ? hint.optionValue : undefined;
      if (
        optionValue === undefined
          ? target.required
          : typeof optionValue !== 'string' ||
            !target.options.some((option) => option.value === optionValue)
      )
        continue;
      field.customAnswerFor = {
        fieldId: target.id,
        ...(typeof optionValue === 'string' && { optionValue }),
      };
      paired.add(target.id);
    }
    if (params.requestedSchema.required?.some((key) => !byId.has(key))) return null;
    const request = { id, message: params.message, fields };
    const response = new Promise<CreateElicitationResponse>((resolve) => {
      const pending: Pending = { request, resolve, expire };
      this.pending.set(id, pending);
      if (timeout !== undefined) {
        pending.expiresAt = this.clock.now() + timeout;
        pending.timer = this.clock.schedule(timeout, expire, { unref: true });
      }
    });
    return { request, response };
  }

  settle(id: string, decision: AcpInputDecision): string | null {
    const pending = this.pending.get(id);
    if (!pending) return 'This input request is no longer pending.';
    if (
      decision.action !== 'cancel' &&
      pending.expiresAt !== undefined &&
      this.clock.now() >= pending.expiresAt
    ) {
      pending.expire();
      return 'This input request is no longer pending.';
    }
    if (decision.action === 'accept') {
      const content = decision.content ?? {};
      const fields = new Map(pending.request.fields.map((field) => [field.id, field]));
      for (const key of Object.keys(content)) {
        if (!fields.has(key)) return 'The answer contains an unknown field.';
      }
      for (const field of fields.values()) {
        if (!Object.hasOwn(content, field.id)) {
          if (!field.required) continue;
          return `A response is required for “${field.title}”.`;
        }
        if (!isValid(field, content[field.id])) {
          return `Invalid response for “${field.title}”.`;
        }
      }
      this.resolve(id, pending, { action: 'accept', content });
    } else {
      this.resolve(id, pending, { action: decision.action });
    }
    return null;
  }

  drain(): void {
    for (const [id, pending] of this.pending) this.resolve(id, pending, { action: 'cancel' });
  }

  private resolve(id: string, pending: Pending, response: CreateElicitationResponse): void {
    this.pending.delete(id);
    pending.timer?.dispose();
    pending.resolve(response);
  }
}

export function formTimeoutMs(meta: SessionFormRequest['_meta']): number | undefined {
  const timeout = meta?.[ACP_FORM_TIMEOUT_META_KEY];
  // Ignore horizons outside the scheduler's signed 32-bit delay.
  return typeof timeout === 'number' &&
    Number.isInteger(timeout) &&
    timeout >= 0 &&
    timeout <= 2_147_483_647
    ? timeout
    : undefined;
}

function toField(
  id: string,
  property: ElicitationPropertySchema,
  required: boolean
): AcpInputField {
  const base = {
    id,
    title: property.title?.trim() ? property.title : id,
    description: property.description ?? undefined,
    required,
  };
  switch (property.type) {
    case 'string':
      if (property.oneOf || property.enum) {
        return {
          ...base,
          type: 'single-select',
          options: property.oneOf?.map(titledOption) ?? stringOptions(property.enum ?? []),
          defaultValue: property.default ?? undefined,
        };
      }
      return {
        ...base,
        type: 'text',
        minLength: property.minLength ?? undefined,
        maxLength: property.maxLength ?? undefined,
        format: property.format ?? undefined,
        // Do not expose an agent-supplied default for a field explicitly marked secret.
        ...(property._meta?.[ACP_FORM_SECRET_META_KEY] === true
          ? { secret: true }
          : { defaultValue: property.default ?? undefined }),
      };
    case 'array':
      return {
        ...base,
        type: 'multi-select',
        options:
          'anyOf' in property.items
            ? property.items.anyOf.map(titledOption)
            : stringOptions(property.items.enum),
        minItems: property.minItems ?? undefined,
        maxItems: property.maxItems ?? undefined,
        defaultValue: property.default ?? undefined,
      };
    case 'integer':
    case 'number':
      return {
        ...base,
        type: property.type,
        minimum: property.minimum ?? undefined,
        maximum: property.maximum ?? undefined,
        defaultValue: property.default ?? undefined,
      };
    case 'boolean':
      return { ...base, type: 'boolean', defaultValue: property.default ?? undefined };
  }
}

function titledOption(option: EnumOption): FieldOption {
  return {
    value: option.const,
    title: option.title,
    ...('description' in option && typeof option.description === 'string'
      ? { description: option.description }
      : {}),
  };
}

function stringOptions(values: string[]): FieldOption[] {
  return values.map((value) => ({ value, title: value }));
}

function hasUniqueOptions(options: FieldOption[]): boolean {
  return new Set(options.map((option) => option.value)).size === options.length;
}

function within(value: number, min?: number, max?: number): boolean {
  return (min === undefined || value >= min) && (max === undefined || value <= max);
}

function codePointLength(value: string): number {
  // JSON Schema counts Unicode code points, not UTF-16 units or grapheme clusters.
  let length = 0;
  for (const _ of value) length++;
  return length;
}

function isValid(field: AcpInputField, value: AcpInputValue): boolean {
  switch (field.type) {
    case 'text':
      return (
        typeof value === 'string' &&
        (!field.required || value.trim().length > 0) &&
        within(codePointLength(value), field.minLength, field.maxLength) &&
        (!field.format || matchesAcpInputTextFormat(value, field.format))
      );
    case 'single-select':
      return typeof value === 'string' && field.options.some((option) => option.value === value);
    case 'multi-select':
      return (
        Array.isArray(value) &&
        within(value.length, field.minItems, field.maxItems) &&
        new Set(value).size === value.length &&
        value.every((pick) => field.options.some((option) => option.value === pick))
      );
    case 'integer':
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (field.type === 'number' || Number.isInteger(value)) &&
        within(value, field.minimum, field.maximum)
      );
    case 'boolean':
      return typeof value === 'boolean';
  }
}
