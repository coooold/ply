import {
  WorkspaceIcon,
  type WorkspaceIconStatus,
  type WorkspaceIconType,
} from '@ply/ui/react/components';
import {
  CollectionToolbar,
  CollectionView,
  CollectionViewCell,
  createTextMatcher,
  type CollectionViewColumn,
} from '@ply/ui/react/patterns';
import { Button, DropdownMenu, RelativeTime, toast, Tooltip } from '@ply/ui/react/primitives';
import { useQueryClient } from '@tanstack/react-query';
import { BrushCleaningIcon, EllipsisIcon, Trash2Icon } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import type { ProjectHostAccess } from '@core/features/projects/api/browser/stores/project-context';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { projectAvailabilityUi } from '@core/manifests/browser/project-availability-ui';
import { formatBytes } from '@core/primitives/formatting/browser/formatBytes';
import type {
  ProjectWorkspaceGitStats,
  ProjectWorkspacePathIssue,
  ProjectWorkspaceRow,
  ProjectWorkspaceUsage,
} from '@core/primitives/workspaces/api';
import { getWorkspacesWireClient } from '../../api/browser/client';
import {
  deleteProjectWorkspaces,
  PROJECT_WORKSPACE_USAGE_QUERY_KEY,
  type WorkspacesScope,
} from '../../api/browser/use-workspace-groups';
import { useWorkspaceRows } from '../../api/browser/use-workspace-rows';
import {
  workspaceRowsHostObservation,
  type JoinedWorkspaceRow,
} from '../../api/browser/workspace-rows';
import { aggregateWorkspaceStatus } from '../../api/browser/workspace-runtime-status';
import { GitStatsCell } from './git-stats-cell';
import { WorkspaceRemovalAttentionPanel } from './removal-attention-panel';
import { RepositoryHeader } from './repository-header';
import { PathIssueChip, RemovalPill } from './workspace-pills';
import { workspaceRowLabel } from './workspace-row-label';
import {
  WorkspacesEmptyState,
  WorkspacesErrorState,
  WorkspacesLoadingState,
  WorkspacesOfflineState,
} from './workspace-states';

/** Exactly what the registry's cleanArtifacts removes and keeps; it never stops sessions. */
const CLEAN_ARTIFACTS_DESCRIPTION =
  'Removes gitignored files, such as dependencies, build output, and caches, from this ' +
  'worktree. Tracked files, uncommitted changes, untracked files, local .env files, and ' +
  "files matching the project's preserve patterns stay, and so do the worktree and its tasks.";

/** One durable script failure (overlay lifecycle step) or a live overlay notice. */
type WorkspaceScriptIssue = {
  script: string;
  outcome: 'failed' | 'timed-out';
  at: number;
  message?: string;
};

type WorkspaceDetailListItem = {
  id: string;
  name: string;
  path: string;
  iconType: WorkspaceIconType;
  status: WorkspaceIconStatus;
  branch?: string;
  gitStats?: ProjectWorkspaceGitStats;
  usage?: ProjectWorkspaceUsage;
  linkedTaskCount: number;
  activeTaskCount: number;
  loadingGitStats: boolean;
  loadingUsage: boolean;
  pendingRemoval: boolean;
  removalNeedsAttention: boolean;
  statusMessage?: string;
  scriptIssues: WorkspaceScriptIssue[];
  pathIssue?: ProjectWorkspacePathIssue;
  row: ProjectWorkspaceRow;
};

type WorkspaceRowActionHandlers = {
  onCleanArtifacts: (item: WorkspaceDetailListItem) => void;
  onDelete: (item: WorkspaceDetailListItem) => void;
};

type WorkspaceRowActionsProps = {
  item: WorkspaceDetailListItem;
  handlers: WorkspaceRowActionHandlers;
  hostActionDisabledReason?: string;
};

export type WorktreeInlineDetails = { status: ReactNode; actions: ReactNode };

