import { WorkspaceIcon, type WorkspaceIconStatus } from '@ply/ui/react/components';
import { Button, DropdownMenu, Tooltip } from '@ply/ui/react/primitives';
import {
  AlertTriangleIcon,
  ClockIcon,
  EllipsisIcon,
  FileDiffIcon,
  FolderOpenIcon,
  GitBranchIcon,
  HardDriveIcon,
  PackageIcon,
  Trash2Icon,
  type LucideIcon,
} from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { formatDiffLineCount } from '@core/primitives/formatting/browser/format-diff-line-count';
import { formatBytes } from '@core/primitives/formatting/browser/formatBytes';
import { cn } from '@core/primitives/styling/browser/cn';
import {
  workspaceRemovalNeedsAttention,
  type ProjectWorkspaceGitStats,
  type ProjectWorkspaceRow,
  type ProjectWorkspaceUsage,
} from '@core/primitives/workspaces/api';
import { GitStatsCell } from './git-stats-cell';
import { PathIssueSummaryPill, RemovalSummaryPill } from './workspace-pills';

type RepositoryHeaderProps = {
  project: { id: string; name: string };
  rootRow: ProjectWorkspaceRow;
  rows: readonly ProjectWorkspaceRow[];
  status: WorkspaceIconStatus;
  usage: ProjectWorkspaceUsage | undefined;
  gitStats: ProjectWorkspaceGitStats | undefined;
  loadingUsage: boolean;
  loadingGitStats: boolean;
  warnings: readonly string[];
  onDelete(): void;
  actionDisabledReason?: string;
  compact?: boolean;
};

export function RepositoryHeader(props: RepositoryHeaderProps) {
  if (props.compact) return <CompactRepositoryHeader {...props} />;

  const {
    project,
    rootRow,
    rows,
    status: healthStatus,
    usage,
    gitStats,
    loadingUsage,
    loadingGitStats,
    warnings,
    onDelete,
    actionDisabledReason,
  } = props;

  return (
    <section className="rounded-lg border border-border bg-background-secondary/40 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <WorkspaceIcon type="repository" status={healthStatus} size="2.75rem" />
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-semibold text-foreground">{project.name}</h2>
              {healthStatus !== 'idle' && (
                <span className={runtimeStatusPillClass(healthStatus)}>
                  {runtimeStatusLabel(healthStatus)}
                </span>
              )}
              <PathIssueSummaryPill rows={rows} className="px-2" />
              <RemovalSummaryPill rows={rows} className="px-2" />
            </div>
            <div className="mt-0.5 truncate text-xs text-foreground-muted">{rootRow.path}</div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-foreground-muted">
              <span>{rootRow.branch ?? 'No branch'}</span>
              <span>
                <GitStatsCell stats={gitStats} loading={loadingGitStats} />
              </span>
              <span>{usageLabel(usage, loadingUsage)}</span>
              {usage && <span>{formatBytes(usage.artifactBytes)} artifacts</span>}
              <span>{syncLabel(rootRow.lastObservedAt)}</span>
            </div>
          </div>
        </div>
        <RepositoryActions onDelete={onDelete} actionDisabledReason={actionDisabledReason} />
      </div>
      <WorkspaceScanWarnings warnings={warnings} />
    </section>
  );
}

const compactStatusLabels: Record<WorkspaceIconStatus, string> = {
  active: '运行中',
  idle: '空闲',
  'setting-up': '正在初始化',
  'tearing-down': '正在清理',
  error: '异常',
};

