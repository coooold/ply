import { Button, Popover, Textarea } from '@ply/ui/react/primitives';
import { ChevronDown, FolderGit2, Pencil, Trash2, Workflow } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { openModal } from '@core/manifests/browser/modal-api';
import type { WorkbenchDetail } from '../api/workbench-contract';
import { WorkbenchRequirementTitlebarContent } from './workbench-requirement-titlebar';

type EditableField = 'title' | 'goal';

const fieldLabel = { title: '需求标题', goal: '交付目标' };
const fieldLimit = { title: 255, goal: 128_000 };

const inlineText =
  'max-w-full min-w-0 rounded-sm text-left wrap-anywhere focus-visible:outline-2 focus-visible:outline-border-primary';
const editableText =
  'group relative cursor-text px-1 hover:bg-background-secondary focus-visible:bg-background-secondary';
const titleFieldClass = 'box-border h-6 min-w-0 rounded-sm border-0 px-1 py-0 text-sm leading-none';
const editorClass =
  'w-full rounded-sm border-transparent bg-background-secondary focus-visible:outline-2 focus-visible:outline-border-primary';

function useRequirementInlineField({
  field,
  value,
  onSave,
}: {
  field: EditableField;
  value: string;
  onSave: (value: string, previous: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ value: string; previous: string; modified: boolean }>();
  const [unsaved, setUnsaved] = useState<{ value: string; previous: string; reason: string }>();
  const [saving, setSaving] = useState(false);
  const skipBlur = useRef(false);
  const restoreFocus = useRef(false);
  const messageId = useId();
  const label = fieldLabel[field];
  const title = field === 'title';
  const textClass = title
    ? titleFieldClass + ' flex items-center gap-1 text-foreground-muted hover:text-foreground'
    : '-mx-1 text-sm whitespace-pre-wrap';
  const conflict = !saving && unsaved && unsaved.previous !== value;
  const message = saving
    ? '正在保存…'
    : conflict
      ? '该字段已有更新。请核对当前值，再编辑草稿并保存。'
      : unsaved?.reason;

  async function save(next: string, previous: string) {
    setDraft(undefined);
    next = next.trim();
    if (next === previous.trim()) {
      setUnsaved(undefined);
      return;
    }
    if (!next) {
      setUnsaved({ value: '', previous, reason: label + '不能为空，点击重新编辑。' });
      return;
    }
    setSaving(true);
    setUnsaved({ value: next, previous, reason: '' });
    try {
      if (await onSave(next, previous)) {
        setUnsaved(undefined);
      } else {
        setUnsaved({ value: next, previous, reason: '未保存，点击重新编辑或重试。' });
      }
    } finally {
      setSaving(false);
    }
  }

  function onEditorKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      skipBlur.current = true;
      restoreFocus.current = true;
      setDraft(undefined);
      setUnsaved(undefined);
    } else if (title && event.key === 'Enter') {
      event.preventDefault();
      restoreFocus.current = true;
      event.currentTarget.blur();
    }
  }

  const editor = draft && {
    'aria-label': label,
    'data-workbench-inline-editor': '',
    'aria-describedby': message ? messageId : undefined,
    value: draft.value,
    maxLength: fieldLimit[field],
    className: editorClass,
    onKeyDown: onEditorKeyDown,
    onBlur: () => {
      if (skipBlur.current) return;
      if (conflict && !draft.modified) {
        setDraft(undefined);
        return;
      }
      void save(draft.value, draft.previous);
    },
  };

  return (
    <>
      {draft &&
        editor &&
        (title ? (
          <input
            {...editor}
            type="text"
            autoFocus
            className={
              titleFieldClass +
              ' absolute inset-x-0 top-0 w-full appearance-none bg-background-secondary text-foreground focus-visible:outline-2 focus-visible:outline-border-primary'
            }
            onChange={(event) =>
              setDraft({ ...draft, value: event.currentTarget.value, modified: true })
            }
          />
        ) : (
          <Textarea
            {...editor}
            autoFocus
            rows={Math.min(8, Math.max(3, draft.value.split('\n').length))}
            className={editorClass + ' min-h-20 px-1 text-sm'}
            onChange={(event) =>
              setDraft({ ...draft, value: event.currentTarget.value, modified: true })
            }
          />
        ))}
      {/* Keep the title button in flow to size the overlaid input. */}
      {(!draft || title) && (
        <button
          ref={(button) => {
            if (!button || draft || !restoreFocus.current) return;
            restoreFocus.current = false;
            button.focus({ preventScroll: true });
          }}
          type="button"
          title={title ? `编辑${label}：${value}` : '编辑' + label}
          aria-describedby={message ? messageId : undefined}
          aria-disabled={saving || undefined}
          className={
            inlineText + ' ' + editableText + ' ' + textClass + (draft ? ' invisible' : '')
          }
          onPointerDown={(event) => {
            // Keep the other editor focused until click mounts this editor. Otherwise its blur
            // can resize the header between pointer down and click and cancel the field switch.
            if (
              !saving &&
              event.button === 0 &&
              event.currentTarget.ownerDocument.activeElement?.hasAttribute(
                'data-workbench-inline-editor'
              )
            ) {
              event.preventDefault();
            }
          }}
          onClick={() => {
            if (saving) return;
            skipBlur.current = false;
            setDraft({ value: unsaved?.value ?? value, previous: value, modified: false });
          }}
        >
          {title ? (
            <>
              <span className="min-w-0 truncate">{unsaved?.value || value}</span>
              <Pencil
                aria-hidden
                className="size-3 shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
              />
            </>
          ) : (
            <>
              {unsaved?.value || value}
              <Pencil
                aria-hidden
                className="mb-0.5 ml-2 inline size-3 text-foreground-muted opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
              />
            </>
          )}
        </button>
      )}
      {message && (
        <span
          id={messageId}
          role="status"
          className={
            title
              ? 'absolute top-full left-0 z-30 w-max max-w-64 rounded-sm bg-background-secondary-2 px-2 py-1 text-xs wrap-anywhere text-foreground-muted'
              : 'block text-xs text-foreground-muted'
          }
        >
          {message}
          {conflict && (
            <span className="block wrap-anywhere whitespace-pre-wrap">当前值：{value}</span>
          )}
        </span>
      )}
    </>
  );
}

