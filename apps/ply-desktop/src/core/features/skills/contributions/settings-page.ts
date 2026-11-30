import type { SettingsPageTab } from '@core/features/settings/contributions/views';
import {
  defineSettingsPageContribution,
  type SettingsPageContribution,
} from '@core/primitives/settings/api/page-contribution';
import { SkillsPanel } from './browser/SkillsPanel';

export const skillsSettingsPage = defineSettingsPageContribution({
  id: 'skills',
  label: '技能',
  icon: 'brain',
  component: SkillsPanel,
} satisfies SettingsPageContribution<SettingsPageTab>);
