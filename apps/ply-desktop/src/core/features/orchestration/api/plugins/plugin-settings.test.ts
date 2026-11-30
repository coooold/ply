import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBuiltinRegistry, createDefaultTemplate } from './builtins';
import { buildPlanGraph, lockTemplate, type Template } from './graph';
import { configureTemplatePlugins } from './plugin-settings';
import { schemaRef } from './protocol';
import { requirementQualityRules } from './requirement-quality';
import {
  defaultRequirementQualityGate,
  legacyRequirementQualityGate,
} from './requirement-quality-defaults';
import { requirementAnalysisConfigSchema } from './schemas';
import { defaultTechnicalQualityGate } from './technical-quality-defaults';

describe('workflow plugin text settings', () => {
  it('only merges declared fields, using explicit configuration over the saved override and default', () => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate();
    const defaults = configureTemplatePlugins(registry, template, {});
    expect(defaults.nodes[0].config).toEqual({
      documentInstructions: expect.stringContaining('需求分析 Harness'),
      researchMcpTools: '',
      qualityGate: defaultRequirementQualityGate,
    });
    const configured: Template = {
      ...template,
      nodes: [
        { ...template.nodes[0], config: { documentInstructions: '' } },
        ...template.nodes.slice(1),
      ],
    };
    const overrides = {
      'ply.requirements': {
        documentInstructions: '不应覆盖',
        qualityGate: '锁定质量门禁',
        unknown: '忽略未声明字段',
      },
      'ply.technical-design': { documentInstructions: '保留缩进\n  第二行\n' },
    };
    const first = lockTemplate(registry, configureTemplatePlugins(registry, configured, overrides));
    expect(first.nodes[0].config).toEqual({
      documentInstructions: '',
      researchMcpTools: '',
      qualityGate: '锁定质量门禁',
    });
    expect(first.nodes[1].config).toEqual({
      documentInstructions: '保留缩进\n  第二行\n',
      qualityGate: defaultTechnicalQualityGate,
    });
    expect(template.nodes[0].config).toEqual({});
    const legacy = lockTemplate(registry, template);
    expect(configureTemplatePlugins(registry, template, overrides, legacy).nodes[0].config).toEqual(
      {}
    );
  });

  it.each([
    { source: '设置覆盖', explicitGate: undefined, override: ' \n ' },
    { source: '模板显式配置', explicitGate: ' \n ', override: '自定义规则' },
  ])('新建时将 $source 中的空白门禁锁定为当前默认规则', ({ explicitGate, override }) => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate();
    if (explicitGate !== undefined) template.nodes[0].config = { qualityGate: explicitGate };
    const locked = lockTemplate(
      registry,
      configureTemplatePlugins(registry, template, {
        'ply.requirements': { qualityGate: override },
      })
    );
    expect(locked.nodes[0].config).toMatchObject({ qualityGate: defaultRequirementQualityGate });
  });

  it.each([undefined, ' \n '])('已锁定的空白或缺失门禁仍使用原默认规则：%j', (explicitGate) => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate();
    const snapshot = createDefaultTemplate();
    if (explicitGate !== undefined) snapshot.nodes[0].config = { qualityGate: explicitGate };
    const previous = lockTemplate(registry, snapshot);
    const updated = configureTemplatePlugins(
      registry,
      template,
      { 'ply.requirements': { qualityGate: '仅对新需求生效' } },
      previous
    );
    expect(updated.nodes[0].config).toEqual(previous.nodes[0].config);
    const { qualityGate } = requirementAnalysisConfigSchema.parse(updated.nodes[0].config);
    expect(requirementQualityRules(qualityGate)).toEqual(legacyRequirementQualityGate.split('\n'));
  });

  it('锁定技术门禁的显式或覆盖规则，空白回到默认；旧技术版本不接收门禁', () => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate();
    const overrides = { 'ply.technical-design': { qualityGate: '校验回滚' } };
    const locked = lockTemplate(registry, configureTemplatePlugins(registry, template, overrides));
    expect(locked.nodes[1].config).toMatchObject({
      qualityGate: '校验回滚',
      documentInstructions: expect.stringContaining('技术方案'),
    });
    overrides['ply.technical-design'].qualityGate = '校验兼容';
    expect(configureTemplatePlugins(registry, template, overrides, locked).nodes[1].config).toEqual(
      locked.nodes[1].config
    );
    template.nodes[1].config = { qualityGate: '明确检查仓库范围' };
    expect(configureTemplatePlugins(registry, template, overrides).nodes[1].config).toMatchObject({
      qualityGate: '明确检查仓库范围',
    });
    template.nodes[1].config = { qualityGate: ' \n  ' };
    expect(configureTemplatePlugins(registry, template, overrides).nodes[1].config).toMatchObject({
      qualityGate: defaultTechnicalQualityGate,
    });
    const prior = createDefaultTemplate('independent', { technicalDesignVersion: '1.0.0' });
    expect(configureTemplatePlugins(registry, prior, overrides).nodes[1].config).not.toHaveProperty(
      'qualityGate'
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
