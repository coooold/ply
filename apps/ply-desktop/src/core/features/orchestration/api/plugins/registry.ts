import type { z } from 'zod';
import {
  type Bindings,
  type Json,
  type NodeManifest,
  type NodePlugin,
  type Outcome,
  type PluginDescriptor,
  type Port,
  type SchemaRef,
  PluginError,
  describeNodePlugin,
  capabilityRefSchema,
  jsonSchema,
  manifestSchema,
  outcomeSchema,
  sameSchema,
  schemaRef,
  schemaRefSchema,
} from './protocol';

const indexKey = (id: string, version: string | number): string => JSON.stringify([id, version]);

type ServiceSpec = { id: string; major: number; request?: z.ZodType; result?: z.ZodType };

export class NodeRegistry {
  private readonly schemas = new Map<string, z.ZodType>();
  private readonly services = new Map<string, ServiceSpec>();
  private readonly plugins = new Map<string, NodePlugin>();

  registerSchema(schema: SchemaRef, parser: z.ZodType): void {
    const { kind, schemaVersion } = schemaRefSchema.parse(schema);
    const key = indexKey(kind, schemaVersion);
    if (this.schemas.has(key))
      throw new PluginError('DUPLICATE_SCHEMA', '重复注册制品结构：' + kind);
    this.schemas.set(key, parser);
  }

  registerService(spec: ServiceSpec): void {
    const capability = capabilityRefSchema.safeParse({ id: spec.id, major: spec.major });
    if (!capability.success) {
      throw new PluginError('INVALID_SERVICE', '宿主服务必须声明 ID 与主版本');
    }
    const key = indexKey(capability.data.id, capability.data.major);
    if (this.services.has(key))
      throw new PluginError('DUPLICATE_SERVICE', '重复注册服务：' + spec.id);
    this.services.set(key, { ...spec, ...capability.data });
  }

  register(plugin: NodePlugin): void {
    const manifest = manifestSchema.parse(plugin.manifest);
    const key = indexKey(manifest.type, manifest.version);
    if (this.plugins.has(key)) {
      throw new PluginError(
        'DUPLICATE_PLUGIN',
        `重复注册节点：${manifest.type}@${manifest.version}`
      );
    }
    // Stage plugin-owned structures so a rejected plugin cannot leave any behind.
    const contributed = new Map<string, z.ZodType>();
    for (const entry of plugin.schemas ?? []) {
      const ref = schemaRefSchema.parse(entry.ref);
      if (!ref.kind.startsWith(manifest.type + '.')) {
        throw new PluginError(
          'INVALID_SCHEMA',
          '插件自定义结构必须使用自己的命名空间：' + ref.kind
        );
      }
      const schemaKey = indexKey(ref.kind, ref.schemaVersion);
      const previous = contributed.get(schemaKey) ?? this.schemas.get(schemaKey);
      // Two simultaneously installed versions may share the exact same parser.
      if (previous && previous !== entry.parser) {
        throw new PluginError('DUPLICATE_SCHEMA', '重复注册制品结构：' + ref.kind);
      }
      contributed.set(schemaKey, entry.parser);
    }
    const requireSchema = (ref: SchemaRef) =>
      contributed.get(indexKey(ref.kind, ref.schemaVersion)) ?? this.schema(ref);
    requireSchema(manifest.configSchema);
    for (const ports of [manifest.inputs, manifest.outputs]) {
      if (new Set(ports.map((port) => port.name)).size !== ports.length) {
        throw new PluginError('DUPLICATE_PORT', '节点端口名不能重复');
      }
      for (const port of ports) {
        requireSchema(port);
        if (port.minimum !== undefined && port.count !== 'many') {
          throw new PluginError('INVALID_BINDING', '只有多值端口可以声明最低数量：' + port.name);
        }
      }
    }
    if (
      manifest.revisionOutput &&
      !manifest.outputs.some(
        (port) => port.name === manifest.revisionOutput && port.count === 'one'
      )
    ) {
      throw new PluginError('INVALID_BINDING', '修订基线必须是本插件的单值输出端口');
    }
    if (
      new Set(manifest.capabilities.map((item) => item.id)).size !== manifest.capabilities.length
    ) {
      throw new PluginError('DUPLICATE_SERVICE', '节点声明了重复的服务');
    }
    for (const service of manifest.capabilities) {
      if (service.required) this.getService(service.id, service.major);
    }
    for (const port of [...manifest.inputs, ...manifest.outputs]) Object.freeze(port);
    for (const service of manifest.capabilities) Object.freeze(service);
    for (const setting of manifest.settings ?? []) Object.freeze(setting);
    Object.freeze(manifest.inputs);
    Object.freeze(manifest.outputs);
    Object.freeze(manifest.capabilities);
    Object.freeze(manifest.configSchema);
    for (const [schemaKey, parser] of contributed) this.schemas.set(schemaKey, parser);
    this.plugins.set(
      key,
      Object.freeze({ manifest: Object.freeze(manifest), handler: plugin.handler })
    );
  }