function buildDetailColumns(
  handlers: WorkspaceRowActionHandlers,
  hostActionDisabledReason?: string
): CollectionViewColumn<WorkspaceDetailListItem>[] {
  return [
    ...IDENTITY_COLUMNS,
    ...DETAIL_COLUMNS,
    {
      id: 'actions',
      width: '2.5rem',
      cell: (item) => (
        <RowActionsMenu
          item={item}
          handlers={handlers}
          hostActionDisabledReason={hostActionDisabledReason}
        />
      ),
    },
  ];
}

const matchWorktree = createTextMatcher<WorkspaceDetailListItem>((item) => [
  item.name,
  item.path,
  item.branch ?? '',
]);

const IDENTITY_COLUMNS: CollectionViewColumn<WorkspaceDetailListItem>[] = [
  {
    id: 'icon',
    width: '2.25rem',
    cell: (item) => <WorkspaceIcon type={item.iconType} status={item.status} />,
  },
  {
    id: 'name',
    width: 'minmax(0, 1fr)',
    cell: (item) => (
      <CollectionViewCell
        primary={
          <span className="inline-flex min-w-0 items-center gap-2">
            <span className="truncate">{item.name}</span>
            {item.pathIssue && <PathIssueChip issue={item.pathIssue} path={item.path} />}
            <RemovalPill
              pendingRemoval={item.pendingRemoval}
              needsAttention={item.removalNeedsAttention}
              message={item.statusMessage}
            />
            {item.scriptIssues.map((issue) => (
              <ScriptIssueChip key={issue.script} issue={issue} />
            ))}
          </span>
        }
        secondary={item.path}
      />
    ),
  },
];
const DETAIL_COLUMNS: CollectionViewColumn<WorkspaceDetailListItem>[] = [
  {
    id: 'git',
    width: '13rem',
    cell: (item) => (
      <CollectionViewCell
        primary={item.branch ?? 'No branch'}
        secondary={<GitStatsCell stats={item.gitStats} loading={item.loadingGitStats} />}
      />
    ),
  },
  {
    id: 'storage',
    width: '9rem',
    cell: (item) => (
      <CollectionViewCell
        primary={
          item.usage ? formatBytes(item.usage.totalBytes) : item.loadingUsage ? 'Loading...' : '-'
        }
        secondary={
          item.usage
            ? `${formatBytes(item.usage.artifactBytes)} artifacts`
            : item.loadingUsage
              ? 'Scanning artifacts'
              : '-'
        }
      />
    ),
  },
  {
    id: 'tasks',
    width: '10rem',
    cell: (item) => (
      <CollectionViewCell
        primary={formatCount(item.linkedTaskCount, 'Linked task')}
        secondary={formatCount(item.activeTaskCount, 'task active', 'tasks active')}
      />
    ),
  },
];

/**
 * Scope-aware project workspace detail, shared by the settings pages and the
 * project view. The machine-scoped settings wrapper lives in the machines slice,
 * which owns the connection-state lookup.
 */
