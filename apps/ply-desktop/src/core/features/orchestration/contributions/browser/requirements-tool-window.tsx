import { Button, Spinner, Tooltip } from '@ply/ui/react/primitives';
import { Plus } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import {
  getProjectStore,
  projectDisplayName,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { useNavigate } from '@core/primitives/navigation/browser/navigation-hooks';
import { getNavigation } from '@core/primitives/navigation/browser/navigation-selectors';
import type { WorkbenchSummary } from '../../api/workbench-contract';
import { requirementsViewDef } from '../views';
import { useWorkbenchRequirements } from './use-workbench-requirements';

const filters = [
  { id: 'active', label: '进行中' },
  { id: 'archived', label: '已归档' },
] as const;

export function RequirementsToolWindowActions() {
  const openRequirementIntake = useOpenModal('requirementIntake');
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <Button
            icon
            type="button"
            size="xs"
            variant="ghost"
            aria-label="新增需求"
            onClick={() => void openRequirementIntake({})}
          >
            <Plus aria-hidden />
          </Button>
        }
      />
      <Tooltip.Content>新增需求</Tooltip.Content>
    </Tooltip.Root>
  );
}

export function RequirementsToolWindow() {
  const query = useWorkbenchRequirements();
  const [filter, setFilter] = useState<(typeof filters)[number]['id']>('active');
  const requirements = query.data?.filter(
    ({ status }) => (status === 'archived') === (filter === 'archived')
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1 px-3 pb-2">
      <div role="group" aria-label="按需求状态筛选" className="flex shrink-0 flex-wrap gap-1 px-1">
        {filters.map(({ id, label }) => (
          <Button
            key={id}
            type="button"
            size="xs"
            variant="ghost"
            aria-pressed={filter === id}
            className="aria-pressed:bg-background-2 aria-pressed:text-foreground"
            onClick={() => setFilter(id)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pt-1">
        {query.isPending && (
          <p role="status" className="flex items-center gap-2 text-xs text-foreground-muted">
            <Spinner size="sm" />
            正在读取需求…
          </p>
        )}
        {query.error && (
          <div role="alert" className="space-y-1 text-xs text-foreground-muted">
            <p>无法读取需求：{query.error.message}</p>
            <Button size="xs" variant="ghost" onClick={() => void query.refetch()}>
              重试
            </Button>
          </div>
        )}
        {!query.error && requirements?.length === 0 && (
          <p className="px-1 text-xs text-foreground-muted">
            {filter === 'active' ? '暂无进行中的需求。' : '已完成的需求会显示在这里。'}
          </p>
        )}
        {!!requirements?.length && <RequirementList requirements={requirements} />}
      </div>
    </div>
  );
}

const RequirementList = observer(function RequirementList({
  requirements,
}: {
  requirements: WorkbenchSummary[];
}) {
  const { navigate } = useNavigate();
  const current = getNavigation().currentRef;
  return (
    <ul className="grid min-w-0 gap-0.5">
      {requirements.map((requirement) => {
        const selected =
          current.viewId === requirementsViewDef.id &&
          current.params.requirementId === requirement.id;
        const metadata = [
          requirement.stage,
          requirement.projects
            .map(({ projectId }) => projectDisplayName(getProjectStore(projectId)) ?? projectId)
            .join('、'),
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <li key={requirement.id} className="min-w-0">
            <button
              type="button"
              aria-current={selected ? 'page' : undefined}
              className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1 text-left hover:bg-(--em-surface-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-primary aria-[current=page]:bg-background-2"
              onClick={() => navigate(requirementsViewDef({ requirementId: requirement.id }))}
            >
              <span className="w-full truncate text-sm font-medium" title={requirement.title}>
                {requirement.title}
              </span>
              <span className="w-full truncate text-xs text-foreground-muted" title={metadata}>
                {metadata}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
});
