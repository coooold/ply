import { Button } from '@react/primitives/button';
import { cx } from '@styles/utilities/cx';
import {
  ArrowUp,
  ChevronRight,
  CircleAlert,
  Info,
  ListTodo,
  Paperclip,
  ShieldCheck,
  X,
} from 'lucide-react';
import React, { useEffect, useId, useRef, useState } from 'react';
import { DropdownMenu } from '@/react/primitives/dropdown-menu';
import { Popover } from '@/react/primitives/popover';
import { RadioGroup } from '@/react/primitives/radio-group';
import { Select } from '@/react/primitives/select';
import { Tooltip } from '@/react/primitives/tooltip';
import { ComboboxPopover } from '../combobox-popover';
import { McpIcon } from '../mcp-icon/mcp-icon';
import { PromptEditor } from '../prompt-editor/prompt-editor';
import type { PromptEditorModel } from '../prompt-editor/prompt-editor-model';
import type {
  CommandItem,
  ContextMentionProvider,
  MentionItem,
  PromptEditorRef,
  RenderMentionIcon,
} from '../prompt-editor/types';
import { ContextUsageIndicator } from './context-usage-indicator';
import type { ContextUsage } from './context-usage-indicator';
import { PermissionBand } from './permission-band';
import type { ComposerPermissionRequest } from './permission-band';
import { QueuedPromptsBand } from './queued-prompts-band';
import type { ComposerQueuedPrompt } from './queued-prompts-band';
import * as styles from './chat-composer.css';
import { composerThemeScope } from './composer-contract.css';

export type { MentionItem, CommandItem };
export type {
  MentionKind,
  CommandBehavior,
  ContextMentionProvider,
  PromptEditorRef,
  RenderMentionIcon,
} from '../prompt-editor/types';
export type { ContextUsage } from './context-usage-indicator';
export type { ComposerQueuedPrompt } from './queued-prompts-band';

export type ComposerNoticeVariant = 'error' | 'warning' | 'info';

export interface ComposerNotice {
  variant: ComposerNoticeVariant;
  title?: string;
  message: string;
  /** When provided, renders a dismiss button. */
  onDismiss?: () => void;
}

/**
 * Map an ACP stop reason to a composer notice. Returns null for reasons that
 * are not user-facing errors (end_turn, cancelled, unknown). Accepts a plain
 * string so callers can forward the ACP StopReason without this package
 * importing the ACP SDK.
 */
export function stopReasonNotice(reason: string): ComposerNotice | null {
  switch (reason) {
    case 'max_turn_requests':
      return {
        variant: 'error',
        title: 'Turn limit reached',
        message:
          'The agent hit the maximum number of turn requests. Send a new message to continue.',
      };
    case 'max_tokens':
      return {
        variant: 'error',
        title: 'Response truncated',
        message: 'The response was cut off after reaching the maximum token limit.',
      };
    case 'refusal':
      return {
        variant: 'error',
        title: 'Request refused',
        message: 'The agent declined to continue with this request.',
      };
    default:
      return null;
  }
}

// ── Attachment types ──────────────────────────────────────────────────────────

const imageFileExtension = /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp)$/i;

export interface ComposerAttachment {
  id: string;
  name: string;
  /** Absolute or relative path — populated by the host for file-kind attachments. */
  path?: string;
  kind: 'image' | 'file';
  /**
   * Image source for the preview `<img>`. A `data:` URL for dropped images
   * (so the bytes can be forwarded to the agent); needs no `revokeObjectURL`.
   */
  previewUrl?: string;
  /** MIME type of the image (e.g. `image/png`) — used when sending to the agent. */
  mimeType?: string;
}

/**
 * Read a dropped image file into a `ComposerAttachment` with a `data:` URL
 * preview. On read failure the attachment is still created (without
 * `previewUrl`) so the host shows a fallback tile rather than dropping it.
 */
function readImageAttachment(file: File): Promise<ComposerAttachment> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        id: crypto.randomUUID(),
        name: file.name,
        kind: 'image',
        previewUrl: typeof reader.result === 'string' ? reader.result : undefined,
        mimeType: file.type,
      });
    reader.onerror = () =>
      resolve({ id: crypto.randomUUID(), name: file.name, kind: 'image', mimeType: file.type });
    reader.readAsDataURL(file);
  });
}

// ── Model option types ────────────────────────────────────────────────────────

/** Minimal model descriptor the composer needs to render the model selector. */
export interface ComposerModelOption {
  name: string;
  description?: string;
  /** Optional capability metadata shown in the hover card detail. */
  modelFeatures?: {
    contextWindowSize?: number;
    speed?: number;
    intelligence?: number;
  };
}

// ── Effort option types ───────────────────────────────────────────────────────