function CompactRepositoryHeader({
  project,
  rootRow,
  rows,
  status,
  usage,
  gitStats,
  loadingUsage,
  loadingGitStats,
  warnings,
  onDelete,
  actionDisabledReason,
}: RepositoryHeaderProps) {
  const pathIssues = rows.flatMap(({ path, pathIssue, workspaceId }) =>
    pathIssue ? [{ path, issue: pathIssue, key: `${workspaceId ?? path}:${path}` }] : []
  );
  const pendingCount = rows.filter((row) => row.pendingRemoval).length;
  const failedCount = rows.filter(workspaceRemovalNeedsAttention).length;
  const hasAlerts = pathIssues.length > 0 || pendingCount > 0 || warnings.length > 0;
  const syncedAt = rootRow.lastObservedAt ? Date.parse(rootRow.lastObservedAt) : null;
  const syncDetail =
    syncedAt === null
      ? '尚未同步'
      : Number.isFinite(syncedAt)
        ? `最近同步：${new Date(syncedAt).toLocaleString('zh-CN')}`
        : '同步时间未知';
  const usageDetail = loadingUsage ? '正在统计磁盘占用…' : '暂无磁盘占用数据';

  return (
    <div
      data-slot="repository-summary-bar"
      className="flex h-10 min-w-0 items-center gap-2 bg-background-secondary px-2"
    >
      <div className="min-w-12 flex-1">
        <Tooltip.Root>
          <Tooltip.Trigger
            render={
              <h2
                tabIndex={0}
                className="inline-flex max-w-full items-center gap-1.5 rounded text-sm text-foreground-muted [-webkit-app-region:no-drag] focus-visible:outline-2 focus-visible:outline-offset-2"
              />
            }
          >
            <WorkspaceIcon
              type="repository"
              status={status}
              size={20}
              className="shrink-0"
              aria-hidden
            />
            <span className="truncate">{project.name}</span>
          </Tooltip.Trigger>
          <Tooltip.Content className="max-w-80 wrap-anywhere">
            {project.name} · 工作区状态：{compactStatusLabels[status]}
          </Tooltip.Content>
        </Tooltip.Root>
      </div>
      <div className="flex min-w-0 [scrollbar-width:none] items-center gap-1 overflow-x-auto px-0.5 py-1 [-webkit-app-region:no-drag]">
        <SummaryMetric
          icon={FolderOpenIcon}
          label="仓库路径"
          detail={`仓库路径：${rootRow.path}`}
        />
        <SummaryMetric
          icon={GitBranchIcon}
          label="当前分支"
          detail={rootRow.branch ? `当前分支：${rootRow.branch}` : '没有当前分支'}
        />
        <CompactGitStats stats={gitStats} loading={loadingGitStats} />
        <SummaryMetric
          icon={HardDriveIcon}
          label="磁盘占用"
          detail={usage ? `磁盘占用：${formatBytes(usage.totalBytes)}` : usageDetail}
        >
          {usage ? formatBytes(usage.totalBytes) : loadingUsage ? '…' : '—'}
        </SummaryMetric>
        {usage && (
          <SummaryMetric
            icon={PackageIcon}
            label="产物占用"
            detail={`产物占用：${formatBytes(usage.artifactBytes)}`}
          >
            {formatBytes(usage.artifactBytes)}
          </SummaryMetric>
        )}
        <SummaryMetric icon={ClockIcon} label="同步时间" detail={syncDetail} />
      </div>
      {hasAlerts && (
        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          {pathIssues.length > 0 && (
            <SummaryMetric
              icon={FolderOpenIcon}
              label="路径异常"
              className="text-foreground-warning"
              detail={
                <div className="flex flex-col gap-1">
                  <div>{pathIssues.length} 个路径异常</div>
                  <ul>
                    {pathIssues.map(({ path, issue, key }) => (
                      <li key={key}>
                        {path}：{issue.kind === 'prunable' ? 'Git 记录已失效' : '目录不存在'}
                        {issue.reason && `（原始诊断：${issue.reason}）`}
                      </li>
                    ))}
                  </ul>
                </div>
              }
            >
              {pathIssues.length}
            </SummaryMetric>
          )}
          {pendingCount > 0 && (
            <SummaryMetric
              icon={Trash2Icon}
              label="工作树移除状态"
              className={failedCount ? 'text-foreground-destructive' : 'text-foreground-warning'}
              detail={
                failedCount
                  ? `${pendingCount} 个待移除的工作树，其中 ${failedCount} 个移除失败`
                  : `正在移除 ${pendingCount} 个工作树`
              }
            >
              {pendingCount}
            </SummaryMetric>
          )}
          {warnings.length > 0 && (
            <SummaryMetric
              icon={AlertTriangleIcon}
              label="扫描警告"
              className="text-foreground-warning"
              detail={
                <div className="flex flex-col gap-1">
                  <div>工作区扫描有 {warnings.length} 条警告</div>
                  <div>原始诊断：{warnings.join(' ')}</div>
                </div>
              }
            >
              {warnings.length}
            </SummaryMetric>
          )}
        </div>
      )}
      <RepositoryActions compact onDelete={onDelete} actionDisabledReason={actionDisabledReason} />
    </div>
  );
}

function CompactGitStats({
  stats,
  loading,
}: {
  stats: ProjectWorkspaceGitStats | undefined;
  loading: boolean;
}) {
  const changed = stats && (stats.added || stats.removed || stats.ahead || stats.behind);
  return (
    <SummaryMetric
      icon={FileDiffIcon}
      label="Git 更改"
      detail={
        stats
          ? `Git 更改：新增 ${stats.added} 行、删除 ${stats.removed} 行；领先 ${stats.ahead} 个提交、落后 ${stats.behind} 个提交`
          : loading
            ? '正在统计 Git 更改…'
            : '暂无 Git 更改统计'
      }
    >
      {stats ? (
        changed ? (
          <>
            {stats.added > 0 && (
              <span className="text-foreground-diff-added">
                +{formatDiffLineCount(stats.added)}
              </span>
            )}
            {stats.removed > 0 && (
              <span className="text-foreground-diff-deleted">
                -{formatDiffLineCount(stats.removed)}
              </span>
            )}
            {stats.ahead > 0 && <span>↑{formatDiffLineCount(stats.ahead)}</span>}
            {stats.behind > 0 && <span>↓{formatDiffLineCount(stats.behind)}</span>}
          </>
        ) : (
          '0'
        )
      ) : loading ? (
        '…'
      ) : (
        '—'
      )}
    </SummaryMetric>
  );
}

