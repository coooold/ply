import { z } from 'zod';
import type { LockedTemplate, Template } from './graph';
import {
  idSchema,
  PluginError,
  pluginSettingTextSchema,
  type Json,
  type NodeManifest,
} from './protocol';
import type { NodeRegistry } from './registry';

export const pluginTextSettingsSchema = z.record(
  idSchema,
  z.record(idSchema, pluginSettingTextSchema)
);
export type PluginTextSettings = z.infer<typeof pluginTextSettingsSchema>;

function isConfigObject(value: Json): value is { [key: string]: Json } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Declared settings fill missing properties; a node's explicit config always wins. */
export function mergePluginSettings(config: Json, settings?: Record<string, string>): Json {
  if (!settings || Object.keys(settings).length === 0) return config;
  if (!isConfigObject(config)) {
    throw new PluginError('INVALID_CONFIG', '声明文本设置的流程节点必须使用对象配置。');
  }
  return { ...settings, ...config };
}

function resolvedSettings(manifest: NodeManifest, overrides?: Record<string, string>) {
  return Object.fromEntries(
    (manifest.settings ?? []).map(({ key, defaultValue }) => [
      key,
      overrides?.[key] ?? defaultValue,
    ])
  );
}

/**
 * Settings are snapshotted at intake, not looked up on run/resume or after plan approval.
 * Edits to an unstarted requirement retain the original snapshot (including legacy absence).
 */
export function configureTemplatePlugins(
  registry: NodeRegistry,
  template: Template,
  overrides: PluginTextSettings,
  previous?: LockedTemplate
): Template & Pick<LockedTemplate, 'developmentPluginSettings'> {
  const previousNodes = new Map(previous?.nodes.map((node) => [node.id, node]));
  const nodes = template.nodes.map((node) => {
    const { manifest } = registry.require(node.type, node.version);
    const priorConfig = previousNodes.get(node.id)?.config;
    const values = previous
      ? Object.fromEntries(
          (manifest.settings ?? []).flatMap(({ key }) =>
            priorConfig !== undefined &&
            isConfigObject(priorConfig) &&
            typeof priorConfig[key] === 'string'
              ? [[key, priorConfig[key]] as const]
              : []
          )
        )
      : resolvedSettings(manifest, overrides[node.type]);
    const config = mergePluginSettings(node.config, values);
    // A blank document gate means "use defaults". Snapshot those defaults at intake
    // so later changes cannot alter the rules used to review or sign this workflow.
    const gateDefault =
      !previous &&
      (manifest.type === 'ply.requirements' || manifest.type === 'ply.technical-design')
        ? manifest.settings?.find(({ key }) => key === 'qualityGate')?.defaultValue
        : undefined;
    if (
      gateDefault &&
      isConfigObject(config) &&
      typeof config.qualityGate === 'string' &&
      !config.qualityGate.trim()
    ) {
      return { ...node, config: { ...config, qualityGate: gateDefault } };
    }
    return { ...node, config };
  });
  // Full workflows may only materialize the remaining nodes after signing off the plan.
  const developmentPluginSettings = previous
    ? previous.developmentPluginSettings
    : Object.fromEntries(
        Object.entries(template.developmentPlugins ?? {}).flatMap(([type, version]) => {
          const { manifest } = registry.require(type, version);
          return manifest.settings?.length
            ? [[type, resolvedSettings(manifest, overrides[type])] as const]
            : [];
        })
      );
  return {
    ...template,
    nodes,
    ...(developmentPluginSettings &&
      Object.keys(developmentPluginSettings).length > 0 && {
        developmentPluginSettings,
      }),
  };
}
