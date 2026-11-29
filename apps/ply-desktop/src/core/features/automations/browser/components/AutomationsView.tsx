import { EmptyState } from '@ply/ui/react/components';
import {
  CollectionToolbar,
  CollectionView,
  PageLayout,
  useQueryListSource,
} from '@ply/ui/react/patterns';
import { Button, Dialog, Sheet, toast } from '@ply/ui/react/primitives';
import { Plus, X } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useLayoutEffect, useRef, useState } from 'react';
import { modalScope } from '@core/features/workbench/contributions/scopes';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import type { Automation } from '@core/primitives/automations/api';
import { confirmRegistry, useChordKeydown } from '@core/primitives/keybindings/browser';
import { useCloseGuard } from '@core/primitives/modals/react/use-close-guard';
import { cn } from '@core/primitives/styling/browser/cn';
import { enabled, hidden, type ViewScopeImpl } from '@core/primitives/view-scopes/api';
import { scopes } from '@core/primitives/view-scopes/browser';
import { useViewScope, ViewScopeInstanceProvider } from '@core/primitives/view-scopes/react';
import { formatAutomationError } from '../automation-run-format';
import type { BuiltinAutomationTemplate } from '../automation-template';
import {
  createAutomationsListView,
  type AutomationsListViewModel,
} from '../automations-list-model';
import { emptyStateAutomationTemplates } from '../builtin-catalog';
import { useAutomations, useDeleteAutomation, useUpdateAutomation } from '../use-automations';
import { AutomationDetailView } from './AutomationDetailView';
import { AutomationRow } from './AutomationRow';
import { AutomationTemplatesEmptyState } from './AutomationTemplatesEmptyState';
import { CreateAutomationView } from './CreateAutomationView';

