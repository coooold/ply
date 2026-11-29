import { splitPanePanelId } from '@core/features/tasks/contributions/mementos';
import type { MementoLayoutStorage } from '@core/primitives/mementos/browser';

/**
 * Drops every persisted panel-layout entry that references a destroyed
 * split-pane group, so a later re-split (new group id) starts fresh from
 * defaults instead of accreting dead entries.
 *
 * Storage entry keys are library-internal
 * (`react-resizable-panels:${groupId}:${panelIds...}`), so an entry
 * references the pane group iff its `pane:${paneGroupId}` panel id appears as
 * a `:`-delimited segment. Pane group ids are UUIDs of fixed length, so a
 * substring match cannot hit a different group.
 */
export function deleteSplitPaneLayoutEntries(
  storage: Pick<MementoLayoutStorage, 'deleteEntry'>,
  entryKeys: readonly string[],
  paneGroupId: string
): void {
  const needle = `:${splitPanePanelId(paneGroupId)}`;
  for (const key of entryKeys) {
    if (key.includes(needle)) storage.deleteEntry(key);
  }
}