export const WorkspaceDetailPage = observer(function WorkspaceDetailPage({
  scope,
  host,
  machineName,
  projectId,
  onDeletedAll,
  children,
}: {
  scope: WorkspacesScope;
  host?: ProjectHostAccess;
  machineName?: string;
  projectId: string;
  /** Called after a full successful project-wide delete; settings hosts navigate back, the project tab stays. */
  onDeletedAll?: () => void;
  /** The project page places the repository header and worktree notices in separate slots. */
  children?: (
    repositoryHeader: ReactNode,
    renderTaskWorktreeDetails: (
      workspaceId: string,
      taskId: string
    ) => WorktreeInlineDetails | null,
    workspaceNotices: ReactNode
  ) => ReactNode;
  /** @deprecated The repository summary is now inline. */
  defaultSummaryOpen?: boolean;
}) {
  const openConfirm = useOpenModal('confirmActionModal');
  const queryClient = useQueryClient();
  const liveActionsEnabled = host?.liveAction.kind === 'enabled';
  const hostActionDisabledReason = liveActionsEnabled
    ? undefined
    : projectAvailabilityUi.defaultLiveActionDisabledReason;
  const [worktreeQuery, setWorktreeQuery] = useState('');
  const workspaceRows = useWorkspaceRows({ scope, projectId, enabled: liveActionsEnabled });
  const { workspaceQuery, group, rows, usageQuery } = workspaceRows;
  const observation =
    host?.observe(workspaceRowsHostObservation(rows)) ?? ({ kind: 'unavailable' } as const);
  const rowStatuses = rows.map((row) => row.status);
  const aggregateStatus = aggregateWorkspaceStatus(rowStatuses) satisfies WorkspaceIconStatus;
  const rootJoined = rows.find((joined) => joined.row.kind === 'root') ?? rows[0];
  const rootRow = rootJoined?.row;
  const worktreeItems = rows
    .filter((row) => row !== rootJoined)
    .map((joined) =>
      buildWorktreeItem({
        joined,
        loadingUsage: usageQuery.isLoading || usageQuery.isFetching,
      })
    );
  const trimmedWorktreeQuery = worktreeQuery.trim();
  const visibleWorktreeItems = trimmedWorktreeQuery
    ? worktreeItems.filter((item) => matchWorktree(item, trimmedWorktreeQuery))
    : worktreeItems;
  const itemsById = new Map(
    worktreeItems.flatMap((item) =>
      item.row.workspaceId ? [[item.row.workspaceId, item] as const] : []
    )
  );
  const handleDelete = useCallback(async () => {
    if (!group) return;
    // Tombstoned rows already fold into `canDelete: false` — no second delete.
    const deletableRows = group.workspaces.filter((row) => row.row.canDelete);
    if (deletableRows.length === 0) {
      const pendingCount = group.workspaces.filter((row) => row.pendingRemoval).length;
      toast(pendingCount > 0 ? 'Removal already pending' : 'No deletable workspaces', {
        description:
          pendingCount > 0
            ? 'These workspaces are already being removed.'
            : 'Repository roots cannot be deleted from this view.',
      });
      return;
    }

    const expectedWorkspaces = deletableRows.map(({ row }) => ({
      path: row.path,
      workspaceId: row.workspaceId,
    }));
    const outcome = await openConfirm({
      title: `Delete ${group.project.name} workspaces?`,
      description: `将删除本项目 ${deletableRows.length} 个可移除的工作树（包括已发现的外部工作树）和关联任务。仓库根目录不会被删除。`,
      confirmLabel: 'Delete',
      variant: 'destructive',
      // Unchecked default (spec §7.1): removal keeps conversation records.
      checkbox: { label: 'Delete their conversations too' },
    });

    if (!outcome.success) return;

    try {
      const result = await deleteProjectWorkspaces({
        projectId: group.project.id,
        paths: expectedWorkspaces.map((row) => row.path),
        expectedWorkspaces,
        deleteConversations: outcome.data?.checked ?? false,
      });
      const failed = result.results.filter((row) => !row.success);

      if (failed.length > 0) {
        toast.error(`${result.results.length - failed.length} deleted, ${failed.length} failed`, {
          description: failed[0]?.message,
        });
      } else {
        toast(`Deleted ${deletableRows.length} workspaces`);
        onDeletedAll?.();
      }
    } catch (error) {
      toast.error('Could not delete workspaces', {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, [group, onDeletedAll, openConfirm]);

  const refreshUsage = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: [PROJECT_WORKSPACE_USAGE_QUERY_KEY, projectId],
    });
  }, [projectId, queryClient]);

  const handleCleanArtifacts = useCallback(
    async (item: WorkspaceDetailListItem) => {
      const { projectId, workspaceId } = item.row;
      if (!workspaceId) return;
      const outcome = await openConfirm({
        title: `Clean artifacts for ${item.name}?`,
        description: CLEAN_ARTIFACTS_DESCRIPTION,
        confirmLabel: 'Clean Artifacts',
      });
      if (!outcome.success) return;

      try {
        const client = await getWorkspacesWireClient();
        const result = await client.cleanArtifacts({ projectId, workspaceId });
        if (result.success) {
          toast(`Cleaned artifacts for ${item.name}`);
        } else {
          toast.error('Could not clean artifacts', { description: result.error.message });
        }
      } catch (error) {
        toast.error('Could not clean artifacts', {
          description: error instanceof Error ? error.message : String(error),
        });
      }
      refreshUsage();
    },
    [openConfirm, refreshUsage]
  );

  const handleDeleteRow = useCallback(
    async (item: WorkspaceDetailListItem) => {
      const { row } = item;
      const expected = { path: row.path, workspaceId: row.workspaceId };
      const outcome = await openConfirm({
        title: `Delete ${item.name}?`,
        description: row.hasActiveSessions
          ? '将删除此工作树和关联任务。运行中的会话将停止。'
          : '将删除此工作树和关联任务。',
        confirmLabel: 'Delete',
        variant: 'destructive',
        // Unchecked default (spec §7.1): removal keeps conversation records.
        checkbox: { label: 'Delete their conversations too' },
      });
      if (!outcome.success) return;

      try {
        const result = await deleteProjectWorkspaces({
          projectId: row.projectId,
          paths: [expected.path],
          expectedWorkspaces: [expected],
          deleteConversations: outcome.data?.checked ?? false,
        });
        const failure = result.results.find((entry) => !entry.success);
        if (failure && !failure.success) {
          toast.error('Could not delete workspace', { description: failure.message });
        } else {
          toast(`Deleted ${item.name}`);
        }
        // No cache invalidation for rows: the mirror live model streams the deletion.
      } catch (error) {
        toast.error('Could not delete workspace', {
          description: error instanceof Error ? error.message : String(error),
        });
      }
      refreshUsage();
    },
    [openConfirm, refreshUsage]
  );

  const handlers = useMemo(
    () => ({
      onCleanArtifacts: (item: WorkspaceDetailListItem) => void handleCleanArtifacts(item),
      onDelete: (item: WorkspaceDetailListItem) => void handleDeleteRow(item),
    }),
    [handleCleanArtifacts, handleDeleteRow]
  );
  const columns = useMemo(
    () => buildDetailColumns(handlers, hostActionDisabledReason),
    [handlers, hostActionDisabledReason]
  );

  let repositoryHeader: ReactNode;
  let summaryNotice: ReactNode;
  let removalNotice: ReactNode;
  if (workspaceQuery.isLoading && liveActionsEnabled) {
    summaryNotice = <WorkspacesLoadingState label="Loading workspace" />;
  } else if (workspaceQuery.isError && observation.kind === 'unavailable') {
    summaryNotice = (
      <WorkspacesErrorState error={workspaceQuery.error} title="Could not load workspace." />
    );
  } else if (observation.kind === 'unavailable') {
    summaryNotice = (
      <WorkspacesOfflineState
        title={liveActionsEnabled ? 'Workspace data unavailable' : undefined}
        description={
          liveActionsEnabled
            ? scope.kind === 'local'
              ? 'Workspace data has not been loaded from the Local runtime yet.'
              : `${machineName?.trim() || 'This Machine'} has not provided workspace data yet.`
            : machineName
              ? `${machineName} has not provided a workspace observation yet.`
              : 'Workspace data will appear after live Project access returns.'
        }
      />
    );
  } else if (!group || !rootJoined || !rootRow) {
    summaryNotice = <WorkspacesEmptyState message="Workspace not found." />;
  } else {
    const repositoryRows = rows.map((joined) => joined.row);
    if (observation.kind === 'stale') {
      summaryNotice = (
        <div
          role="status"
          className="rounded-md border border-border-warning bg-background-warning px-3 py-2 text-xs text-foreground-warning"
        >
          Showing the last observed workspace data.{' '}
          {projectAvailabilityUi.defaultLiveActionDisabledReason}
        </div>
      );
    }
    repositoryHeader = (
      <RepositoryHeader
        compact={Boolean(children)}
        project={group.project}
        rootRow={rootRow}
        rows={repositoryRows}
        status={aggregateStatus}
        usage={rootJoined.usage}
        gitStats={rootJoined.gitStats}
        loadingUsage={
          (usageQuery.isLoading || usageQuery.isFetching) && rootRow.pathState === 'measured'
        }
        loadingGitStats={false}
        warnings={group.warnings}
        onDelete={() => void handleDelete()}
        actionDisabledReason={hostActionDisabledReason}
      />
    );
    removalNotice = <WorkspaceRemovalAttentionPanel rows={repositoryRows} />;
  }

  function renderWorktreeActions(item: WorkspaceDetailListItem) {
    return (
      <WorktreeActions
        item={item}
        handlers={handlers}
        hostActionDisabledReason={hostActionDisabledReason}
      />
    );
  }

  if (children) {
    return (
      <Tooltip.Provider delay={150}>
        {children(
          repositoryHeader,
          (workspaceId, taskId) => {
            const item = itemsById.get(workspaceId);
            if (
              observation.kind === 'unavailable' ||
              !item ||
              !item.row.tasks.some((task) => task.taskId === taskId)
            ) {
              return null;
            }
            return { status: <WorktreeStatus item={item} />, actions: renderWorktreeActions(item) };
          },
          <>
            {summaryNotice}
            {removalNotice}
          </>
        )}
      </Tooltip.Provider>
    );
  }

  return (
    <Tooltip.Provider delay={150}>
      <div className="flex min-h-0 flex-col gap-6 pb-4">
        {repositoryHeader ? (
          <div className="flex min-h-0 flex-col gap-3">
            {summaryNotice}
            {repositoryHeader}
            {removalNotice}
          </div>
        ) : (
          summaryNotice
        )}
        {rootRow && group && observation.kind !== 'unavailable' && (
          <section className="flex min-h-0 min-w-0 flex-col gap-3">
            {worktreeItems.length > 0 && (
              <CollectionToolbar.Root>
                <CollectionToolbar.Search
                  value={worktreeQuery}
                  onValueChange={setWorktreeQuery}
                  placeholder="Search worktrees…"
                />
              </CollectionToolbar.Root>
            )}
            <div className="w-full overflow-x-auto">
              <CollectionView
                className={visibleWorktreeItems.length > 0 ? 'min-w-[54rem]' : undefined}
                items={visibleWorktreeItems}
                columns={columns}
                getItemKey={(item) => item.id}
                emptySlot={
                  <WorkspacesEmptyState
                    message={
                      trimmedWorktreeQuery
                        ? 'No worktrees match your search.'
                        : 'No worktrees found.'
                    }
                    className="h-32"
                  />
                }
              />
            </div>
          </section>
        )}
      </div>
    </Tooltip.Provider>
  );
});

