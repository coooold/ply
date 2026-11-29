import {
  insertLegacyRequirement,
  legacyRequirementFixture,
} from '@tooling/seeds/legacy-requirement';
import { openFixture } from '@tooling/utils/db';
import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import {
  getRequirement,
  updateRequirement,
} from '@core/features/orchestration/node/requirement-store';
import { projects, requirements, tasks } from '@core/services/app-db/node/schema';

it('stores an application-wide requirement independently of its project tasks', async () => {
  const fixture = await openFixture('pre-0047');
  const { db } = fixture;
  try {
    const projectId = 'requirement-migration-project';
    db.insert(projects).values({ id: projectId, name: '示例项目' }).run();
    expect(db.select().from(requirements).all()).toEqual([]);
    const requirement = legacyRequirementFixture({
      id: 'global-requirement-1',
      projectId,
      sourceBranch: {
        type: 'remote',
        branch: 'main',
        remote: { name: 'upstream', url: 'https://example.invalid/repo' },
      },
      templateId: 'idea',
      title: '修复设置',
      requirement: '增加设置验证。',
    });
    insertLegacyRequirement(db, requirement);
    expect(requirement.nodes.every((node) => node.taskId === null)).toBe(true);
    expect(getRequirement(db, projectId, requirement.id)).toEqual(requirement);
    expect(getRequirement(db, 'another-project', requirement.id)).toBeUndefined();
    expect(getRequirement(db, projectId, requirement.id)?.sourceBranch).toEqual({
      type: 'remote',
      branch: 'main',
      remote: { name: 'upstream', url: '' },
    });
    expect(db.select().from(tasks).where(eq(tasks.projectId, projectId)).all()).toEqual([]);

    const taskId = 'derived-child-1';
    db.insert(tasks).values({ id: taskId, projectId, name: '分析', status: 'todo' }).run();
    requirement.nodes[0].taskId = taskId;
    updateRequirement(db, requirement);
    expect(getRequirement(db, projectId, requirement.id)?.nodes[0].taskId).toBe(taskId);
    db.delete(requirements).where(eq(requirements.id, requirement.id)).run();
    expect(db.select().from(tasks).where(eq(tasks.id, taskId)).get()?.name).toBe('分析');

    insertLegacyRequirement(db, requirement);
    db.delete(projects).where(eq(projects.id, projectId)).run();
    expect(getRequirement(db, projectId, requirement.id)?.projectId).toBe(projectId);
  } finally {
    fixture.close();
  }
});
