# Providers

## Supported Agents

Only Codex (`codex`) and Claude Code (`claude`) ship, and both support ACP.
`packages/plugins/src/agents/types.ts` defines the supported IDs for shared
consumers; `packages/plugins/src/agents/registry.ts` registers their implementations.

Old provider IDs remain readable in stored history. Do not translate an old
conversation, automation, or plan into a different Agent at launch. An obsolete
default Agent preference alone falls back to Claude Code for new conversations.

## Provider Metadata Includes

- provider metadata and icon assets
- PATH host dependency definitions and optional self-update argv descriptors
- prompt delivery behavior
- auto-approve, ACP, hooks, MCP, model, session, trust, and plugin capabilities

## Agent Hooks And Notifications

Agent activity, completion, and attention states come from explicit hooks or plugins
installed by the `tui-agents` runtime in `packages/core/src/runtimes/tui-agents/`. ply
does not infer agent status from terminal output. If a provider has no hook/plugin integration
for an event, the renderer should not show or notify an inferred status for that event.

ACP conversations project agent status from runtime session summaries. Pending permission
requests and form elicitations set `awaiting-input`, including requests already present on first
observation. Resolving the final request restores `working` if generation continues and the
session is not cancelling. The task and conversation indicators consume this projected status.

Agents that use ACP form elicitation can ask structured questions during an active turn. The
requirement workflow marks the node bound to that conversation as awaiting an answer and opens
that chat directly. A question dialog opens only in the focused chat and presents one question
at a time. When the adapter declares a text field for a custom choice, it appears on selecting
Other; its value is returned under the original field ID. Grouping uses adapter metadata, never
field names. Closed enums and typed input without a companion retain their declared constraints.
Deferring the dialog keeps
its answers editable; submitting or declining resolves the original ACP call, so the same turn
can continue without sending a second prompt. Tool
permissions remain a separate interaction. Pending questions belong to the active session and
are cleared when it is stopped or when a provider-declared deadline expires. Plain chat text and
providers that do not send ACP form elicitation do not produce question cards. The local patch
for codex-acp 1.13.1 treats an omitted autoResolutionMs like null (no timeout); an explicit
deadline still applies. Remove it once the upstream adapter handles both forms.

Background requirement authoring is different: a generic Agent task returns structured business
questions with suggested answers rather than holding a CLI call open. The requirement detail collects the answers and
submits them with the latest draft to the next authoring task.

Provider-injected transcript notifications are normalized by the provider plugin, not by the
Markdown renderer. Claude monitor envelopes become passive `notification` items; they do not open
user turns, settle foreground work, or mark an idle session as generating. Task envelopes with a
tool identity and an explicit known status continue to update subagent state. Missing or unknown
statuses must not default to running. Incomplete or unrecognized envelopes remain readable message
text: chat-ui renders HTML/XML nodes literally instead of dropping them or executing markup.

Shipped hook integrations install into user-global provider configuration, never into a task
worktree. The provider behavior resolves its root from the same allowlisted environment passed to
the CLI, including provider-specific home overrides and XDG/APPDATA conventions. Paths returned by
hook and file-drop behaviors are relative to that root. `scope: 'workspace'` remains available as
an extension escape hatch, but no built-in provider uses it.

Managed config entries include an ply hook-config version marker. On session startup the
installer checks the complete expected entry set before taking a per-root write lock, checks again
under the lock, and writes only when missing or stale. Existing JSON or TOML that cannot be parsed
is left untouched and reported through logging. Global hooks are harmless in sessions outside
ply: their commands exit successfully when the ply hook server environment is absent.
On Windows each hook command is a single `powershell.exe ... -EncodedCommand` call, because agents
run hooks through Git Bash, cmd.exe or PowerShell. Do not wrap it in `cmd.exe /c` or add
`/`-style switches, redirects, or quotes: Git Bash rewrites `/c` into a path, and cmd.exe then
reads the hook payload from stdin as commands.