  get(type: string, version: string): NodePlugin | undefined {
    return this.plugins.get(indexKey(type, version));
  }

  require(type: string, version: string): NodePlugin {
    const plugin = this.get(type, version);
    if (!plugin) throw new PluginError('MISSING_PLUGIN', `未安装节点版本：${type}@${version}`);
    return plugin;
  }

  list(): NodeManifest[] {
    return [...this.plugins.values()].map(({ manifest }) => structuredClone(manifest));
  }

  listPlugins(): PluginDescriptor[] {
    return [...this.plugins.values()].map(({ manifest }) => describeNodePlugin(manifest));
  }

  hasService(id: string, major: number): boolean {
    return this.services.has(indexKey(id, major));
  }

  assertAvailable(manifest: NodeManifest, services: ReadonlyMap<string, number>): void {
    const missing = manifest.capabilities.filter(
      (service) => service.required && services.get(service.id) !== service.major
    );
    if (missing.length > 0) {
      throw new PluginError(
        'MISSING_SERVICE',
        `${manifest.type} 缺少服务：${missing.map((item) => `${item.id}@${item.major}`).join('、')}`
      );
    }
  }

  parse(schema: SchemaRef, value: unknown): Json {
    return jsonSchema.parse(this.schema(schema).parse(value));
  }

  parseServiceRequest(id: string, value: unknown, major = 1): Json {
    const parser = this.getService(id, major).request;
    if (!parser) throw new PluginError('INVALID_SERVICE', '服务未声明作业请求结构：' + id);
    return jsonSchema.parse(parser.parse(value));
  }

  parseServiceResult(id: string, value: unknown, major = 1): Json {
    const parser = this.getService(id, major).result;
    if (!parser) throw new PluginError('INVALID_SERVICE', '服务未声明作业结果结构：' + id);
    return jsonSchema.parse(parser.parse(value));
  }

  validateOutcome(manifest: NodeManifest, input: unknown): Outcome {
    const outcome = outcomeSchema.parse(input);
    if (outcome.kind === 'waiting') {
      if (this.require(manifest.type, manifest.version).handler.mode !== 'resumable') {
        throw new PluginError('INVALID_OUTCOME', '一次性节点不能提交等待项');
      }
      if (!sameSchema(outcome.checkpoint, schemaRef('workbench.checkpoint'))) {
        throw new PluginError('INVALID_OUTCOME', '检查点必须采用宿主的固定结构');
      }
      if (outcome.request.kind === 'form') this.schema(outcome.request.schema);
    } else if (outcome.kind === 'delivered') {
      if (!sameSchema(outcome.report, schemaRef('delivery.report'))) {
        throw new PluginError('INVALID_OUTCOME', '交付必须引用交付报告');
      }
      validateBindings(manifest.outputs, outcome.outputs, {
        allowMissing: outcome.check === 'needs-work',
      });
    }
    return outcome;
  }

  private schema(ref: SchemaRef): z.ZodType {
    const parser = this.schemas.get(indexKey(ref.kind, ref.schemaVersion));
    if (!parser)
      throw new PluginError('MISSING_SCHEMA', `未注册的结构：${ref.kind}@${ref.schemaVersion}`);
    return parser;
  }

  private getService(id: string, major: number): ServiceSpec {
    const service = this.services.get(indexKey(id, major));
    if (!service) throw new PluginError('MISSING_SERVICE', `未注册服务：${id}@${major}`);
    return service;
  }
}

export function portMinimum(port: Pick<Port, 'count' | 'minimum'>): number {
  return port.minimum ?? (port.count === 'optional' ? 0 : 1);
}

export function validatePortCount(port: Port, count: number, allowMissing = false): void {
  const min = allowMissing ? 0 : portMinimum(port);
  if (count < min || (port.count !== 'many' && count > 1)) {
    throw new PluginError('INVALID_BINDING', `端口 ${port.name} 的绑定数量不正确`);
  }
}

export function validateBindings(
  ports: Port[],
  bindings: Bindings,
  { allowMissing = false }: { allowMissing?: boolean } = {}
): void {
  const portNames = new Set(ports.map((port) => port.name));
  for (const name of Object.keys(bindings)) {
    if (!portNames.has(name)) throw new PluginError('INVALID_BINDING', '未知端口：' + name);
  }
  for (const port of ports) {
    const refs = Object.hasOwn(bindings, port.name) ? bindings[port.name] : [];
    validatePortCount(port, refs.length, allowMissing);
    const seen = new Set<string>();
    for (const ref of refs) {
      if (!sameSchema(ref, port))
        throw new PluginError('INVALID_BINDING', '端口结构不匹配：' + port.name);
      const key = JSON.stringify([ref.id, ref.revision]);
      if (seen.has(key))
        throw new PluginError('INVALID_BINDING', '端口存在重复的制品版本：' + port.name);
      seen.add(key);
    }
  }
}

export function validateOutcome(
  registry: NodeRegistry,
  manifest: NodeManifest,
  outcome: unknown
): Outcome {
  return registry.validateOutcome(manifest, outcome);
}
