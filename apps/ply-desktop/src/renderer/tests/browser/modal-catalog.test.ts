import type { Result } from '@ply/shared';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { SkillHubSkill } from '@core/features/skills/api/skill-hub';
import { openModal } from '@core/manifests/browser/modal-api';
import { modalCatalog } from '@core/manifests/browser/modal-catalog';
import type { ModalDismissed } from '@core/primitives/modals/react';

const expectedModalIds = [
  'addProjectModal',
  'addRemoteModal',
  'automationsModal',
  'commandPaletteModal',
  'confirmActionModal',
  'confirmExternalLinkModal',
  'conflictDialog',
  'createConversationModal',
  'deleteRequirementModal',
  'deleteTaskModal',
  'devProcessPanelModal',
  'languageServicesDialog',
  'linkConversationModal',
  'projectConfigImportModal',
  'projectSettingsModal',
  'promptModal',
  'quitUnsavedChangesModal',
  'renameProjectModal',
  'renameTaskModal',
  'requirementIntake',
  'settingsModal',
  'shareProjectConfigModal',
  'skillDetailModal',
  'taskModal',
  'unsavedChangesModal',
] as const;

function openUnsavedChangesForTypeTest() {
  return openModal('unsavedChangesModal', {
    fileName: 'README.md',
  });
}

function openSkillDetailForTypeTest(hubSkill: SkillHubSkill) {
  return openModal('skillDetailModal', { hubSkill });
}

describe('modalCatalog', () => {
  it('contains every modal exactly once', () => {
    const catalogIds = modalCatalog.defs.map((definition) => definition.id).sort();

    expect(catalogIds).toEqual([...expectedModalIds].sort());
  });

  it('infers caller props and outcomes from modal ids', () => {
    expectTypeOf<ReturnType<typeof openUnsavedChangesForTypeTest>>().toEqualTypeOf<
      Promise<Result<'save' | 'discard', ModalDismissed>>
    >();
    expectTypeOf<ReturnType<typeof openSkillDetailForTypeTest>>().toEqualTypeOf<
      Promise<Result<void, ModalDismissed>>
    >();
  });
});