export function AutomationsView({
  automationId,
  onAutomationChange,
  onCloseModal,
}: {
  automationId?: string;
  onAutomationChange: (automationId: string | undefined, mode?: 'select') => void;
  onCloseModal?: () => void;
}) {
  const automations = useAutomations();
  const update = useUpdateAutomation();
  const destroy = useDeleteAutomation();
  const [creating, setCreating] = useState(false);
  const [initialTemplate, setInitialTemplate] = useState<BuiltinAutomationTemplate | undefined>();
  const [pendingDelete, setPendingDelete] = useState<Automation | null>(null);
  const openConfirm = useOpenModal('confirmActionModal');

  const source = useQueryListSource(automations, (rows: Automation[]) => rows);
  const [view] = useState(() => createAutomationsListView(source));

  const hasAutomations = (automations.data?.length ?? 0) > 0;

  const liveAutomation = automationId
    ? (automations.data?.find((a) => a.id === automationId) ?? null)
    : null;
  const sheetOpen = liveAutomation !== null || creating;
  const sheetScope = {
    'modal.close': () => ({ execute: closeSheet }),
    'app.confirm': () => ({
      availability: () => (confirmRegistry.current?.isEnabled() ? enabled : hidden),
      execute: () => confirmRegistry.current?.trigger(),
    }),
  } satisfies ViewScopeImpl<typeof modalScope>;
  const { attachRef: attachSheetRef, instance: sheetScopeInstance } = useViewScope(
    modalScope(),
    sheetScope
  );

  useLayoutEffect(() => {
    if (!sheetOpen || !sheetScopeInstance) return;
    return scopes.activateCapture(sheetScopeInstance);
  }, [sheetOpen, sheetScopeInstance]);

  function closeSheet() {
    onAutomationChange(undefined);
    setCreating(false);
    setInitialTemplate(undefined);
  }

  function openCreateSheet(template?: BuiltinAutomationTemplate) {
    setInitialTemplate(template);
    setCreating(true);
  }

  function handleToggleEnabled(automation: Automation, enabled: boolean) {
    void update.mutateAsync({ id: automation.id, patch: { enabled } });
  }

  function handleDelete(automation: Automation) {
    setPendingDelete(automation);
    closeSheet();
  }

  function handleSheetOpenChangeComplete(open: boolean) {
    if (open || !pendingDelete) return;

    // The sheet is modal and makes sibling portals inert. Wait until it has fully closed before
    // opening the global confirmation dialog so that the dialog remains interactive.
    const automation = pendingDelete;
    setPendingDelete(null);
    void openConfirm({
      title: '删除自动化',
      description: `“${automation.name}”及其运行记录将永久删除。`,
      confirmLabel: 'Delete',
    }).then((outcome) => {
      if (outcome.success) {
        void destroy.mutateAsync(automation.id).catch((error) => {
          onAutomationChange(automation.id);
          toast.error('Could not delete automation', {
            description: formatAutomationError(error),
          });
        });
      } else if (outcome.error.reason === 'explicit') {
        onAutomationChange(automation.id);
      }
    });
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      {onCloseModal ? (
        <>
          <Dialog.Title className="sr-only">自动化</Dialog.Title>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon
            aria-label="关闭自动化"
            className="absolute top-2 right-2 z-20 bg-background [-webkit-app-region:no-drag]"
            onClick={onCloseModal}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
          <SheetCloseGuard active={sheetOpen} />
        </>
      ) : (
        <div className="h-6 shrink-0 [-webkit-app-region:drag]" />
      )}
      <div
        className={cn(
          'mx-auto grid min-h-0 w-full flex-1 grid-cols-1',
          !onCloseModal && 'max-w-4xl'
        )}
      >
        <div
          className={cn(
            'relative min-h-0 w-full min-w-0 overflow-y-auto',
            onCloseModal ? 'pr-12 pl-4' : 'px-8'
          )}
        >
          <div className={cn('flex w-full flex-col', onCloseModal ? 'gap-4 py-4' : 'gap-8 py-8')}>
            {!onCloseModal && (
              <PageLayout.Header title="自动化" description="按计划在项目中运行代理" />
            )}
            <view.Root>
              {/* With zero automations the templates render on the page background —
                  the tiles are cards themselves, so no list card should wrap them. */}
              {!hasAutomations && !automations.isLoading && !automations.isError ? (
                <div className="flex w-full flex-col gap-3">
                  <AutomationsToolbar view={view} onNewAutomation={() => openCreateSheet()} />
                  <AutomationTemplatesEmptyState
                    templates={emptyStateAutomationTemplates}
                    onSelectTemplate={openCreateSheet}
                  />
                </div>
              ) : (
                <CollectionView
                  view={view}
                  renderRow={(automation) => (
                    <AutomationRow
                      automation={automation}
                      onToggleEnabled={(enabled) => handleToggleEnabled(automation, enabled)}
                    />
                  )}
                  estimateSize={68}
                  toolbar={
                    <AutomationsToolbar view={view} onNewAutomation={() => openCreateSheet()} />
                  }
                  onItemClick={(automation) => onAutomationChange(automation.id, 'select')}
                  // The slot element is built on every render even though it only
                  // shows on error — guard so a null error is never formatted.
                  errorSlot={
                    automations.isError ? (
                      <EmptyState
                        bare
                        label="无法加载自动化。"
                        description={formatAutomationError(automations.error)}
                      />
                    ) : undefined
                  }
                  emptySlot={<EmptyState bare label="未找到匹配的自动化。" />}
                />
              )}
            </view.Root>
          </div>
        </div>
      </div>
      <Sheet.Root
        open={sheetOpen}
        onOpenChange={(open) => !open && closeSheet()}
        onOpenChangeComplete={handleSheetOpenChangeComplete}
      >
        <Sheet.Content ref={attachSheetRef} className="[-webkit-app-region:no-drag]">
          <ViewScopeInstanceProvider instance={sheetScopeInstance}>
            {creating && (
              <CreateAutomationView
                onClose={closeSheet}
                onSaved={closeSheet}
                initialTemplate={initialTemplate}
              />
            )}
            {liveAutomation && (
              <AutomationDetailView
                automation={liveAutomation}
                onClose={closeSheet}
                onDelete={handleDelete}
                onToggleEnabled={handleToggleEnabled}
              />
            )}
          </ViewScopeInstanceProvider>
        </Sheet.Content>
      </Sheet.Root>
    </div>
  );
}

function SheetCloseGuard({ active }: { active: boolean }) {
  // Outside clicks must not dismiss the parent at the same time as the sheet.
  useCloseGuard(active);
  return null;
}

const AutomationsToolbar = observer(function AutomationsToolbar({
  view,
  onNewAutomation,
}: {
  view: AutomationsListViewModel;
  onNewAutomation: () => void;
}) {
  const search = view.useSearch();
  const searchRef = useRef<HTMLInputElement>(null);
  useChordKeydown('Mod+F', (event) => {
    const input = searchRef.current;
    if (!input || !(event.target instanceof Element)) return;
    if (input.closest('[role="dialog"]') !== event.target.closest('[role="dialog"]')) return;
    event.preventDefault();
    input.focus();
  });
  return (
    <CollectionToolbar.Root>
      <CollectionToolbar.Search
        ref={searchRef}
        value={search.query}
        onValueChange={search.setQuery}
        placeholder="搜索自动化…"
      />
      <CollectionToolbar.Spacer />
      <CollectionToolbar.Group>
        <Button variant="primary" className="shrink-0 whitespace-nowrap" onClick={onNewAutomation}>
          <Plus className="h-3.5 w-3.5" />
          新建自动化
        </Button>
      </CollectionToolbar.Group>
    </CollectionToolbar.Root>
  );
});
