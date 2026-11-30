import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { builtinPluginDescriptors } from './builtin-catalog';
import { createBuiltinRegistry } from './builtins';
import { type NodeManifest, type NodePlugin, schemaRef } from './protocol';

const root = fileURLToPath(new URL('../../plugins/builtin/', import.meta.url));
const api = fileURLToPath(new URL('.', import.meta.url));
const workDirs = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const sdkModules = [
  'authoring',
  'capabilities',
  'handler-support',
  'protocol',
  'requirement-quality',
  'schemas',
];
const metadataModules = [
  join(api, 'capabilities'),
  join(api, 'protocol'),
  join(api, 'requirement-quality-defaults'),
  join(api, 'technical-quality-defaults'),
  join(root, '_shared', 'ports'),
  join(root, '_shared', 'define-builtin-node'),
  join(root, '_shared', 'document-settings'),
];

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return /\.[cm]?tsx?$/.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

function disallowedImports(path: string, directory: string): string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.ESNext,
    true
  );
  const denied: string[] = [];
  const metadataOnly =
    path.endsWith('/manifest.ts') || metadataModules.some((module) => path === module + '.ts');
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const id = node.moduleSpecifier.text;
      const target = resolve(dirname(path), id).replace(/\.[cm]?tsx?$/, '');
      const valid = metadataOnly
        ? id.startsWith('.') && metadataModules.includes(target)
        : id === 'zod' ||
          (id.startsWith('.') &&
            (target.startsWith(directory + '/') ||
              target.startsWith(join(root, '_shared') + '/') ||
              sdkModules.some((module) => target === join(api, module))));
      if (!valid) denied.push(id);
    } else if (
      (ts.isExportDeclaration(node) && node.moduleSpecifier) ||
      (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require')))
    ) {
      denied.push(node.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return denied;
}

describe('workflow plugin catalog and SDK boundary', () => {
  it('lists metadata for every registered plugin and every plugin directory', () => {
    const registered = createBuiltinRegistry().listPlugins();
    const ids = new Set(builtinPluginDescriptors.map(({ id }) => id));
    expect(ids.size).toBe(builtinPluginDescriptors.length);
    expect(ids).toEqual(new Set(registered.map(({ id }) => id)));
    for (const descriptor of builtinPluginDescriptors)
      expect(registered).toContainEqual(descriptor);
    expect([...ids].sort()).toEqual(
      workDirs
        .filter((name) => !name.startsWith('_'))
        .map((name) => 'ply.' + name)
        .sort()
    );
  });

  it('keeps plugins independent of desktop internals and metadata independent of handlers', () => {
    const denied = workDirs.flatMap((name) => {
      const directory = join(root, name);
      return filesUnder(directory).flatMap((file) =>
        disallowedImports(file, directory).map((id) => `${file}: ${id}`)
      );
    });
    expect(denied).toEqual([]);
  });

  const manifest = {
    type: 'ply.example',
    version: '1.0.0',
    protocol: 1,
    title: '示例节点',
    scope: 'requirement',
    inputs: [],
    outputs: [],
    configSchema: schemaRef('config.empty'),
    capabilities: [],
    decision: 'none',
  } satisfies NodeManifest;

  function plugin(overrides: Partial<NodeManifest>, schemas?: NodePlugin['schemas']): NodePlugin {
    return {
      manifest: { ...manifest, ...overrides },
      handler: {
        mode: 'once',
        validate: () => [],
        run: async () => ({ kind: 'failed', code: 'TEST', message: 'test', evidence: [] }),
      },
      ...(schemas && { schemas }),
    };
  }

  it('allows missing optional jobs, rejects missing required jobs, and looks up exact node versions', () => {
    const registry = createBuiltinRegistry();
    const optional = { id: 'example.job', major: 2, required: false };
    registry.register(plugin({ capabilities: [optional] }));
    registry.register(plugin({ version: '1.1.0' }));
    expect(registry.require(manifest.type, '1.0.0').manifest.capabilities).toEqual([optional]);
    expect(registry.require(manifest.type, '1.1.0').manifest.capabilities).toEqual([]);
    expect(registry.get(manifest.type, '1.2.0')).toBeUndefined();
    expect(() =>
      registry.register(
        plugin({ version: '1.2.0', capabilities: [{ ...optional, required: true }] })
      )
    ).toThrow('未注册服务');
  });

  it('registers plugin-owned structures atomically without overwriting shared structures', () => {
    const registry = createBuiltinRegistry();
    const ref = schemaRef('ply.example.config');
    const parser = z.strictObject({ required: z.boolean() });
    expect(() =>
      registry.register(plugin({ configSchema: schemaRef('not.registered') }, [{ ref, parser }]))
    ).toThrow('未注册的结构');
    expect(() => registry.parse(ref, { required: true })).toThrow('未注册的结构');
    expect(() =>
      registry.register(plugin({}, [{ ref: schemaRef('requirement.brief'), parser }]))
    ).toThrow('自己的命名空间');
    registry.register(plugin({ configSchema: ref }, [{ ref, parser }]));
    expect(registry.parse(ref, { required: true })).toEqual({ required: true });
    expect(() => registry.parse(ref, { required: 'true' })).toThrow();
  });
});