/** Minimal effort/thought-level descriptor the composer needs to render the effort submenu. */
export interface ComposerEffortOption {
  name: string;
  description?: string;
}

// ── Permission mode option types ──────────────────────────────────────────────

/** Minimal mode descriptor the composer needs to render the permission-mode selector. */
export interface ComposerPermissionModeOption {
  name: string;
  description?: string;
}

/** Minimal collaboration-mode descriptor, such as Codex Default / Plan. */
export interface ComposerCollaborationModeOption {
  name: string;
  description?: string;
}

export interface ComposerMcpServer {
  name: string;
  transport?: string;
  startupError?: string;
}

// ── Agent option types ────────────────────────────────────────────────────────

/** Minimal agent descriptor the composer needs to render the agent selector. */
export interface ComposerAgentOption {
  id: string;
  name: string;
  /**
   * Host-rendered icon — the app's AgentIcon is theme/registry aware, which
   * this package can't reach. Shown with the option and in the locked state.
   */
  icon?: React.ReactNode;
  description?: string;
  /** e.g. not installed — shown but not selectable. */
  disabled?: boolean;
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface ChatComposerProps {
  /** Language for built-in labels. Provider and user content keep their original text. */
  locale?: 'en' | 'zh-CN';
  disabled?: boolean;
  isWorking?: boolean;
  /** False while the session is still starting up. Blocks Send/Enter but keeps the editor typeable. */
  canSubmit?: boolean;
  /** Hide the submit/stop control for draft-only composer surfaces. */
  showSubmitButton?: boolean;
  /** Host-owned serialized editor value. Omit to keep the editor internally managed. */
  value?: string;
  /** Override the idle editor placeholder. Disabled/working placeholders still take precedence. */
  placeholder?: string;

  agentOptions?: ComposerAgentOption[] | null;
  selectedAgent?: string;
  onAgentChange?: (agentId: string) => void;
  /**
   * True once the session has history (any prompt sent). ACP cannot switch
   * agents mid-conversation, so only the current agent is displayed.
   */
  agentLocked?: boolean;

  /** Additional host-owned provider configuration controls. */
  configurationControls?: React.ReactNode;
  modelOptions?: Record<string, ComposerModelOption> | null;
  selectedModel?: string;
  onModelChange?: (modelId: string) => void;

  effortOptions?: Record<string, ComposerEffortOption> | null;
  selectedEffort?: string;
  onEffortChange?: (effortId: string) => void;

  permissionModeOptions?: Record<string, ComposerPermissionModeOption> | null;
  selectedPermissionMode?: string;
  onPermissionModeChange?: (modeId: string) => void;

  collaborationModeOptions?: Record<string, ComposerCollaborationModeOption> | null;
  selectedCollaborationMode?: string;
  onCollaborationModeChange?: (modeId: string) => void;
  mcpServers?: ComposerMcpServer[];

  onSubmit: (text: string) => void;
  /** Called whenever the editor serialized plain text changes. */
  onInputChange?: (text: string) => void;
  /** Called after a mention node is inserted. Raw insertText entries do not trigger this. */
  onMentionInsert?: (item: MentionItem) => void;
  /**
   * Called instead of onSubmit when the user attempts to send while the
   * session is actively working (isWorking === true). Lets the host queue,
   * confirm interruption, or otherwise resolve the conflict.
   * When absent, submit attempts while working are silently ignored.
   */
  onSubmitWhileWorking?: (text: string) => void;
  onStop?: () => void;
  onAttach?: () => void;
  /** Context-window usage data for the toolbar donut indicator. Hidden when null/undefined. */
  contextUsage?: ContextUsage | null;

  /**
   * Host-controlled attachment list. By default the composer creates image
   * attachments itself from drag-drop and forwards them via `onAttachmentsChange`.
   * Hosts can override image handling with `onImageFilesDropped`.
   */
  attachments?: ComposerAttachment[];
  onAttachmentsChange?: (next: ComposerAttachment[]) => void;
  /**
   * Called with pasted or dropped image files before the default data-url attachment path.
   * When supplied, the host owns uploading and adding preview attachments.
   */
  onImageFilesDropped?: (files: File[]) => void;
  /**
   * Called whenever files are dropped onto the composer.
   * The host should resolve real filesystem paths and insert non-image files
   * as path mentions via the `editorApiRef` (using `insertMention`).
   */
  onFilesDropped?: (files: File[]) => void;

  /**
   * Optional ref forwarded to the inner PromptEditor imperative API, giving
   * the host access to `insertMention` (and focus/clear/getText).
   */
  editorApiRef?: React.Ref<PromptEditorRef>;
  /** Conversation-owned editing model. Mutually exclusive with value. The owner clears on submit. */
  model?: PromptEditorModel;

  /**
   * Called when the user clicks an image attachment thumbnail in the preview
   * strip above the editor. Host can use this to open an image viewer dialog.
   */
  onViewImage?: (att: ComposerAttachment) => void;

  /**
   * Preferred: typed provider for @ mention suggestions.
   * When both `mentionProvider` and `queryMentions` are provided,
   * `mentionProvider` takes precedence.
   */
  mentionProvider?: ContextMentionProvider;
  /** Optional host renderer for inline mention pill icons. */
  renderMentionIcon?: RenderMentionIcon;
  /** Legacy: async callback returning @ mention suggestions for the given query. */
  queryMentions?: (query: string) => Promise<MentionItem[]>;
  /** Async callback returning / command suggestions for the given query. */
  queryCommands?: (query: string) => Promise<CommandItem[]>;
  /** Called when a / command with behavior='execute' is selected. */
  onCommand?: (item: CommandItem) => void;
  /** Session-state notice shown flush above the input (e.g. ACP stop reasons). */
  notice?: ComposerNotice | null;
  /**
   * Pending ACP permission request to show in the band above the input.
   * When present, the notice band is replaced by the permission band.
   * Pass null/undefined when no request is pending.
   */
  permissionRequest?: ComposerPermissionRequest | null;
  /** Total number of queued permission requests. Drives the "1 of N" counter. */
  permissionQueueCount?: number;
  /** Called with the chosen optionId when the user resolves a permission request. */
  onResolvePermission?: (optionId: string) => void;

  /** Prompts accepted while the agent is busy and waiting to be sent. */
  queuedPrompts?: ComposerQueuedPrompt[];
  onEditQueuedPrompt?: (id: string, text: string) => void;
  onDeleteQueuedPrompt?: (id: string) => void;
  onReorderQueuedPrompts?: (ids: string[]) => void;
  onSendQueuedPromptNow?: (id: string) => void;
  className?: string;
}

// ── Internal model item type ──────────────────────────────────────────────────

interface ModelItem {
  id: string;
  name: string;
  description?: string;
  modelFeatures?: ComposerModelOption['modelFeatures'];
}

// ── Model detail hover card ───────────────────────────────────────────────────

function ModelDetailCard({ item }: { item: ModelItem }) {
  const { name, description, modelFeatures } = item;
  const hasFeatures =
    modelFeatures &&
    (modelFeatures.contextWindowSize !== undefined ||
      modelFeatures.speed !== undefined ||
      modelFeatures.intelligence !== undefined);

  return (
    <div className={styles.modelDetailCard}>
      <p className={styles.modelDetailName}>{name}</p>
      {description && <p className={styles.modelDetailDesc}>{description}</p>}
      {hasFeatures && (
        <div className={styles.modelDetailFeatures}>
          {modelFeatures?.contextWindowSize !== undefined && (
            <ModelFeatureRow
              label="Context"
              value={formatContextWindow(modelFeatures.contextWindowSize)}
            />
          )}
          {modelFeatures?.speed !== undefined && (
            <ModelFeatureRow label="Speed" value={<BarMeter value={modelFeatures.speed} />} />
          )}
          {modelFeatures?.intelligence !== undefined && (
            <ModelFeatureRow
              label="Intelligence"
              value={<BarMeter value={modelFeatures.intelligence} />}
            />
          )}
        </div>
      )}
    </div>
  );
}

function ModelFeatureRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className={styles.modelDetailRow}>
      <span className={styles.modelDetailLabel}>{label}</span>
      <span className={styles.modelDetailValue}>{value}</span>
    </div>
  );
}