function RequirementDetails({
  detail,
  projects,
  goal,
  onDelete,
  onDeleted,
}: {
  detail: WorkbenchDetail;
  projects: ReadonlyMap<string, string>;
  goal: ReactNode;
  onDelete: (deleteWorktrees: boolean) => Promise<void>;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returningFocus = useRef(false);
  const mode =
    detail.mode === 'legacy'
      ? '旧工作流'
      : detail.state?.template.workflow === 'simple'
        ? '简化流程'
        : '完整工作流';

  async function openDeleteConfirmation() {
    // Let the confirmation return focus to the persistent titlebar trigger.
    returningFocus.current = true;
    trigger.current?.focus({ preventScroll: true });
    returningFocus.current = false;
    setOpen(false);
    const outcome = await openModal('deleteRequirementModal', { title: detail.title, onDelete });
    if (outcome.success) onDeleted();
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(nextOpen, event) => {
        const content = popup.current;
        const active = content?.ownerDocument.activeElement;
        if (!nextOpen && active instanceof HTMLElement && content?.contains(active)) {
          // Keep the preview open while editing; commit the field before an explicit dismissal.
          if (event.reason === 'trigger-hover') {
            event.cancel();
            return;
          }
          if (active.hasAttribute('data-workbench-inline-editor')) active.blur();
          if (event.reason === 'escape-key') {
            // Base UI does not restore focus for previews opened by hover.
            returningFocus.current = true;
            trigger.current?.focus({ preventScroll: true });
            returningFocus.current = false;
          }
        }
        setOpen(nextOpen);
      }}
    >
      <Popover.Trigger
        ref={trigger}
        openOnHover
        delay={150}
        closeDelay={120}
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="shrink-0 border-transparent text-foreground-muted hover:text-foreground"
          />
        }
        onFocus={(event) => {
          if (!returningFocus.current && event.currentTarget.matches(':focus-visible'))
            setOpen(true);
        }}
      >
        需求详情
        <ChevronDown className="size-3.5 shrink-0" aria-hidden />
      </Popover.Trigger>
      <Popover.Content
        ref={popup}
        aria-label="需求详情"
        align="end"
        sideOffset={8}
        initialFocus={false}
        finalFocus={false}
        className="max-h-[var(--available-height)] w-96 max-w-[min(calc(100vw-1.5rem),var(--available-width))] gap-3 overflow-y-auto p-3"
        style={{ borderColor: 'transparent', boxShadow: 'var(--em-shadow-md)' }}
      >
        <div className="space-y-1 px-3">
          <h3 className="text-xs font-medium text-foreground-muted">交付目标</h3>
          {goal}
        </div>
        <div className="space-y-2 rounded-md bg-background-secondary px-3 py-2.5">
          <Popover.Title className="flex items-center gap-2 text-sm font-semibold">
            <Workflow className="size-4 text-foreground-muted" aria-hidden />
            需求详情
          </Popover.Title>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-xs">
            <dt className="text-foreground-muted">流水线模式</dt>
            <dd className="font-medium">{mode}</dd>
            {detail.strategy && (
              <>
                <dt className="text-foreground-muted">交付策略</dt>
                <dd>{detail.strategy === 'mainline' ? '合入主干交付' : '独立分支交付'}</dd>
              </>
            )}
            {detail.template && (
              <>
                <dt className="text-foreground-muted">锁定模板</dt>
                <dd className="wrap-anywhere">
                  {detail.template.id} v{detail.template.version}
                </dd>
              </>
            )}
          </dl>
        </div>
        <div className="space-y-2 px-3">
          <h3 className="flex items-center gap-2 text-xs font-medium text-foreground-muted">
            <FolderGit2 className="size-3.5" aria-hidden />
            关联项目
          </h3>
          {detail.projects.length === 0 ? (
            <p className="text-xs text-foreground-muted">无关联项目</p>
          ) : (
            <ul aria-label="关联项目" className="space-y-3">
              {detail.projects.map((project) => (
                <li key={project.projectId} className="space-y-1.5">
                  <p className="text-sm font-medium wrap-anywhere">
                    {projects.get(project.repositoryId) ?? project.projectId}
                  </p>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-foreground-muted">基线</dt>
                    <dd className="wrap-anywhere">
                      <code>{project.baselineCommit || '未记录'}</code>
                    </dd>
                    <dt className="text-foreground-muted">开发分支</dt>
                    <dd className="wrap-anywhere">
                      <code>{project.integrationBranch || '未记录'}</code>
                    </dd>
                    {project.targetBranch && (
                      <>
                        <dt className="text-foreground-muted">目标分支</dt>
                        <dd className="wrap-anywhere">
                          <code>{project.targetBranch}</code>
                        </dd>
                      </>
                    )}
                    {!!project.modules?.length && (
                      <>
                        <dt className="text-foreground-muted">模块</dt>
                        <dd className="wrap-anywhere">{project.modules.join('、')}</dd>
                      </>
                    )}
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-foreground-destructive hover:text-foreground-destructive"
            onClick={() => void openDeleteConfirmation()}
          >
            <Trash2 className="size-3.5" aria-hidden />
            删除需求
          </Button>
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

export function WorkbenchRequirementHeader({
  detail,
  projects,
  onSave,
  onDelete,
  onDeleted,
}: {
  detail: WorkbenchDetail;
  projects: ReadonlyMap<string, string>;
  onSave: (field: EditableField, value: string, previous: string) => Promise<boolean>;
  onDelete: (deleteWorktrees: boolean) => Promise<void>;
  onDeleted: () => void;
}) {
  const goalLocked = !!detail.state?.attempts.length;
  const saveQueue = useRef(Promise.resolve());

  function save(field: EditableField, value: string, previous: string) {
    // The server updates title and goal with one shared revision. A fast move
    // between fields must use the previous save's committed revision.
    const next = saveQueue.current.then(() => onSave(field, value, previous));
    saveQueue.current = next.then(
      () => {},
      () => {}
    );
    return next;
  }

  // Keep both editor states above the popover, so a failed save can be retried after reopening it.
  const title = useRequirementInlineField({
    field: 'title',
    value: detail.title,
    onSave: (value, previous) => save('title', value, previous),
  });
  const goal = useRequirementInlineField({
    field: 'goal',
    value: detail.goal,
    onSave: (value, previous) => save('goal', value, previous),
  });

  return (
    <>
      <WorkbenchRequirementTitlebarContent kind="details">
        <span className="shrink-0 text-sm text-foreground-passive" aria-hidden>
          /
        </span>
        <h2 className="relative min-w-0">{title}</h2>
      </WorkbenchRequirementTitlebarContent>
      <WorkbenchRequirementTitlebarContent kind="actions">
        <RequirementDetails
          detail={detail}
          projects={projects}
          onDelete={onDelete}
          onDeleted={onDeleted}
          goal={
            goalLocked ? (
              <p className="text-sm wrap-anywhere whitespace-pre-wrap">{detail.goal}</p>
            ) : (
              goal
            )
          }
        />
      </WorkbenchRequirementTitlebarContent>
    </>
  );
}
