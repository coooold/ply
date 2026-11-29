import { z } from 'zod';

export const jsonSchema = z.json();
export type Json = z.infer<typeof jsonSchema>;
export const WORKFLOW_NODE_PROTOCOL_VERSION = 1;
/** Source API for trusted plugins; independent of persisted workflow protocol. */
export const WORKFLOW_HOST_API_VERSION = 1;
export const idSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((id) => !Object.hasOwn(Object.prototype, id) && id !== 'prototype', '不能使用保留名称');
export const textSchema = z.string().trim().min(1).max(128_000);
export const schemaRefSchema = z.strictObject({
  kind: idSchema,
  schemaVersion: z.number().int().positive(),
});
export type SchemaRef = z.infer<typeof schemaRefSchema>;
export const refSchema = schemaRefSchema.extend({ id: idSchema, revision: idSchema });
export type Ref = z.infer<typeof refSchema>;
export const bindingsSchema = z.record(idSchema, z.array(refSchema).max(256));
export type Bindings = z.infer<typeof bindingsSchema>;
export const portSchema = schemaRefSchema.extend({
  name: idSchema,
  count: z.enum(['one', 'many', 'optional']),
  minimum: z.number().int().min(0).max(256).optional(),
});
export type Port = z.infer<typeof portSchema>;
export const capabilityRefSchema = z.strictObject({
  id: idSchema,
  major: z.number().int().positive(),
});
export type CapabilityRef = Readonly<z.infer<typeof capabilityRefSchema>>;
const capabilityNeedSchema = capabilityRefSchema.extend({ required: z.boolean() });
export const PLUGIN_SETTING_TEXT_MAX_LENGTH = 128_000;
export const pluginSettingTextSchema = z.string().max(PLUGIN_SETTING_TEXT_MAX_LENGTH);
const pluginTextSettingSchema = z.strictObject({
  key: idSchema,
  label: idSchema,
  description: textSchema.optional(),
  defaultValue: pluginSettingTextSchema,
});
export type PluginTextSetting = Readonly<z.infer<typeof pluginTextSettingSchema>>;

export const manifestSchema = z.strictObject({
  type: idSchema,
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  protocol: z.literal(WORKFLOW_NODE_PROTOCOL_VERSION),
  title: idSchema,
  scope: z.enum(['requirement', 'milestone', 'repository']),
  inputs: z.array(portSchema),
  outputs: z.array(portSchema),
  configSchema: schemaRefSchema,
  /** Single output port that a new attempt may read when explicitly revising its own delivery. */
  revisionOutput: idSchema.optional(),
  capabilities: z.array(capabilityNeedSchema),
  decision: z.enum(['none', 'owner']),
  settings: z
    .array(pluginTextSettingSchema)
    .max(32)
    .refine(
      (fields) => new Set(fields.map(({ key }) => key)).size === fields.length,
      '设置键不能重复'
    )
    .readonly()
    .optional(),
});
export type NodeManifest = z.infer<typeof manifestSchema>;

/** Catalog metadata is independent of handler code and node-specific fields. */
export interface PluginDescriptor {
  /** Stable settings key across all installed versions, equal to NodeManifest.type. */
  readonly id: string;
  readonly type: 'workflow-node';
  readonly title: string;
  readonly version: string;
  readonly protocol: number;
  readonly settings?: readonly PluginTextSetting[];
}

export function describeNodePlugin(manifest: NodeManifest): PluginDescriptor {
  return Object.freeze({
    id: manifest.type,
    type: 'workflow-node',
    title: manifest.title,
    version: manifest.version,
    protocol: manifest.protocol,
    ...(manifest.settings?.length && {
      settings: Object.freeze(manifest.settings.map((field) => Object.freeze({ ...field }))),
    }),
  });
}
export const requestSpecSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('job'), id: idSchema }),
  z.strictObject({ kind: z.literal('form'), id: idSchema, schema: schemaRefSchema }),
]);
export type RequestSpec = z.infer<typeof requestSpecSchema>;
export const resumeEventSchema = z.strictObject({
  kind: z.enum(['job', 'form']),
  id: idSchema,
  eventId: idSchema,
  value: jsonSchema,
});
export type ResumeEvent = z.infer<typeof resumeEventSchema>;
export const outcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('waiting'),
    reason: textSchema,
    checkpoint: refSchema,
    request: requestSpecSchema,
  }),
  z.strictObject({
    kind: z.literal('delivered'),
    check: z.enum(['pass', 'needs-work']),
    outputs: bindingsSchema,
    report: refSchema,
  }),
  z.strictObject({
    kind: z.literal('failed'),
    code: idSchema,
    message: textSchema,
    evidence: z.array(refSchema),
  }),
]);
export type Outcome = z.infer<typeof outcomeSchema>;
export type Terminal = Exclude<Outcome, { kind: 'waiting' }>;

export interface AttemptContext {
  requirementId: string;
  nodeId: string;
  attemptId: string;
  milestoneId?: string;
  repositoryId?: string;
  repositoryIds: string[];
  config: Json;
  inputs: Bindings;
  revision?: { previous: Ref; reason: string };
  signal: AbortSignal;
}

export interface GrantedHost {
  /** Read bound inputs, own artifacts and the explicitly pinned revision base, if any. */
  readonly artifact?: {
    readonly read?: (ref: Ref) => Promise<Json>;
    readonly publish?: (key: string, schema: SchemaRef, value: Json) => Promise<Ref>;
  };
  /** Typed behavior is negotiated by capability ID and major, not by implementation. */
  readonly jobs?: {
    readonly has: (ref: CapabilityRef) => boolean;
    readonly startOrGet: (
      key: string,
      ref: CapabilityRef,
      request: Json
    ) => Promise<{ id: string }>;
  };
}

export type Issue = { message: string; code?: string };
interface HandlerBase {
  validate(config: Json, inputs: Bindings): Issue[];
}

export type NodeHandler = HandlerBase &
  (
    | { mode: 'once'; run(ctx: AttemptContext, host: GrantedHost): Promise<Terminal> }
    | {
        mode: 'resumable';
        run(ctx: AttemptContext, host: GrantedHost): Promise<Outcome>;
        resume(
          ctx: AttemptContext,
          checkpoint: Ref,
          event: ResumeEvent,
          host: GrantedHost
        ): Promise<Outcome>;
      }
  );

export interface NodePlugin {
  manifest: NodeManifest;
  handler: NodeHandler;
  /** Optional structures owned by this plugin; kinds use the plugin ID as namespace. */
  schemas?: readonly { ref: SchemaRef; parser: z.ZodType }[];
}

export class PluginError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'PluginError';
  }
}

export const schemaRef = (kind: string): SchemaRef => ({ kind, schemaVersion: 1 });
export const sameSchema = (a: SchemaRef, b: SchemaRef): boolean =>
  a.kind === b.kind && a.schemaVersion === b.schemaVersion;
export const sameRef = (a: Ref, b: Ref): boolean =>
  sameSchema(a, b) && a.id === b.id && a.revision === b.revision;
