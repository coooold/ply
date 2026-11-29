import { z } from 'zod';

/** Provider bridges normalize sensitivity and expiration hints at the ACP boundary. */
export const ACP_FORM_SECRET_META_KEY = 'ply/formSecret';
export const ACP_FORM_TIMEOUT_META_KEY = 'ply/formTimeoutMs';
// Shared AskUserQuestion bridge marker. It groups existing fields; it does
// not add a value to a provider's enum or change which answers are required.
export const ACP_FORM_CUSTOM_ANSWER_META_KEY = '_askUserQuestionCustomAnswer';

const field = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  required: z.boolean(),
});
const option = z.object({
  value: z.string(),
  title: z.string(),
  description: z.string().optional(),
});
const range = {
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  defaultValue: z.number().optional(),
};

const textFormat = z.enum(['email', 'uri', 'date', 'date-time']);
export type AcpInputTextFormat = z.infer<typeof textFormat>;
const formats = {
  email: z.email(),
  uri: z.url(),
  date: z.iso.date(),
  'date-time': z.iso.datetime({ offset: true }),
};

export function matchesAcpInputTextFormat(value: string, format: AcpInputTextFormat): boolean {
  return formats[format].safeParse(value).success;
}

export const acpInputFieldSchema = z.discriminatedUnion('type', [
  field.extend({
    type: z.literal('text'),
    minLength: z.number().int().nonnegative().optional(),
    maxLength: z.number().int().nonnegative().optional(),
    defaultValue: z.string().optional(),
    secret: z.boolean().optional(),
    customAnswerFor: z
      .object({ fieldId: z.string(), optionValue: z.string().optional() })
      .optional(),
    format: textFormat.optional(),
  }),
  field.extend({
    type: z.literal('single-select'),
    options: z.array(option),
    defaultValue: z.string().optional(),
  }),
  field.extend({
    type: z.literal('multi-select'),
    options: z.array(option),
    minItems: z.number().int().nonnegative().optional(),
    maxItems: z.number().int().nonnegative().optional(),
    defaultValue: z.array(z.string()).optional(),
  }),
  field.extend({ type: z.literal('number'), ...range }),
  field.extend({ type: z.literal('integer'), ...range }),
  field.extend({ type: z.literal('boolean'), defaultValue: z.boolean().optional() }),
]);
export type AcpInputField = z.infer<typeof acpInputFieldSchema>;

export const acpInputRequestSchema = z.object({
  id: z.string(),
  message: z.string(),
  fields: z.array(acpInputFieldSchema),
});
export type AcpInputRequest = z.infer<typeof acpInputRequestSchema>;

const acpInputValueSchema = z.union([z.string(), z.array(z.string()), z.number(), z.boolean()]);
export type AcpInputValue = z.infer<typeof acpInputValueSchema>;

export const acpInputDecisionSchema = z.object({
  action: z.enum(['accept', 'decline', 'cancel']),
  content: z.record(z.string(), acpInputValueSchema).optional(),
});
export type AcpInputDecision = z.infer<typeof acpInputDecisionSchema>;
