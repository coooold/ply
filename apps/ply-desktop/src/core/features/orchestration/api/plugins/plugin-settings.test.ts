import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBuiltinRegistry, createDefaultTemplate } from './builtins';
import { buildPlanGraph, lockTemplate, type Template } from './graph';
import { configureTemplatePlugins } from './plugin-settings';
import { schemaRef } from './protocol';

describe('workflow plugin text settings', () => {
  it('only merges declared fields, using explicit configuration over the saved override and default', () => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate();
    const defaults = configureTemplatePlugins(registry, template, {});
    expect(defaults.nodes[0].config).toEqual({
      documentInstructions: expect.stringContaining('需求分析 Harness'),
      researchMcpTools: '',
    });
    const configured: Template = {
      ...template,
      nodes: [
        { ...template.nodes[0], config: { documentInstructions: '' } },
        ...template.nodes.slice(1),
      ],
    };
    const overrides = {
      'ply.requirements': { documentInstructions: '不应覆盖', unknown: '忽略未声明字段' },
      'ply.technical-design': { documentInstructions: '保留缩进\n  第二行\n' },
    };
    const first = lockTemplate(registry, configureTemplatePlugins(registry, configured, overrides));
    expect(first.nodes[0].config).toEqual({ documentInstructions: '', researchMcpTools: '' });
    expect(first.nodes[1].config).toEqual({ documentInstructions: '保留缩进\n  第二行\n' });
    expect(template.nodes[0].config).toEqual({});
    const legacy = lockTemplate(registry, template);
    expect(configureTemplatePlugins(registry, template, overrides, legacy).nodes[0].config).toEqual(
      {}
    );
  });

  it('captures the exact settings for a deferred plugin before the development graph is expanded', () => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate();
    const type = 'ply.repo-task';
    const installed = registry.require(type, template.developmentPlugins![type]);
    const configSchema = schemaRef('ply.repo-task.settings-test');
    const version = '99.0.0';
    registry.register({
      ...installed,
      manifest: {
        ...installed.manifest,
        version,
        configSchema,
        settings: [{ key: 'rules', label: '规则', defaultValue: '默认规则' }],
      },
      schemas: [
        {
          ref: configSchema,
          parser: z.strictObject({
            goal: z.string(),
            modulePaths: z.array(z.string()),
            rules: z.string().optional(),
          }),
        },
      ],
    });
    const settings = { [type]: { rules: '锁定规则' } };
    const locked = lockTemplate(
      registry,
      configureTemplatePlugins(
        registry,
        { ...template, developmentPlugins: { ...template.developmentPlugins, [type]: version } },
        settings
      )
    );
    settings[type].rules = '不会用于已锁定的流程';
    const nodes = buildPlanGraph(
      registry,
      locked,
      'development-plan',
      {
        milestones: [
          {
            id: 'first',
            title: '服务端改造',
            goal: '订单可以取消',
            acceptance: ['用户能够取消'],
            tasks: [{ id: 'api', repositoryId: 'api', goal: '提供接口', modulePaths: [] }],
          },
        ],
      },
      ['api']
    );
    expect(nodes.find((node) => node.type === type)?.config).toEqual({
      goal: '提供接口',
      modulePaths: [],
      rules: '锁定规则',
    });
  });
});