function BarMeter({ value }: { value: number }) {
  const filled = Math.round(Math.max(0, Math.min(1, value)) * 5);
  return (
    <span className={styles.barMeter}>
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} className={i < filled ? styles.barDotFilled : styles.barDotEmpty} />
      ))}
    </span>
  );
}

function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(0)}M tokens`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(0)}K tokens`;
  return `${tokens} tokens`;
}

// ── Notice band ───────────────────────────────────────────────────────────────

function NoticeBand({ notice }: { notice: ComposerNotice }) {
  return (
    <div className={styles.noticeBand({ variant: notice.variant })}>
      <div className={styles.noticeBandBody}>
        <div className={styles.noticeBandHeader}>
          <CircleAlert style={{ width: '0.875rem', height: '0.875rem', flexShrink: 0 }} />
          {notice.title && <p className={styles.noticeBandTitle}>{notice.title}</p>}
        </div>
        <p
          className={cx(styles.noticeBandMessage, notice.title && styles.noticeBandMessageIndented)}
        >
          {notice.message}
        </p>
      </div>
      {notice.onDismiss && (
        <button
          type="button"
          aria-label="Dismiss notice"
          onClick={notice.onDismiss}
          className={styles.noticeDismiss}
        >
          <X style={{ width: '0.875rem', height: '0.875rem' }} />
        </button>
      )}
    </div>
  );
}