function buildWorktreeItem({
  joined,
  loadingUsage,
}: {
  joined: JoinedWorkspaceRow;
  loadingUsage: boolean;
}): WorkspaceDetailListItem {
  const { row } = joined;
  return {
    id: joined.key,
    name: workspaceRowLabel(row),
    path: row.path,
    iconType: 'worktree',
    status: joined.status satisfies WorkspaceIconStatus,
    branch: row.branch,
    gitStats: joined.gitStats,
    usage: joined.usage,
    linkedTaskCount: row.tasks.length,
    activeTaskCount: activeTaskCount(row),
    loadingUsage: loadingUsage && row.pathState === 'measured',
    loadingGitStats: false,
    pendingRemoval: joined.pendingRemoval,
    removalNeedsAttention: joined.removalNeedsAttention,
    statusMessage: joined.statusMessage,
    scriptIssues: workspaceScriptIssues(row),
    ...(row.pathIssue ? { pathIssue: row.pathIssue } : {}),
    row,
  };
}

function WorktreeStatus({ item }: { item: WorkspaceDetailListItem }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-foreground-muted">
      <WorkspaceIcon type="worktree" status={item.status} />
      <span>
        磁盘：
        {item.usage
          ? formatBytes(item.usage.totalBytes)
          : item.loadingUsage
            ? '统计中…'
            : '暂无数据'}
      </span>
      <GitStatsCell stats={item.gitStats} loading={item.loadingGitStats} />
      {item.pathIssue && <PathIssueChip issue={item.pathIssue} path={item.path} />}
      <RemovalPill
        pendingRemoval={item.pendingRemoval}
        needsAttention={item.removalNeedsAttention}
        message={item.statusMessage}
      />
      {item.scriptIssues.map((issue) => (
        <ScriptIssueChip key={issue.script} issue={issue} />
      ))}
    </div>
  );
}

