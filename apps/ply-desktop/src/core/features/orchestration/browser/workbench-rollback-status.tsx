import { Button, Input, Select } from '@ply/ui/react/primitives';
import { useState } from 'react';
import { candidateSetSchema, commitSchema } from '../api/plugins/schemas';
import type { WorkbenchAction, WorkbenchDetail } from '../api/workbench-contract';
import { refKey } from '../api/workflow-state';
import { workbenchDate } from './workbench-evidence';
import { WorkbenchField, WorkbenchTextarea } from './workbench-plan-editor';

const cleanupLabels = {
  pending: '待清理',
  cleaned: '已回收',
  absent: '工作树已不存在',
} as const;

function MainlineRevertForm({
  detail,
  projects,
  busy,
  onSubmit,
}: {
  detail: WorkbenchDetail;
  projects: ReadonlyMap<string, string>;
  busy: boolean;
  onSubmit: (action: WorkbenchAction) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [repositoryId, setRepositoryId] = useState('');
  const [deliveryId, setDeliveryId] = useState('');
  const [mergedCommit, setMergedCommit] = useState('');
  const [revertCommit, setRevertCommit] = useState('');
  const [note, setNote] = useState('');
  const { state } = detail;
  const candidates = new Map(
    state?.artifacts.map((artifact) => [refKey(artifact.ref), artifact.value])
  );
  const signed = new Set(
    state?.decisions
      .filter((decision) => decision.kind === 'accepted')
      .map((decision) => decision.deliveryId)
  );
  const deliveries = state?.deliveries.filter((delivery) => signed.has(delivery.id)) ?? [];
  const targets = detail.projects.filter(
    (project) =>
      project.targetBranch &&
      deliveries.some((delivery) => {
        const ref =
          delivery.candidate ??
          Object.values(delivery.outputs)
            .flat()
            .find((ref) => ref.kind === 'repo.commit');
        if (!ref) return false;
        const value = candidates.get(refKey(ref));
        return (
          candidateSetSchema
            .safeParse(value)
            .data?.candidates.some(
              (candidate) => candidate.repositoryId === project.repositoryId
            ) || commitSchema.safeParse(value).data?.repositoryId === project.repositoryId
        );
      })
  );
  if (!targets.length) return null;
  if (!open)
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        登记主干撤销
      </Button>
    );
  const repository = targets.find((item) => item.repositoryId === repositoryId);
  const eligible = deliveries
    .filter((delivery) => {
      const ref =
        delivery.candidate ??
        Object.values(delivery.outputs)
          .flat()
          .find((ref) => ref.kind === 'repo.commit');
      if (!ref) return false;
      const value = candidates.get(refKey(ref));
      return (
        candidateSetSchema
          .safeParse(value)
          .data?.candidates.some((candidate) => candidate.repositoryId === repositoryId) ||
        commitSchema.safeParse(value).data?.repositoryId === repositoryId
      );
    })
    .reverse();
  return (
    <form
      aria-label="登记主干撤销"
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !repositoryId || !deliveryId || !note.trim()) return;
        if (
          await onSubmit({
            kind: 'record-revert',
            repositoryId,
            deliveryId,
            mergedCommit,
            revertCommit,
            note,
          })
        ) {
          setOpen(false);
          setMergedCommit('');
          setRevertCommit('');
          setNote('');
        }
      }}
    >
      <p className="text-sm">
        先在目标分支完成并提交撤销，再登记已发生的变更。工作台只核对和记录，不会代为修改主干。
      </p>
      <div className="flex flex-wrap gap-2">
        <Select.Root
          value={repositoryId || null}
          onValueChange={(id) => {
            setRepositoryId(id ?? '');
            setDeliveryId('');
          }}
        >
          <Select.Trigger
            aria-label="撤销的仓库"
            className="border-transparent bg-background-secondary"
          >
            {repository
              ? (projects.get(repository.repositoryId) ?? repository.projectId) +
                ' · ' +
                repository.targetBranch
              : '选择仓库'}
          </Select.Trigger>
          <Select.Content>
            {targets.map((project) => (
              <Select.Item key={project.repositoryId} value={project.repositoryId}>
                {projects.get(project.repositoryId) ?? project.projectId} · {project.targetBranch}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
        <Select.Root value={deliveryId || null} onValueChange={(id) => setDeliveryId(id ?? '')}>
          <Select.Trigger
            aria-label="撤销的签收版本"
            disabled={!eligible.length}
            className="border-transparent bg-background-secondary"
          >
            {deliveryId || '选择已签收交付'}
          </Select.Trigger>
          <Select.Content>
            {eligible.map((delivery) => (
              <Select.Item key={delivery.id} value={delivery.id}>
                {workbenchDate(delivery.createdAt)} · {delivery.id}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </div>
      <WorkbenchField title="原实际合入提交">
        <Input
          bare
          className="bg-background-secondary font-mono"
          required
          pattern="([a-f0-9]{40}|[a-f0-9]{64})"
          value={mergedCommit}
          onChange={(event) => setMergedCommit(event.currentTarget.value)}
        />
      </WorkbenchField>
      <WorkbenchField title="已发生的撤销提交">
        <Input
          bare
          className="bg-background-secondary font-mono"
          required
          pattern="([a-f0-9]{40}|[a-f0-9]{64})"
          value={revertCommit}
          onChange={(event) => setRevertCommit(event.currentTarget.value)}
        />
      </WorkbenchField>
      <WorkbenchField title="撤销原因">
        <WorkbenchTextarea required value={note} onChange={setNote} />
      </WorkbenchField>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={busy || !deliveryId}>
          核对并登记
        </Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => setOpen(false)}>
          取消登记
        </Button>
      </div>
    </form>
  );
}

export function WorkbenchRollbackStatus({
  detail,
  projects,
  busy,
  onSubmit,
  titleById,
}: {
  detail: WorkbenchDetail;
  projects: ReadonlyMap<string, string>;
  busy: boolean;
  onSubmit: (action: WorkbenchAction) => Promise<boolean>;
  titleById: (id: string) => string;
}) {
  const cleanup = detail.rollbackStatus?.cleanup ?? [];
  const reverts = detail.rollbackStatus?.reverts ?? [];
  if (
    !cleanup.length &&
    !reverts.length &&
    (detail.strategy !== 'mainline' ||
      !detail.state?.decisions.some(({ kind }) => kind === 'accepted'))
  ) {
    return null;
  }
  return (
    <section aria-label="工作树与主干回退记录" className="space-y-3">
      {cleanup.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-base font-semibold">工作树回收</h3>
          <ul className="space-y-2">
            {cleanup.map((item) => (
              <li key={item.attemptId + '/' + (item.workspaceId ?? '')} className="text-sm">
                <strong>
                  {titleById(item.nodeId)} · {cleanupLabels[item.status]}
                </strong>
                <p className="text-foreground-muted">{item.reason}</p>
              </li>
            ))}
          </ul>
          {cleanup.some((item) => item.status === 'pending') && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void onSubmit({ kind: 'retry-cleanup' })}
            >
              重新核对待清理工作树
            </Button>
          )}
        </div>
      )}
      {detail.strategy === 'mainline' && (
        <div className="space-y-3">
          {reverts.length > 0 && (
            <>
              <h3 className="text-base font-semibold">主干撤销记录</h3>
              <ul className="space-y-2">
                {reverts.map((entry) => (
                  <li key={entry.repositoryId + entry.revertCommit} className="space-y-1 text-sm">
                    <strong>{projects.get(entry.repositoryId) ?? entry.repositoryId}</strong> ·{' '}
                    {workbenchDate(entry.recordedAt)}
                    <p className="break-all">
                      签收交付 <code>{entry.deliveryId}</code>
                    </p>
                    <p className="break-all">
                      实际合入 <code>{entry.mergedCommit}</code> · 实际撤销{' '}
                      <code>{entry.revertCommit}</code>
                    </p>
                    <p className="whitespace-pre-wrap">{entry.note}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
          <MainlineRevertForm detail={detail} projects={projects} busy={busy} onSubmit={onSubmit} />
        </div>
      )}
    </section>
  );
}