// ── Agent selector ────────────────────────────────────────────────────────────

function lockedAgentLabel(name: string, chinese: boolean): string {
  return `${name} — ${chinese ? '对话开始后无法切换代理' : "agents can't be switched after a conversation starts"}`;
}

interface ComposerAgentSelectorProps {
  chinese: boolean;
  options: ComposerAgentOption[];
  selectedId?: string;
  onSelect: (agentId: string) => void;
  locked: boolean;
  disabled: boolean;
}

function ComposerAgentSelector({
  chinese,
  options,
  selectedId,
  onSelect,
  locked,
  disabled,
}: ComposerAgentSelectorProps) {
  const baseId = useId();
  const selected = options.find((option) => option.id === selectedId);
  const groupLabel = chinese ? '选择代理' : 'Select agent';

  if (locked) {
    const label = selected ? lockedAgentLabel(selected.name, chinese) : groupLabel;
    return (
      <Button variant="ghost" size="xs" icon disabled aria-label={label} title={label}>
        {selected?.icon ?? <span className={styles.agentIconPlaceholder} />}
      </Button>
    );
  }

  return (
    <RadioGroup.Root
      layout="inline"
      value={selectedId ?? ''}
      disabled={disabled}
      aria-label={groupLabel}
      onValueChange={(next) => {
        const option = options.find((item) => item.id === next);
        if (option && !option.disabled) onSelect(option.id);
      }}
    >
      {options.map((option, index) => {
        const labelId = `${baseId}-${index}`;
        return (
          <label
            key={option.id}
            className={styles.agentOption}
            title={option.description}
            data-disabled={disabled || option.disabled ? '' : undefined}
          >
            <RadioGroup.Item
              value={option.id}
              disabled={option.disabled}
              aria-labelledby={labelId}
            />
            {option.icon}
            <span id={labelId}>{option.name}</span>
          </label>
        );
      })}
    </RadioGroup.Root>
  );
}

interface ComposerModeItem {
  id: string;
  name: string;
  description?: string;
}

interface ComposerModeSelectProps {
  items: ComposerModeItem[];
  selectedId?: string;
  onChange?: (id: string) => void;
  disabled: boolean;
  isFirst: boolean;
  ariaLabel: string;
  placeholder: string;
  icon: React.ReactNode;
}

