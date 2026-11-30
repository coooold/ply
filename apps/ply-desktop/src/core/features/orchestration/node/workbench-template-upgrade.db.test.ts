import { openFixture } from '@tooling/utils/db';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createDefaultTemplate } from '../api/plugins/builtins';
import { type Json } from '../api/plugins/protocol';
import { DEFAULT_WORKBENCH_TEMPLATE_ID } from '../api/workbench-contract';
import { type WorkflowState } from '../api/workflow-state';
import { createWorkbenchRepository } from './workbench-repository';
import { createWorkbenchService } from './workbench-service';

function previousDefault() {
  return {
    ...createDefaultTemplate('independent', { legacyRequirements: true }),
    id: DEFAULT_WORKBENCH_TEMPLATE_ID,
    title: '多项目需求交付',
    version: '1',
  };
}

describe('内置需求分析模板升级', () => {
  it('只增发新版本，保留原版供现有工作流和旧版模板读取', async () => {
    const fixture = await openFixture('empty');
    try {
      const repo = createWorkbenchRepository<WorkflowState, Json>(fixture.db);
      const old = previousDefault();
      repo.publishTemplate({ id: old.id, title: old.title, definition: z.json().parse(old) });
      const service = createWorkbenchService(fixture.db, async () => undefined);
      const current = () => service.procedures.workbenchTemplates().find(({ id }) => id === old.id);
      expect(current()).toMatchObject({
        version: 2,
        definition: {
          version: '2',
          nodes: [
            expect.objectContaining({ version: '3.0.0' }),
            ...old.nodes.slice(1).map(({ id }) => expect.objectContaining({ id })),
          ],
        },
      });
      expect(current()?.version).toBe(2);
      expect(repo.getTemplate(old.id, 1)?.definition).toEqual(old);
    } finally {
      fixture.close();
    }
  });

  it.each([1, 2])('从此前内置 v2 定义的发布版本 %i 升级，不替换既有定义', async (version) => {
    const fixture = await openFixture('empty');
    try {
      const repo = createWorkbenchRepository<WorkflowState, Json>(fixture.db);
      const old = {
        ...createDefaultTemplate('independent', { requirementAnalysisVersion: '2.0.0' }),
        id: DEFAULT_WORKBENCH_TEMPLATE_ID,
        title: '多项目需求交付',
        version: String(version),
      };
      if (version === 2) {
        const first = previousDefault();
        repo.publishTemplate({
          id: first.id,
          title: first.title,
          definition: z.json().parse(first),
        });
      }
      repo.publishTemplate({ id: old.id, title: old.title, definition: z.json().parse(old) });
      const service = createWorkbenchService(fixture.db, async () => undefined);
      expect(service.procedures.workbenchTemplates().find(({ id }) => id === old.id)).toMatchObject(
        {
          version: version + 1,
          definition: {
            nodes: [
              expect.objectContaining({ type: 'ply.requirements', version: '3.0.0' }),
              expect.objectContaining({ type: 'ply.technical-design', version: '2.0.0' }),
              ...old.nodes.slice(2).map(({ id }) =>
                expect.objectContaining({
                  id,
                  deps: expect.arrayContaining([{ nodeId: 'technical-design', gate: 'accepted' }]),
                })
              ),
            ],
          },
        }
      );
      expect(repo.getTemplate(old.id, version)?.definition).toEqual(old);
    } finally {
      fixture.close();
    }
  });

  it('只增发技术文档门禁模板，保留此前需求 v3 + 技术 v1 定义', async () => {
    const fixture = await openFixture('empty');
    try {
      const repo = createWorkbenchRepository<WorkflowState, Json>(fixture.db);
      const old = {
        ...createDefaultTemplate('independent', { technicalDesignVersion: '1.0.0' }),
        id: DEFAULT_WORKBENCH_TEMPLATE_ID,
        title: '多项目需求交付',
        version: '1',
      };
      repo.publishTemplate({ id: old.id, title: old.title, definition: z.json().parse(old) });
      const service = createWorkbenchService(fixture.db, async () => undefined);
      const current = () => service.procedures.workbenchTemplates().find(({ id }) => id === old.id);
      expect(current()).toMatchObject({
        version: 2,
        definition: {
          nodes: expect.arrayContaining([
            expect.objectContaining({ type: 'ply.technical-design', version: '2.0.0' }),
          ]),
        },
      });
      expect(current()?.version).toBe(2);
      expect(repo.getTemplate(old.id, 1)?.definition).toEqual(old);
    } finally {
      fixture.close();
    }
  });

  it('不覆盖使用同一 ID 但已自定义的模板', async () => {
    const fixture = await openFixture('empty');
    try {
      const repo = createWorkbenchRepository<WorkflowState, Json>(fixture.db);
      const old = previousDefault();
      old.nodes[0].config = { documentInstructions: '保留我的旧需求模板' };
      repo.publishTemplate({ id: old.id, title: old.title, definition: z.json().parse(old) });
      const service = createWorkbenchService(fixture.db, async () => undefined);
      expect(service.procedures.workbenchTemplates().find(({ id }) => id === old.id)).toMatchObject(
        {
          version: 1,
          definition: old,
        }
      );
    } finally {
      fixture.close();
    }
  });
});
