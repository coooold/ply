# Worktrees

## Main Files

- `packages/core/src/runtimes/workspace-registry/` (creation pipeline, lifecycle steps, activation)
- `packages/core/src/runtimes/scripts/` (lifecycle script execution)
- `packages/core/src/runtimes/host-settings/` (per-host defaults)
- `src/core/features/workspaces/` (desktop wire controllers and UI)
- `.emdash.json`

## Current Behavior

- task worktrees are created under the project's DB-backed worktree directory setting
- branch prefix defaults to `emdash` and is configurable in app settings
- generated task branch names use the configured prefix plus a random suffix by default; app repository settings can disable only the random suffix
- worktree creation is managed by the project provider pattern
- creation runs a fast foreground pipeline (`inspect → resolve-base → add-worktree → verify`);
  the base ref is fetched only when it is not locally resolvable
- registry verbs that wait on host work with no fixed bound (creation, activation, deactivation,
  removal, update, step retry, usage, artifact cleaning) declare `callTimeoutMs: 0` in the
  contract, so desktop, automation, and workspace-server callers wait for the result instead
  of timing out after 30s; a lost connection still fails the call
- a `createWorktree` for a workspace whose creation is still running joins that run (same
  result, no second git pipeline); completed and interrupted creations replay as before
- when a stale git registration (worktree directory deleted out-of-band) blocks the requested
  path or branch, `inspect` runs `git worktree prune`; locked registrations are kept, and
  working-tree files are never deleted (removing by path could hit a concurrent recreation)
- newly created task branches use `git worktree add --no-track`; the selected base ref is a
  starting point, not the branch's upstream
- gitignored files named in `preservePatterns` are copied from the repository into the new
  worktree as a durable background step, using copy-on-write (`cp -c` on APFS,
  `--reflink=auto` on Linux) with a plain-copy fallback; nothing is copied without
  configured patterns
- there are no built-in preserve defaults: the `.env` family is no longer copied
  automatically — projects that relied on it must add `preservePatterns` (behavior
  change in workspace-lifecycle-v2; `excludePatterns` was removed at the same time and
  stale keys are silently ignored)
- branch publication carries the resolved project `pushRemote` as an explicit durable target;
  a successful push establishes that remote's same-named branch as upstream
- branch publication and ref freshening run as durable background steps; a failed push surfaces
  as a "branch not pushed" task state with a manual retry
- Workspaces-view disk usage is measured by the registry: one walk per workspace, shared by
  concurrent callers and cached for 5 minutes; a workspace nested inside another one measured in
  the same request counts only in its own row; closing the view cancels walks still running

## Workbench requirement creation

- From the Requirements sidebar, open the requirement intake window and enter an idea or a full
  public document URL. Select a baseline branch in each participating repository.
- Submission starts an isolated, read-only analysis. It prepares a title, a brief
  goal, and a repository-specific integration branch name. Previewing or cancelling
  creates no requirement, branch, or worktree.
- Confirmation uses the reviewed baseline commits and template version. The brief
  retains the supplied content (extracted text for a public URL) for later workflow
  stages, separately from the generated goal. For private documents, paste the text.

## Legacy orchestrated requirement submissions

- Use the application-wide Requirements view, not the project task page. Select the
  project and its original Git branch, then submit a description or a public HTTP(S)
  link. The source reference records whether the branch is local or remote; it does
  not change when the project's default branch changes.
- A background naming Agent analyzes the text before saving the independent requirement.
  The Requirements view shows the analysis and its result or retry. The Agent
  does not receive the repository checkout, requires a verified read-only or
  planning permission mode, and stops instead of approving tool permission requests.
  Public links are read without browser credentials or scripts; for private or
  client-rendered pages that cannot be read, paste the relevant description instead.
- The app validates the Agent's title and slug, then suggests
  `YYMMDD-<category>-<slug>` using the desktop's local date at submission.
  Default categories are `feat` (idea), `spec` (document), `fix` (bug), and `task`
  (custom template); template `branchPrefix` overrides the category. Submission does not
  create a task, a branch, or a worktree.
- A workflow node becomes its own project task when first opened or started. The first
  node creates a worktree from the saved source branch without pushing it; later nodes in
  that requirement reuse the checkout so they can see work that has not been committed.
  If the saved branch is unavailable at initial creation, do not substitute another branch.
- Requirements and their node links live in the desktop SQLite database.
  `.ply/orchestration.json` holds only workflow templates, roles, and execution defaults.
  Deleting a requirement does not delete project tasks or Git data, and removing a task
  or worktree does not delete its parent requirement.

## `.emdash.json`

`.emdash.json` stores optional shareable project settings. Supported runtime keys:

- `preservePatterns` (gitignored files deliberately carried into new worktrees; empty unless configured)
- `scripts.prepare`
- `scripts.setup`
- `scripts.run`
- `scripts.teardown`
- `shellSetup` (per-workspace override of the host-settings default; the per-project DB
  field was retired)

Base project settings are DB-backed Project Settings, not runtime `.emdash.json` keys:

- `worktreeDirectory`
- `defaultBranch`
- `baseRemote`
- `pushRemote`
- `tmux`

Host-local project settings are stored by the workspace registry and are not written to
`.emdash.json`:

- `env` (variables injected into new task terminals, lifecycle scripts, and TUI/ACP agent
  processes; ply-owned `EMDASH_*` task metadata takes precedence)

Host-level defaults (`shellSetup`, `worktreeRoot`, `tmux`) live in the host-settings
runtime (`packages/core/src/runtimes/host-settings/`), stored as a JSON file in the
host's emdash data directory and editable from the machines/system settings UI.
Precedence is per-project DB override, then host settings, then app defaults.

## Rules

- do not hardcode worktree paths; use service helpers
- use lifecycle config for repo-specific bootstrap and teardown behavior
- `scripts.prepare` is blocking and runs after the workspace exists but before task providers,
  conversations, setup scripts, or run scripts start; keep it idempotent
- `scripts.prepare`, `scripts.setup`, and `scripts.run` wait for the background artifact copy to
  settle before running, since they may consume preserved files
- `scripts.setup` and `scripts.run` are runtime-triggered after `scripts.prepare` succeeds; they do
  not block task readiness
- lifecycle scripts execute in the dedicated scripts runtime
  (`packages/core/src/runtimes/scripts/`) on the host: PTY-backed, one run per
  (workspace, script), with provenance (`activation`/`manual`/`retry`), per-run timeouts,
  and a stop verb; the workspace registry observes runs and mirrors them into durable
  lifecycle steps for the Activity timeline
- project environment variables are resolved by the workspace registry and passed explicitly to
  every launch path; exports performed by one lifecycle shell do not mutate sibling or later
  processes
- `shellSetup` runs inside each PTY before the interactive shell starts; the workspace's
  `.emdash.json` value overrides the host-settings default. Lifecycle commands and `shellSetup`
  are opaque strings run together in the default shell selected by the host-owned runtime at
  execution time; repository authors own their portability.
- tmux wrapping has an app level default but is also project-configurable in Project Settings
  and affects PTY lifecycle behavior. It is always disabled for local Windows sessions without
  deleting the stored preference.
- `preservePatterns` never copies tracked files or `.emdash.json`
