# Renderer

All paths are relative to `apps/ply-desktop/`.

## Main Entry Points

- `src/renderer/main.tsx`: renderer bootstrap — seeds the wire connection and navigation host,
  creates the app store scope, then mounts React
- `src/renderer/App.tsx`: top-level provider composition
- `src/renderer/app/workspace.tsx`: main post-onboarding shell
- `src/core/primitives/wire/browser/connection.ts`: seeded wire-connection seam
  (`seedWireConnection` / `getWireConnection` / `domainClient`); every slice exposes a typed
  domain client from its `api/` built on `domainClient`
- `src/core/manifests/browser/view-catalog.ts`: aggregated view catalog; view definitions are
  contributed by slices (`contributions/views.ts`) via `defineView` from
  `src/core/primitives/views/`

## App Shell (`src/renderer/app/`)

- `workspace.tsx`, `welcome.tsx` — shell and top-level views (the home view is workbench-owned:
  `src/core/features/workbench/browser/home-view.tsx`)
- `app-menu-events.tsx` — native app menu event wiring
- `app-shutdown-lifecycle.tsx` — quit-confirmation and shutdown-flush handling

Modal and view registration are manifest-owned, not shell-owned:
`src/core/manifests/browser/modal-catalog.ts` and `src/core/manifests/browser/view-catalog.ts`
aggregate slice contributions.

## Feature Areas (`src/core/features/*/browser/`)

Feature-owned React components, hooks, and MobX stores live beside their portable API and Node
implementation. Major browser slices include `tasks`, `projects`, `conversations`, `automations`,
`browser`, `integrations`, `settings`, `skills`, `mcp`, and `library`. Workbench-owned tabs,
sidebar, command palette, and onboarding UI live under `src/core/features/workbench/browser/`.
Cross-slice task-view lifecycle and workspace composition live in
`src/core/features/workbench/api/browser/task-composition.ts` and
`src/core/features/workbench/browser/task-composition-state.ts`; task, project, and workspace
stores expose feature-owned children through scoped-store tokens.

Task children have two explicit lifetimes: lightweight persistent stores survive session teardown
for as long as the task row exists (`task-persistent-stores.ts`), while operational task stores are
disposed when the task session is torn down (`task-scoped-stores.ts`).

Task attention indicators aggregate unseen events from saved Conversations, independently of open
tabs. A successful user close of an ACP chat tab acknowledges its
existing notification through the resource's `onClose` hook; later background events can notify
again. Generic disposal (including snapshot restoration, preview replacement and teardown) only
releases resources. Conversation managers reconcile membership on successful list reloads and
deletion events, preserving membership changes received during an in-flight reload. Stream gaps
invalidate the list so a gap during a reload schedules another fetch. Failed reloads preserve the
current stores. An empty pane can still have background attention, but a task with no Conversations
has no agent status indicator.

Creating a task or adding a conversation to a task opens an ACP chat. Non-ACP agents cannot
be selected for these flows, and saved terminal conversation records are not shown in tasks.
The task terminal drawer remains independent of agent conversations.

The Create Task dialog remembers the submitted initial conversation agent in an app-scoped
memento. On the next open, it preselects and lists that agent first if the current host has it
installed and the agent supports chat. Canceling or submitting without a conversation leaves
the remembered agent unchanged. This does not change the global default agent setting.

Notification clicks wait for the task composition and saved conversation record. Opening through
the pane layout focuses an existing ACP chat across panes; unavailable targets expire without
opening a tab.

The Tasks slice owns current-task workspace activation in its app-scoped
`TaskActivationCoordinator`. It derives activation from navigation, Project context hydration,
Task state, and Host generation readiness. Views and navigation handlers only express which Task
is current; they do not opportunistically provision it. Explicit Retry and Re-provision actions
remain direct user commands.

The main window has one resizable left dock shared by the Requirements, Projects, and Files
tool windows. They stack vertically with independent content viewports. Each bottom toolbar
button toggles only its own window, without navigating the main view or hiding its siblings.
The toolbar remains accessible even when every tool window is hidden. Requirements lists items
across projects and opens their details in the main view. Projects owns the pinned tasks and
project/task tree; Files hosts the active view's optional `sidebar` slot. The project view
browses the original project directory without entering a task. Opening a project file uses the
main panel and the existing file-buffer store, keyed by the original file's host and path.
The task view instead shows its workspace and uses the task scope's stored expansion state.
Detached task windows retain their file-only sidebar.

Feature views, modals, and task tabs are exposed through `contributions/` and aggregated by
`src/core/manifests/browser/browser-contributions.ts` and
`src/core/manifests/browser/task-tab-contributions.ts`.

The command palette uses the same static contribution model. Owning slices export
`PaletteProviderDef` arrays from `contributions/browser/`, and
`src/core/manifests/browser/palette-provider-catalog.ts` aggregates the five providers for
commands, tasks, conversations, files, and projects. The workbench modal only renders
`PaletteController` output. Argumentless commands opt in separately through
`CommandPaletteItemDef` contributions aggregated by
`src/core/manifests/shared/command-palette-catalog.ts`; command matching stays in the renderer,
while task, conversation, and project providers request kind-filtered candidates through the
search slice.

## Shared Renderer Infrastructure (`src/renderer/lib/`)

`src/renderer/lib/` is a thin host shell; portable browser infrastructure lives in
`src/core/primitives/`.

- `runtime/` — bootstrap seeding (`seed-desktop-wire.ts`, `seed-navigation-host.ts`) and the
  renderer-internal aggregate Wire client (`desktop-wire-client.ts`); slices use their own
  domain clients instead