function WorktreeActions({ item, handlers, hostActionDisabledReason }: WorkspaceRowActionsProps) {
  const { canCleanArtifacts, canDelete } = item.row;
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="xs"
        disabled={!canCleanArtifacts || !!hostActionDisabledReason}
        title={hostActionDisabledReason}
        onClick={() => handlers.onCleanArtifacts(item)}
      >
        <BrushCleaningIcon aria-hidden />
        清理产物
      </Button>
      <Button
        type="button"
        variant="secondary"
        size="xs"
        disabled={!canDelete || !!hostActionDisabledReason}
        title={hostActionDisabledReason}
        onClick={() => handlers.onDelete(item)}
      >
        <Trash2Icon aria-hidden />
        删除工作树
      </Button>
    </>
  );
}

function RowActionsMenu({ item, handlers, hostActionDisabledReason }: WorkspaceRowActionsProps) {
  const disabledReasonId = useId();
  const { canCleanArtifacts, canDelete } = item.row;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            icon
            aria-label={`Actions for ${item.name}`}
          />
        }
      >
        <EllipsisIcon aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item
          disabled={!canCleanArtifacts || !!hostActionDisabledReason}
          aria-describedby={hostActionDisabledReason ? disabledReasonId : undefined}
          onClick={() => handlers.onCleanArtifacts(item)}
        >
          <BrushCleaningIcon aria-hidden />
          Clean Artifacts
        </DropdownMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Item
          variant="destructive"
          disabled={!canDelete || !!hostActionDisabledReason}
          aria-describedby={hostActionDisabledReason ? disabledReasonId : undefined}
          onClick={() => handlers.onDelete(item)}
        >
          <Trash2Icon aria-hidden />
          Delete
        </DropdownMenu.Item>
        {hostActionDisabledReason && (
          <span id={disabledReasonId} className="sr-only">
            {hostActionDisabledReason}
          </span>
        )}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