function ComposerModeSelect({
  items,
  selectedId,
  onChange,
  disabled,
  isFirst,
  ariaLabel,
  placeholder,
  icon,
}: ComposerModeSelectProps) {
  const selected = items.find((item) => item.id === selectedId) ?? null;

  return (
    <Select.Root
      value={selectedId}
      onValueChange={(id) => {
        if (id !== null) onChange?.(id);
      }}
      disabled={disabled}
    >
      <Select.Trigger
        aria-label={ariaLabel}
        className={isFirst ? styles.permissionModeTrigger : undefined}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.25rem',
            color: selected ? 'var(--em-foreground)' : 'var(--em-foreground-muted)',
            fontSize: 'var(--em-text-xs)',
            lineHeight: 1.25,
          }}
        >
          {icon}
          {selected?.name ?? placeholder}
        </span>
      </Select.Trigger>
      <Select.Content
        align="start"
        width="trigger"
        className={composerThemeScope}
        style={{
          width: 'min(18rem, var(--available-width, 18rem))',
          minWidth: 0,
          maxWidth: '18rem',
        }}
      >
        {items.map((item) => (
          <Select.Item key={item.id} value={item.id}>
            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  fontSize: 'var(--em-text-sm)',
                }}
              >
                {item.name}
              </span>
              {item.description && (
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: 'var(--em-text-xs)',
                    color: 'var(--em-foreground-muted)',
                  }}
                >
                  {item.description}
                </span>
              )}
            </span>
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function ChatComposer({
  locale = 'en',
  disabled = false,
  isWorking = false,
  canSubmit = true,
  showSubmitButton = true,
  value,
  placeholder,
  agentOptions,
  selectedAgent,
  onAgentChange,
  agentLocked = false,
  configurationControls,
  modelOptions,
  selectedModel,
  onModelChange,
  effortOptions,
  selectedEffort,
  onEffortChange,
  permissionModeOptions,
  selectedPermissionMode,
  onPermissionModeChange,
  collaborationModeOptions,
  selectedCollaborationMode,
  onCollaborationModeChange,
  mcpServers = [],
  onSubmit,
  onInputChange,
  onMentionInsert,
  onSubmitWhileWorking,
  onStop,
  onAttach,
  contextUsage,
  attachments = [],
  onAttachmentsChange,
  onImageFilesDropped,
  onFilesDropped,
  editorApiRef,
  model,
  mentionProvider,
  renderMentionIcon,
  queryMentions,
  queryCommands,
  onCommand,
  onViewImage,
  notice,
  permissionRequest,
  permissionQueueCount = 1,
  onResolvePermission,
  queuedPrompts = [],
  onEditQueuedPrompt,
  onDeleteQueuedPrompt,
  onReorderQueuedPrompts,
  onSendQueuedPromptNow,
  className,
}: ChatComposerProps) {
  const chinese = locale === 'zh-CN';
  const mcpFailureCount = mcpServers.filter((server) => server.startupError).length;
  const editorRef = useRef<PromptEditorRef | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [editorText, setEditorText] = useState('');

  // Retain the last notice so its content stays rendered while the band
  // collapses out, letting the exit transition play before unmount.
  const [retainedNotice, setRetainedNotice] = useState<ComposerNotice | null>(notice ?? null);
  useEffect(() => {
    if (notice) setRetainedNotice(notice);
  }, [notice]);

  // Revoke object URLs for image attachments on unmount to avoid leaks.
  // Track the latest attachments in a ref so the unmount cleanup revokes the
  // current set rather than a stale, mount-time snapshot.
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  useEffect(() => {
    return () => {
      attachmentsRef.current.forEach((att) => {
        if (att.kind === 'image' && att.previewUrl) {
          URL.revokeObjectURL(att.previewUrl);
        }
      });
    };
  }, []);

  const handleSubmit = (text: string) => {
    // Allow image-only sends: a message with attachments but no text is valid.
    const hasImages = attachments.some((a) => a.kind === 'image');
    if (!text.trim() && !hasImages) return;
    // While the agent is actively working, route to the host's conflict handler
    // (e.g. queueing or a cancel-and-send confirmation) instead of submitting.
    if (isWorking) {
      onSubmitWhileWorking?.(text);
      return;
    }
    if (disabled || !canSubmit) return;
    onSubmit(text);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const imageFiles = Array.from(e.clipboardData.items).flatMap((item) => {
      if (item.kind !== 'file') return [];
      const file = item.getAsFile();
      if (!file) return [];
      const mimeType = (item.type || file.type).toLowerCase();
      return mimeType.startsWith('image/') || imageFileExtension.test(file.name) ? [file] : [];
    });
    if (imageFiles.length === 0) return;

    if (!e.clipboardData.types.some((type) => type.startsWith('text/'))) e.preventDefault();
    if (onImageFilesDropped) {
      onImageFilesDropped(imageFiles);
    } else if (onAttachmentsChange) {
      const base = attachments;
      void Promise.all(imageFiles.map(readImageAttachment)).then((newAttachments) => {
        onAttachmentsChange([...base, ...newAttachments]);
      });
    }
  };

  // ── Drag-and-drop ───────────────────────────────────────────────────────────

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    // Only clear when leaving the root element itself (not a child).
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragActive(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;

    const imageFiles = files.filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length > 0 && onImageFilesDropped) {
      onImageFilesDropped(imageFiles);
    } else if (imageFiles.length > 0 && onAttachmentsChange) {
      const base = attachments;
      void Promise.all(imageFiles.map(readImageAttachment)).then((newAttachments) => {
        onAttachmentsChange([...base, ...newAttachments]);
      });
    }

    onFilesDropped?.(files);
  };

  // ── Attachment removal ──────────────────────────────────────────────────────

  const removeAttachment = (id: string) => {
    const att = attachments.find((a) => a.id === id);
    if (att?.kind === 'image' && att.previewUrl) {
      URL.revokeObjectURL(att.previewUrl);
    }
    onAttachmentsChange?.(attachments.filter((a) => a.id !== id));
  };

  const imageAttachments = attachments.filter((a) => a.kind === 'image');
  const canQueuePrompt =
    isWorking &&
    !!onSubmitWhileWorking &&
    (editorText.trim().length > 0 || imageAttachments.length > 0);

  // ── Model items ─────────────────────────────────────────────────────────────

  const modelItems: ModelItem[] = modelOptions
    ? Object.entries(modelOptions).map(([id, opt]) => ({ id, ...opt }))
    : [];
  const selectedAgentItem =
    selectedAgent && agentOptions
      ? (agentOptions.find((a) => a.id === selectedAgent) ?? null)
      : null;
  const selectedAgentTitle = selectedAgentItem
    ? agentLocked
      ? lockedAgentLabel(selectedAgentItem.name, chinese)
      : selectedAgentItem.name
    : undefined;

  // ── Effort items ─────────────────────────────────────────────────────────────

  interface EffortItem {
    id: string;
    name: string;
    description?: string;
  }

  const effortItems: EffortItem[] = effortOptions
    ? Object.entries(effortOptions).map(([id, opt]) => ({ id, ...opt }))
    : [];

  const selectedEffortItem =
    selectedEffort !== undefined
      ? (effortItems.find((e) => e.id === selectedEffort) ?? null)
      : null;

  // ── Permission mode items ────────────────────────────────────────────────────

  const permissionModeItems: ComposerModeItem[] = permissionModeOptions
    ? Object.entries(permissionModeOptions).map(([id, opt]) => ({ id, ...opt }))
    : [];
  const collaborationModeItems: ComposerModeItem[] = collaborationModeOptions
    ? Object.entries(collaborationModeOptions).map(([id, opt]) => ({ id, ...opt }))
    : [];
  const collaborationModeIsFirst = modelItems.length === 0 && !agentOptions?.length;
  const permissionModeIsFirst =
    collaborationModeItems.length === 0 && modelItems.length === 0 && !agentOptions?.length;

  const canShowQueuedPrompts =
    queuedPrompts.length > 0 &&
    !!onEditQueuedPrompt &&
    !!onDeleteQueuedPrompt &&
    !!onReorderQueuedPrompts &&
    !!onSendQueuedPromptNow;
  // The permission band takes priority over the notice band.
  const hasBand = canShowQueuedPrompts || !!(permissionRequest ?? notice);
  const shouldHandleSubmitAttempt = !disabled && (isWorking ? !!onSubmitWhileWorking : canSubmit);
  const placeholders = chinese
    ? {
        closed: '会话已关闭',
        followUp: '添加后续消息',
        idle: '发送消息，使用 @ 引用文件或 / 调用命令',
      }
    : {
        closed: 'Session closed',
        followUp: 'Add a follow-up',
        idle: 'Send a message, tag @files or use /commands',
      };
  const resolvedPlaceholder = disabled
    ? placeholders.closed
    : isWorking
      ? placeholders.followUp
      : (placeholder ?? placeholders.idle);

  return (
    <div className={cx(styles.composerRoot, composerThemeScope, className)}>
      {canShowQueuedPrompts && (
        <QueuedPromptsBand
          chinese={chinese}
          prompts={queuedPrompts}
          onEdit={onEditQueuedPrompt}
          onDelete={onDeleteQueuedPrompt}
          onReorder={onReorderQueuedPrompts}
          onSendNow={onSendQueuedPromptNow}
          connectToBandBelow={!!(permissionRequest && onResolvePermission)}
        />
      )}

      {/* Permission band — shown when the agent is awaiting user approval. */}
      {permissionRequest && onResolvePermission && (
        <PermissionBand
          chinese={chinese}
          request={permissionRequest}
          queueCount={permissionQueueCount}
          onResolve={onResolvePermission}
        />
      )}

      {/* Notice band — height + opacity animate on enter/exit via the
          grid-rows 0fr↔1fr technique so add/remove transitions are smooth.
          Hidden when the permission band is active. */}
      {!permissionRequest && (
        <div
          className={cx(
            styles.noticeAnimWrapper,
            notice ? styles.noticeAnimVisible : styles.noticeAnimHidden
          )}
          aria-hidden={!notice}
        >
          <div className={styles.noticeOverflowClip}>
            {retainedNotice && <NoticeBand notice={retainedNotice} />}
          </div>
        </div>
      )}

      <div
        className={styles.composerShell({ hasBand: !!hasBand, dragActive })}
        onPaste={handlePaste}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* Image attachment previews */}
        {imageAttachments.length > 0 && (
          <div className={styles.attachmentStrip}>
            {imageAttachments.map((att) => (
              <div key={att.id} className={styles.attachmentThumb} data-attachment-thumb>
                <button
                  type="button"
                  aria-label={chinese ? `查看图片 ${att.name}` : `View image: ${att.name}`}
                  onClick={() => onViewImage?.(att)}
                  className={styles.attachmentThumbBtn}
                >
                  <img src={att.previewUrl} alt={att.name} className={styles.attachmentThumbImg} />
                </button>
                <button
                  type="button"
                  aria-label={chinese ? `移除 ${att.name}` : `Remove ${att.name}`}
                  onClick={() => removeAttachment(att.id)}
                  className={styles.attachmentRemoveBtn}
                >
                  <X style={{ width: '0.625rem', height: '0.625rem' }} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Editor area */}
        <PromptEditor
          model={model}
          viewportClassName={styles.editorArea}
          ref={(handle) => {
            editorRef.current = handle;
            if (handle) setEditorText(handle.getText());
            if (editorApiRef) {
              if (typeof editorApiRef === 'function') {
                editorApiRef(handle);
              } else {
                (editorApiRef as React.MutableRefObject<PromptEditorRef | null>).current = handle;
              }
            }
          }}
          value={value}
          placeholder={resolvedPlaceholder}
          disabled={disabled}
          onChange={(text) => {
            setEditorText(text);
            onInputChange?.(text);
          }}
          onSubmit={shouldHandleSubmitAttempt ? handleSubmit : undefined}
          clearOnSubmit={model ? false : undefined}
          onMentionInsert={onMentionInsert}
          mentionProvider={mentionProvider}
          renderMentionIcon={renderMentionIcon}
          queryMentions={queryMentions}
          queryCommands={queryCommands}
          onCommand={onCommand}
          popupClassName={composerThemeScope}
        />
        {/* Toolbar */}
        <div className={styles.toolbar}>
          {/* Left: agent + model selector */}
          <div className={styles.toolbarLeft}>
            {agentOptions && agentOptions.length > 0 && modelItems.length === 0 && (
              <ComposerAgentSelector
                chinese={chinese}
                options={agentOptions}
                selectedId={selectedAgent}
                onSelect={(id) => onAgentChange?.(id)}
                locked={agentLocked}
                disabled={disabled}
              />
            )}
            {modelItems.length > 0 && (
              <ComboboxPopover<ModelItem>
                items={modelItems}
                value={selectedModel ?? null}
                onValueChange={(id) => onModelChange?.(id)}
                itemToKey={(item) => item.id}
                itemToLabel={(item) => item.name}
                disabled={disabled || !onModelChange}
                searchPlaceholder={chinese ? '搜索模型…' : 'Search models…'}
                contentClassName={composerThemeScope}
                contentStyle={{ minWidth: '12.5rem' }}
                triggerTitle={() => selectedAgentTitle}
                renderTrigger={(selected) => (
                  <span
                    style={{
                      display: 'inline-flex',
                      minWidth: 0,
                      alignItems: 'center',
                      gap: '0.375rem',
                      color: selected ? 'var(--em-foreground)' : 'var(--em-foreground-muted)',
                      fontSize: 'var(--em-text-xs)',
                      lineHeight: 1,
                    }}
                  >
                    {selectedAgentItem?.icon && (
                      <span style={{ display: 'inline-flex', flexShrink: 0 }}>
                        {selectedAgentItem.icon}
                      </span>
                    )}
                    <span
                      style={{
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        lineHeight: 1.25,
                      }}
                    >
                      {selected?.name ?? (chinese ? '选择模型…' : 'Model…')}
                      {selected && selectedEffortItem ? (
                        <span className={styles.selectedModelEffort}>
                          {' '}
                          {selectedEffortItem.name}
                        </span>
                      ) : null}
                    </span>
                  </span>
                )}
                renderItem={(item) => (
                  <span
                    style={{
                      flex: '1 1 0%',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: 'var(--em-text-sm)',
                    }}
                  >
                    {item.name}
                  </span>
                )}
                renderItemDetail={(item) => <ModelDetailCard item={item} />}
                detailSide="right"
                detailAlign="start"
                renderFooter={
                  effortItems.length > 0
                    ? () => (
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger
                            className={styles.effortRow}
                            disabled={disabled || !onEffortChange}
                          >
                            <span className={styles.effortRowLabel}>
                              {chinese ? '推理强度' : 'Effort'}
                            </span>
                            <span className={styles.effortRowValue}>
                              {selectedEffortItem?.name ?? (chinese ? '默认' : 'Default')}
                              <ChevronRight
                                style={{ width: '0.75rem', height: '0.75rem', flexShrink: 0 }}
                              />
                            </span>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Content
                            className={composerThemeScope}
                            side="right"
                            align="start"
                            sideOffset={4}
                          >
                            <DropdownMenu.RadioGroup
                              value={selectedEffort}
                              onValueChange={(v) => onEffortChange?.(String(v))}
                            >
                              {effortItems.map((e) => (
                                <DropdownMenu.RadioItem key={e.id} value={e.id}>
                                  {e.name}
                                </DropdownMenu.RadioItem>
                              ))}
                            </DropdownMenu.RadioGroup>
                          </DropdownMenu.Content>
                        </DropdownMenu.Root>
                      )
                    : undefined
                }
              />
            )}
            {collaborationModeItems.length > 0 && (
              <ComposerModeSelect
                items={collaborationModeItems}
                selectedId={selectedCollaborationMode}
                onChange={onCollaborationModeChange}
                disabled={disabled || !onCollaborationModeChange}
                isFirst={collaborationModeIsFirst}
                ariaLabel={chinese ? '协作模式' : 'Collaboration mode'}
                placeholder={chinese ? '选择协作模式…' : 'Collaboration…'}
                icon={<ListTodo style={{ width: '0.75rem', height: '0.75rem', flexShrink: 0 }} />}
              />
            )}
            {permissionModeItems.length > 0 && (
              <ComposerModeSelect
                items={permissionModeItems}
                selectedId={selectedPermissionMode}
                onChange={onPermissionModeChange}
                disabled={disabled || !onPermissionModeChange}
                isFirst={permissionModeIsFirst}
                ariaLabel={chinese ? '权限模式' : 'Permission mode'}
                placeholder={chinese ? '选择权限模式…' : 'Permissions…'}
                icon={
                  <ShieldCheck style={{ width: '0.75rem', height: '0.75rem', flexShrink: 0 }} />
                }
              />
            )}
            {configurationControls}
            {mcpServers.length > 0 && (
              <Popover.Root>
                <Popover.Trigger
                  className={styles.mcpTrigger}
                  data-failed={mcpFailureCount > 0 ? '' : undefined}
                  openOnHover
                  aria-label={
                    chinese
                      ? `此会话有 ${mcpServers.length} 个 MCP 服务器${mcpFailureCount ? `，${mcpFailureCount} 个启动失败` : ''}`
                      : `${mcpServers.length} session MCP ${mcpServers.length === 1 ? 'server' : 'servers'}${mcpFailureCount ? `, ${mcpFailureCount} startup ${mcpFailureCount === 1 ? 'failure' : 'failures'}` : ''}`
                  }
                >
                  <McpIcon size={12} />
                  {mcpServers.length}
                </Popover.Trigger>
                <Popover.Content
                  align="start"
                  className={cx(styles.mcpPopoverContent, composerThemeScope)}
                  aria-label={chinese ? '会话 MCP 服务器' : 'Session MCP servers'}
                  initialFocus={false}
                >
                  <div className={styles.mcpList}>
                    {mcpServers.map((server) => (
                      <div
                        key={`${server.transport}:${server.name}`}
                        className={styles.mcpRow}
                        data-failed={server.startupError ? '' : undefined}
                      >
                        <div className={styles.mcpNameGroup}>
                          <span className={styles.mcpName}>{server.name}</span>
                          {server.startupError && (
                            <Tooltip.Root>
                              <Tooltip.Trigger
                                render={<Button variant="ghost" size="xs" icon />}
                                aria-label={
                                  chinese
                                    ? `${server.name} 启动失败`
                                    : `${server.name} startup error`
                                }
                              >
                                <Info className={styles.mcpInfoIcon} aria-hidden="true" />
                              </Tooltip.Trigger>
                              <Tooltip.Content role="tooltip" side="right" align="start">
                                <span className={styles.mcpErrorText}>{server.startupError}</span>
                              </Tooltip.Content>
                            </Tooltip.Root>
                          )}
                        </div>
                        {server.transport && (
                          <span
                            className={styles.mcpBadge}
                            data-failed={server.startupError ? '' : undefined}
                          >
                            {server.transport}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </Popover.Content>
              </Popover.Root>
            )}
          </div>

          {/* Right: usage donut + attach + send/stop */}
          <div className={styles.toolbarRight}>
            {contextUsage && contextUsage.size > 0 && (
              <ContextUsageIndicator usage={contextUsage} disabled={disabled} chinese={chinese} />
            )}
            {onAttach && (
              <Button
                variant="ghost"
                size="xs"
                icon
                onClick={onAttach}
                disabled={disabled}
                aria-label={chinese ? '添加附件' : 'Add attachment'}
              >
                <Paperclip />
              </Button>
            )}

            {showSubmitButton ? (
              isWorking && !canQueuePrompt ? (
                <Button
                  variant="primary"
                  tone="destructive"
                  size="xs"
                  icon
                  className={styles.sendButtonRound}
                  onClick={onStop}
                  aria-label={chinese ? '停止生成' : 'Stop generation'}
                >
                  <span className={styles.stopIcon} aria-hidden="true" />
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="xs"
                  icon
                  className={styles.sendButtonRound}
                  onClick={() => handleSubmit(editorRef.current?.getText() ?? '')}
                  disabled={disabled || (!isWorking && !canSubmit)}
                  aria-label={
                    isWorking
                      ? chinese
                        ? '将消息加入队列'
                        : 'Queue message'
                      : chinese
                        ? '发送消息'
                        : 'Send message'
                  }
                >
                  <ArrowUp />
                </Button>
              )
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