Claude Code resolves its config root from `CLAUDE_CONFIG_DIR` or `~/.claude`;
Codex uses `CODEX_HOME` or `~/.codex`. The agent details UI gets read-only
installed/pending status through the host's `agent-config` runtime.

## Provider API Keys

ply passes provider API keys through to the agent CLIs it spawns. The allowlisted agent
environment in `packages/core/src/primitives/agent-env/api/index.ts` is the single source of truth
for which variables reach a spawned agent.

## Provider Runtime Notes

- Host dependencies are resolved by the host-scoped `HostDependencies` Wire component.
  Provider plugins declare PATH-only definitions (`binaryNames`, install guidance, and optional
  update argv). Runtimes receive only the narrow resolver contract and must not infer package
  managers, fetch latest versions, or keep a second executable cache.
- Agent list/status reads observe the demand-driven dependency snapshot; they must not force a
  full refresh. Explicit overlapping desktop refreshes share one request, and independent provider
  PATH probes run concurrently so Windows lookup latency does not accumulate across every provider.
- Install command metadata stays sudo-free and declares an elevation policy. Commands that always
  require elevation are wrapped by the host-dependency runtime, while npm-style `on-failure`
  commands first run with user privileges and may be explicitly retried with passwordless sudo
  after a permission-classified failure. Homebrew and user-local installers must remain
  `never`-elevated.
- A provider self-update command runs directly as argv against the selected PATH binary. There is no
  interpolated shell command and no uninstall/install lifecycle in provider metadata. Future managed
  sources such as Nix should add new source and selection variants without changing runtime spawn
  injection.
- Executable selection belongs to the host-dependency runtime. Auto follows the plugin's binary
  names on the host PATH; a saved path or CLI-name override resolves independently of discovery.
  The resolver accepts an optional proposed selection, so validation and startup share one
  operation and implementation. Invalid overrides block launch and
  never fall back to Auto. Settings save only after validation, and failed saves retain the previous
  selection. Existing path-selection JSON remains valid; CLI selections add a `kind: 'cli'` variant
  with a `command` field. Overrides accept executable files or PATH names; use a wrapper script for
  commands with arguments, such as `srt claude`.
- Claude uses deterministic `--session-id` values for conversation isolation.
- Static plugin model catalogs supply suggestions before a conversation starts. Keep their IDs
  compatible with the provider's ACP catalog and terminal model flag. Preserve saved IDs that are
  absent from the static suggestions; only the live ACP catalog can determine whether a chat
  selection is unsupported on that host.
- Codex ACP exposes collaboration mode separately from permission mode. The ACP runtime maps the
  provider-owned `collaboration_mode` config category to the chat composer's Default/Plan selector
  and persists that selection with the conversation; filesystem and approval controls remain in
  the existing permission-mode selector.
- Agents that cannot receive an automated initial prompt via argv or stdin declare `pty-only`
  prompt delivery. Their TUI opens without an initial prompt, and automation flows exclude them
  unless they also support ACP.
- `packages/core/src/runtimes/tui-agents/` owns hook ingestion, hook config/plugin installation, and the agent state LiveModel. `src/main/core/agent-status/` projects those runtime states into the conversation SQLite/cache state, while `src/services/notifications/` turns deliverable agent events into the persisted notification feed, batched sound delivery, and Electron OS notifications over the desktop Wire contract.

## Changing A Supported Provider

1. update its implementation in `packages/plugins/src/agents/impl/`
2. update allowlisted agent env vars in `packages/core/src/primitives/agent-env/api/index.ts` if needed
3. add or update hook/plugin installation and parsing in the provider plugin if the provider
   supports explicit events; `tui-agents` installs and hosts those hooks at runtime
4. validate PATH dependency behavior through the `HostDependencies` component and resolver contract
5. add or update tests for any non-standard behavior