/**
 * One chip per script: the durable lifecycle step (mirror overlay, survives daemon
 * restarts) is the fact of record; a live overlay notice only adds a chip for a
 * script without a durable failure yet — never a duplicate of the same failure.
 */
function workspaceScriptIssues(row: ProjectWorkspaceRow): WorkspaceScriptIssue[] {
  const issues: WorkspaceScriptIssue[] = [];
  for (const script of ['prepare', 'setup', 'run'] as const) {
    const step = row.runtimeOverlay?.lifecycle?.find((entry) => entry.id === script);
    if (step && step.status === 'failed') {
      issues.push({
        script,
        outcome: 'failed',
        at: step.finishedAt ?? step.startedAt ?? 0,
        message: step.message,
      });
    }
  }
  const covered = new Set(issues.map((issue) => issue.script));
  for (const notice of row.runtimeOverlay?.notices ?? []) {
    if (notice.kind !== 'script-failed' || covered.has(notice.script)) continue;
    covered.add(notice.script);
    issues.push({
      script: notice.script,
      outcome: 'failed',
      at: notice.at,
      message: notice.message,
    });
  }
  return issues;
}

function ScriptIssueChip({ issue }: { issue: WorkspaceScriptIssue }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger>
        <span className="shrink-0 rounded-full border border-border-warning px-1.5 py-0.5 text-[10px] tracking-wide text-foreground-warning uppercase">
          {scriptIssueLabel(issue)}
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content className="max-w-80 text-xs">
        {scriptIssueLabel(issue)} <RelativeTime value={issue.at} />
        {issue.message ? `: ${issue.message}` : ''}
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

function scriptIssueLabel(issue: WorkspaceScriptIssue): string {
  const script = issue.script[0]!.toUpperCase() + issue.script.slice(1);
  return `${script} ${issue.outcome === 'timed-out' ? 'timed out' : 'failed'}`;
}

function activeTaskCount(row: ProjectWorkspaceRow): number {
  return row.tasks.filter((task) => task.status === 'in_progress' || task.status === 'review')
    .length;
}

function formatCount(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
