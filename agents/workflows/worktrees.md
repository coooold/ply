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
  worktree as a durable background step, using copy-on-write (`/bin/cp -c` on macOS,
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
  goal, and a `YYMMDD-<category>-<slug>` integration branch name that does not
  conflict with known refs or an existing requirement in that repository. Previewing
  or cancelling creates no requirement, branch, or worktree.
- Confirmation uses the reviewed baseline commits and template version. The latest
  requirement template retains the original input separately from the generated goal.
  Preview can summarize anonymously readable public pages; for private documents,
  paste the relevant text. Full requirements research is started separately after creation.
  The simplified development template skips intake analysis.

## 历史项目编排

- 项目设置不再配置编排模板、角色或执行默认值；请使用全局「设置 → 流程编排」和需求工作台。
- 需求工作台保留桌面 SQLite 中已有的需求、节点产出与有效任务链接，不再接受旧式提交或派发节点。
- 应用不再读取或写入已有的 `.ply/orchestration.json`，也不会自动删除它或派生的任务与工作树。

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

## Reuse `vendor` in new worktrees on macOS

1. Populate `vendor/` in the project's main checkout once. The source checkout and target
   branches should ignore `/vendor/` in Git, rather than track its contents.
2. Add `vendor` as a line in **Project Settings → Preserve patterns**, or append
   `"vendor"` to `preservePatterns` in the main checkout's `.emdash.json`. Use the directory
   itself, not `vendor/**`. The personal list replaces the team list, so include any other
   patterns you still need when editing it.
3. Keep the main checkout and worktrees on the same APFS volume to get CoW. ply uses the
   macOS system copy tool regardless of `PATH`; across volumes or when cloning is unavailable,
   files can still be copied normally. Editing a cloned file does not change the source file.
4. Make `scripts.prepare` (or the existing initialization script) skip initialization only
   when the copied dependencies are valid for the target checkout. For example, write a stamp
   inside `vendor/` after a successful install and compare it against the current dependency
   inputs (manifests, lockfiles, and toolchain where relevant). Rebuild on a missing or mismatched
   stamp; the existence of the directory alone is not enough when branches differ.

The background copy runs for new worktrees, and activation waits for it to settle before running
`prepare`. ply does not modify or automatically skip project scripts.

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