function SummaryMetric({
  icon: Icon,
  label,
  detail,
  className,
  children,
}: {
  icon: LucideIcon;
  label: string;
  detail: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <span
            role="img"
            tabIndex={0}
            aria-label={label}
            className={cn(
              'inline-flex h-7 shrink-0 items-center gap-1 rounded px-1 text-xs leading-none whitespace-nowrap tabular-nums text-foreground-muted focus-visible:outline-2 focus-visible:-outline-offset-2',
              className
            )}
          />
        }
      >
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {children}
      </Tooltip.Trigger>
      <Tooltip.Content className="max-w-80 wrap-anywhere">{detail}</Tooltip.Content>
    </Tooltip.Root>
  );
}

function RepositoryActions({
  compact,
  onDelete,
  actionDisabledReason,
}: Pick<RepositoryHeaderProps, 'compact' | 'onDelete' | 'actionDisabledReason'>) {
  const disabledReasonId = useId();
  const label = compact ? '工作区操作' : 'Workspace actions';
  const trigger = (
    <DropdownMenu.Trigger
      render={
        <Button
          type="button"
          variant="ghost"
          size={compact ? 'sm' : 'xs'}
          icon
          aria-label={label}
          className={compact ? 'shrink-0 [-webkit-app-region:no-drag]' : undefined}
        />
      }
    >
      <EllipsisIcon className={compact ? 'size-3.5' : undefined} aria-hidden />
    </DropdownMenu.Trigger>
  );

  return (
    <DropdownMenu.Root>
      {compact ? (
        <Tooltip.Root>
          <Tooltip.Trigger render={trigger} />
          <Tooltip.Content>{label}</Tooltip.Content>
        </Tooltip.Root>
      ) : (
        trigger
      )}
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item
          variant="destructive"
          disabled={!!actionDisabledReason}
          aria-describedby={actionDisabledReason ? disabledReasonId : undefined}
          onClick={onDelete}
        >
          <Trash2Icon aria-hidden />
          {compact ? '删除所有可移除的工作树' : 'Delete'}
        </DropdownMenu.Item>
        {actionDisabledReason && (
          <span id={disabledReasonId} className="sr-only">
            {actionDisabledReason}
          </span>
        )}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

function usageLabel(usage: ProjectWorkspaceUsage | undefined, loading: boolean): string {
  if (usage) return formatBytes(usage.totalBytes);
  return loading ? 'Loading usage...' : 'Usage unavailable';
}

function syncLabel(lastObservedAt: string | undefined): string {
  if (!lastObservedAt) return 'Not synced yet';
  const timestamp = Date.parse(lastObservedAt);
  if (!Number.isFinite(timestamp)) return 'Sync time unknown';
  const elapsedMs = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return 'Synced just now';
  if (minutes < 60) return `Synced ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Synced ${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `Synced ${days}d ago`;
}

function runtimeStatusLabel(status: WorkspaceIconStatus): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'setting-up':
      return 'Setting up';
    case 'tearing-down':
      return 'Tearing down';
    case 'error':
      return 'Error';
    case 'idle':
      return 'Idle';
  }
}

function WorkspaceScanWarnings({ warnings }: { warnings: readonly string[] }) {
  if (warnings.length === 0) return null;
  return (
    <div className="mt-3 flex items-start gap-2 rounded-md border border-border-warning bg-background-warning px-3 py-2 text-xs text-foreground-warning">
      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="font-medium">Workspace scan completed with warnings</div>
        <div className="truncate text-foreground-warning/80">{warnings.join(' ')}</div>
      </div>
    </div>
  );
}

function runtimeStatusPillClass(status: WorkspaceIconStatus): string {
  const base = 'rounded-full border px-2 py-0.5 text-[10px] tracking-wide uppercase';
  switch (status) {
    case 'active':
      return `${base} border-border-success text-foreground-success`;
    case 'setting-up':
      return `${base} border-border-info text-foreground-info`;
    case 'tearing-down':
      return `${base} border-border-warning text-foreground-warning`;
    case 'error':
      return `${base} border-border-destructive text-foreground-destructive`;
    case 'idle':
      return base;
  }
}
