import type { ExternalListSource } from '@ply/ui/react/patterns';
import { observable, runInAction } from 'mobx';
import { describe, expect, it } from 'vitest';
import {
  AGENTS_SECTION_INSTALLED,
  AGENTS_SECTION_RECOMMENDED,
  createAgentsListView,
  type AgentListItem,
} from './agents-list-model';

const agents = [
  { id: 'opencode', name: 'OpenCode', status: 'available' },
  { id: 'codex', name: 'Codex', status: 'missing' },
  { id: 'claude', name: 'Claude Code', status: 'available' },
] satisfies AgentListItem[];

function externalSource<T extends AgentListItem>(items: () => T[]): ExternalListSource<T> {
  return { kind: 'external', items, status: () => 'idle' };
}

describe('createAgentsListView', () => {
  it('groups supported agents by availability and hides removed agents', () => {
    const view = createAgentsListView(externalSource(() => agents));

    expect(view.store.sections?.map((section) => section.key)).toEqual([
      AGENTS_SECTION_INSTALLED,
      AGENTS_SECTION_RECOMMENDED,
    ]);
    expect(view.store.sections?.map((section) => section.items.map((item) => item.name))).toEqual([
      ['Claude Code'],
      ['Codex'],
    ]);
  });

  it('drops sections with no agents', () => {
    const view = createAgentsListView(
      externalSource(() => agents.filter((agent) => agent.status === 'missing'))
    );

    expect(view.store.sections?.map((section) => section.key)).toEqual([
      AGENTS_SECTION_RECOMMENDED,
    ]);
  });

  it('searches by name across every section, preserving section order', () => {
    const view = createAgentsListView(externalSource(() => agents));
    const search = (query: string) => {
      view.store.search!.setQuery(query);
      return view.store.sections?.map((section) => section.items.map((item) => item.name));
    };

    expect(search('o')).toEqual([['Claude Code'], ['Codex']]);
    expect(search('CLAUDE')).toEqual([['Claude Code']]);
    expect(search('nothing')).toEqual([]);
    expect(search('')).toEqual([['Claude Code'], ['Codex']]);
  });

  it('re-derives when the observable source changes', () => {
    const box = observable.box<AgentListItem[]>([], { deep: false });
    const view = createAgentsListView(externalSource(() => box.get()));

    expect(view.store.orderedIds).toEqual([]);
    runInAction(() => box.set([{ id: 'claude', name: 'Claude', status: 'available' }]));
    expect(view.store.orderedIds).toEqual(['claude']);
  });
});
