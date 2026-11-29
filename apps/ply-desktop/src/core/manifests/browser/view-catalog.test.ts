import { describe, expect, it } from 'vitest';
import { automationsViewDef } from '@core/features/automations/contributions/views';
import { requirementsViewDef } from '@core/features/orchestration/contributions/views';
import { projectViewDef } from '@core/features/projects/contributions/views';
import { settingsViewDef } from '@core/features/settings/contributions/views';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import { homeViewDef } from '@core/features/workbench/contributions/views';
import { viewCatalog } from './view-catalog';

describe('viewCatalog', () => {
  it('contains exactly the current application view ids', () => {
    expect(viewCatalog.defs.map(({ id }) => id)).toEqual([
      'home',
      'automations',
      'requirements',
      'project',
      'task',
      'settings',
    ]);
  });

  it('accepts missing params for empty and all-optional schemas', () => {
    expect(homeViewDef.safeRef(undefined)).toBeDefined();
    expect(homeViewDef.safeRef({})).toBeDefined();
    expect(automationsViewDef.safeRef(undefined)).toBeDefined();
    expect(automationsViewDef.safeRef({})).toBeDefined();
    expect(settingsViewDef.safeRef(undefined)).toBeDefined();
    expect(settingsViewDef.safeRef({})).toBeDefined();
  });

  it('validates optional view params against their declared literals', () => {
    expect(automationsViewDef.safeRef({ automationId: 'automation-1' })).toBeDefined();
    expect(automationsViewDef.safeRef({ automationId: 1 })).toBeUndefined();
    expect(settingsViewDef.safeRef({ tab: 'browser' })).toBeDefined();
    expect(settingsViewDef.safeRef({ tab: 'unknown' })).toBeUndefined();
  });

  it('opens only a specific requirement and ignores historical project params', () => {
    expect(requirementsViewDef.safeRef(undefined)).toBeUndefined();
    expect(requirementsViewDef.safeRef({})).toBeUndefined();
    expect(requirementsViewDef.safeRef({ projectId: 'p' })).toBeUndefined();
    expect(requirementsViewDef.safeRef({ requirementId: '' })).toBeUndefined();
    expect(requirementsViewDef.safeRef({ projectId: 'p', requirementId: 'r' })?.params).toEqual({
      requirementId: 'r',
    });
    expect(requirementsViewDef({ requirementId: 'r' }).key).toBe('requirements:r');
    expect(projectViewDef.safeRef({ projectId: 'p', focusIntakeId: 'unused' })?.params).toEqual({
      projectId: 'p',
    });
  });

  it('requires the params expected by project and task guards', () => {
    expect(projectViewDef.safeRef({ projectId: 'project-1' })).toBeDefined();
    expect(projectViewDef.safeRef({ projectId: '' })).toBeUndefined();
    expect(projectViewDef.safeRef({ projectId: 1 })).toBeUndefined();
    expect(projectViewDef.safeRef(undefined)).toBeUndefined();

    expect(taskViewDef.safeRef({ projectId: 'project-1', taskId: 'task-1' })).toBeDefined();
    expect(taskViewDef.safeRef({ projectId: 'project-1', taskId: '' })).toBeUndefined();
    expect(taskViewDef.safeRef({ projectId: 'project-1' })).toBeUndefined();
    expect(taskViewDef.safeRef({ projectId: 1, taskId: 'task-1' })).toBeUndefined();
  });

  it('preserves current history identity semantics', () => {
    expect(automationsViewDef({ automationId: 'automation-1' }).key).toBe('automations');
    expect(automationsViewDef({ automationId: 'automation-2' }).key).toBe('automations');
    expect(taskViewDef({ projectId: 'project-1', taskId: 'task-1' }).key).toBe('task:task-1');
    expect(taskViewDef({ projectId: 'project-1', taskId: 'task-2' }).key).toBe('task:task-2');
  });
});