- `modal/modal-renderer.tsx` — renders the active modal from the manifest catalog; modal
  definitions, store, and close guards live in `src/core/primitives/modals/react/`
- `layout/` — workspace layout and right-sidebar composition
- `keybindings/` — keybinding dispatcher mount and browser shortcut forwarding
- `providers/`, `hooks/` — shared providers and hooks (theme and multi-select)

Navigation lives in `src/core/primitives/navigation/`; commands and the palette live in
`src/core/primitives/commands/`, `src/core/primitives/view-scopes/`, and
`src/core/primitives/palette/`. The PTY frontend is owned by the terminals slice
(`src/core/features/terminals/`). Monaco, file rendering, file-tree projection, and
renderer-facing file runtime access are owned by `src/core/features/editor/browser/`.

The renderer error boundary offers a state-preserving Reload app action, collapsible error details,
and a Reset UI state and reload fallback under "Still having trouble?". Reset discards pending
memento writes before clearing saved presentation state (including unsent drafts), and only reloads
once deletion succeeds. A failed reset stays visible above the disclosures so it can be retried.

## Diff Content

Text diffs keep their Monaco editor mounted while both OpenFileStore facets load.
Until a diff is first shown, loading and non-missing errors cover the editor. After that, a
failing or reloading side keeps the last loaded diff visible and read-only under a banner;
editing and saving resume when both facets recover.
Missing Git sides and orphaned buffers render as empty sides for added and deleted files.

## Tests

- Renderer unit tests: `src/renderer/tests/`
- Playwright-backed browser tests: `src/renderer/tests/browser/`

## When Editing Here

- Check `agents/conventions/renderer-patterns.md` for modal, view, PTY frontend, and store patterns.
- Call renderer-main methods through the owning slice's typed domain client.
- Add feature views, modals, and task tabs through the owning slice's contributions.
- The preload bridge (`src/entry/preload.ts`) exposes only `requestWirePort` and
  `getPathForFile`; keep application traffic on Wire.

## ACP Transcript Synchronization

`SessionState.transcript` publishes a coherent `{ generation, historyRevision,
lastCommittedTurnSeq, activeTurn }` snapshot. Generations change when the runtime rebuilds
history, not when a renderer reconnects. Every committed turn and amendment advances the
history revision; live chunks do not. The legacy `activeTurn` model remains available for
older consumers, but new renderers use the coherent snapshot rather than combining independently
coalesced live models.

History pages carry the same position plus half-open coverage (`fromSeq`, `beforeSeq`, with
null denoting an unbounded edge). Chat UI merges only that range, rejects obsolete pages, and
keeps observed outgoing turns visible until authoritative history acknowledges them. Retention
never invents a turn outcome or finalizes running tools. A generation change keeps the old
presentation until replacement history arrives, then discards the old generation even if IDs
repeat. Pending submissions are acknowledged by prompt ID independently of the mounted view.

The conversation store refreshes history on revision changes, including entirely unobserved
turns and direct A-to-B queue handoffs. Refreshes can run while a successor streams and cover
the already loaded range, so pagination and old tool amendments survive catch-up. Initial live
content determines presentation readiness; history, config, usage, plan, terminals, and MCP
metadata must not block displaying it. Optional metadata has safe defaults while loading.
Older runtimes without version metadata use the legacy synchronization path and cannot provide
the same missed-update guarantees.


## Editor language services

See the [LSP runtime README](../../packages/core/src/runtimes/lsp/README.md) for
server setup, architecture, editor integration and testing.

### Project task orchestration

The local Git project page defaults to the dependency board. Each linked worktree owns
exactly one current requirement. The board stacks requirements in one column,
with each workflow always visible and horizontal overflow contained inside its own canvas.
The task list remains an alternate view for task operations; its requirement link scrolls to
the matching workflow. Requirement cards and task rows linked to a worktree show its status,
disk usage, and worktree actions inline. Cleanup and removal still require confirmation.
Switching views keeps the board mounted. The repository overview (including batch workspace
actions) appears directly above the task area. Project settings still open in a dialog.
The submit-requirement dialog also supports creating a task without a workflow; it keeps the
workspace, branch, and initial conversation settings in the same dialog.

On entry, the registry refreshes the repository, not the whole host. Reconciliation
uses actual Git worktrees and registered workspace IDs; external checkouts may initially
be identified by path. Trees without requirements get an empty workflow. Filling that
placeholder keeps its ID; a new independent requirement needs a different worktree. The
project plan lock serializes submission, reconciliation and cascading deletion.
A failed or partial inventory alone is never evidence to erase a requirement.
There is no archive of replaced or deleted requirements.

The desktop `orchestration` Wire domain resolves the project root from its ID and owns
read/modify/write operations on `.ply/orchestration.json`. This is not an app DB schema:
the existing task and conversation registries are used only to resolve the relevant
workspace and session. The board claims an eligible node, creates an attempt-specific ACP
conversation, binds its ID, then sends a correlated prompt with upstream results. Dispatch
is serialized per worktree because ACP providers do not universally enforce read-only roles.
The board reconciles a matching terminal turn before unlocking dependencies; an ACK alone
does not indicate completion. Marking a turn complete is not code approval, Git publication,
or a release operation.

Project task execution defaults to Codex with model `gpt-6.2-sol` and reasoning effort
`medium`. Roles inherit the project execution profile unless given an override. Submission
snapshots the resolved provider and native model/effort options into each node. Opening its
chat and dispatching the task use that same snapshot. Provider availability gates dispatch;
a session reporting different option values is stopped before receiving the task prompt.
