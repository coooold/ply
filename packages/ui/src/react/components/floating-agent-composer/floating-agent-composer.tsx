import { Button } from '@react/primitives/button';
import { cx } from '@styles/utilities/cx';
import { ArrowUp, Square } from 'lucide-react';
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import * as styles from './floating-agent-composer.css';

export interface FloatingAgentComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: (value: string) => void;
  onInterrupt?: () => void;
  onFinish?: () => void;
  running?: boolean;
  activity?: string;
  /** Disable all actions while the host is settling a transition. */
  disabled?: boolean;
  /** Lock prompt editing and sending without disabling lifecycle actions. */
  inputReadOnly?: boolean;
  canSend?: boolean;
  canFinish?: boolean;
  label?: string;
  placeholder?: string;
  sendLabel?: string;
  interruptLabel?: string;
  /** Show a text stop button with an Escape keycap and a composer-scoped shortcut. */
  escapeInterruptShortcut?: ReactNode;
  finishLabel?: string;
  workingLabel?: string;
  maxLength?: number;
  /** Use Enter to wrap and Shift+Enter to send in the growing editor. */
  multiline?: {
    sendShortcut: ReactNode;
    newlineHint: string;
  };
  /** Present the activity as a separate status bar beneath the editor. */
  progress?: {
    provider?: 'codex' | 'claude';
    animated?: boolean;
  };
  /** Additional actions rendered on the same surface as the prompt. */
  actions?: ReactNode;
  className?: string;
}

/**
 * Place after the main content inside a scrolling pane. It sticks to the bottom
 * of that pane but keeps its natural height in the flow so the last lines remain reachable.
 * Prompt state and command lifecycles are owned by the host.
 */
export function FloatingAgentComposer({
  value,
  onChange,
  onSend,
  onInterrupt,
  onFinish,
  running = false,
  activity,
  disabled = false,
  inputReadOnly = false,
  canSend = true,
  canFinish = true,
  label = '向 Agent 发送消息',
  placeholder = '输入消息…',
  sendLabel = '发送',
  interruptLabel = '中断',
  escapeInterruptShortcut,
  finishLabel = '结束',
  workingLabel = 'Agent 正在处理…',
  maxLength,
  multiline,
  progress,
  actions,
  className,
}: FloatingAgentComposerProps) {
  const activityId = useId();
  const hintId = useId();
  const hasAdditionalActions = actions != null;
  const composing = useRef(false);
  const text = value.trim();
  // Keep focus while a host command is being acknowledged. Native disabled would blur.
  const readOnly = disabled || running || inputReadOnly;
  const sendable = !!text && !readOnly && canSend;
  const currentActivity = activity?.trim() || (running ? workingLabel : '');
  const showNewlineHint = !!multiline && !readOnly && (!!progress || !currentActivity);
  const description =
    [currentActivity ? activityId : '', showNewlineHint ? hintId : ''].filter(Boolean).join(' ') ||
    undefined;
  const progressProvider =
    progress?.provider === 'codex'
      ? 'Codex'
      : progress?.provider === 'claude'
        ? 'Claude'
        : undefined;
  const animateProgress = !!progress && (progress.animated ?? running);
  const hasInterruptShortcut = escapeInterruptShortcut != null;

  function send() {
    if (sendable && !composing.current) onSend(text);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.defaultPrevented ||
      event.key !== 'Enter' ||
      event.shiftKey !== !!multiline ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      composing.current ||
      event.nativeEvent.isComposing ||
      // Some IMEs dispatch the final Enter with key "Enter" before clearing 229.
      event.keyCode === 229
    ) {
      return;
    }
    event.preventDefault();
    if (!event.repeat) send();
  }

  function onInterruptKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.key !== 'Escape' ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.repeat ||
      composing.current ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      disabled ||
      !running ||
      !onInterrupt ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    onInterrupt();
  }

  const status = (
    <div
      role="status"
      id={activityId}
      className={cx(
        styles.activity,
        progress ? styles.progressStatus : multiline ? styles.inlineActivity : styles.activityStrip
      )}
      data-running={!progress && running ? '' : undefined}
    >
      {currentActivity &&
        (progress ? (
          <>
            <div className={styles.progressDescription}>
              {progressProvider && (
                <span className={styles.progressProvider}>{progressProvider}</span>
              )}
              <span className={styles.progressMessage}>{currentActivity}</span>
            </div>
            {animateProgress && (
              <span aria-hidden="true" className={styles.progressTrack}>
                <span className={styles.progressMotion} />
              </span>
            )}
          </>
        ) : (
          <span title={currentActivity}>{currentActivity}</span>
        ))}
    </div>
  );
  const controls = (
    <div
      className={cx(styles.actions, (hasAdditionalActions || multiline) && styles.wrappingActions)}
    >
      {onFinish && (
        <Button size="sm" type="button" disabled={disabled || !canFinish} onClick={onFinish}>
          {finishLabel}
        </Button>
      )}
      {running && onInterrupt ? (
        <Button
          icon={!hasInterruptShortcut}
          size="sm"
          type="button"
          variant="primary"
          kbd={escapeInterruptShortcut}
          aria-label={interruptLabel}
          aria-keyshortcuts={hasInterruptShortcut ? 'Escape' : undefined}
          title={interruptLabel}
          disabled={disabled}
          onClick={onInterrupt}
        >
          {hasInterruptShortcut ? (
            interruptLabel
          ) : (
            <Square aria-hidden="true" fill="currentColor" />
          )}
        </Button>
      ) : (
        <Button
          icon={!multiline}
          size="sm"
          type="button"
          variant="primary"
          kbd={multiline?.sendShortcut}
          aria-label={sendLabel}
          aria-keyshortcuts={multiline ? 'Shift+Enter' : undefined}
          title={sendLabel}
          disabled={!sendable}
          onClick={send}
        >
          {multiline ? sendLabel : <ArrowUp aria-hidden="true" />}
        </Button>
      )}
      {actions}
    </div>
  );

  return (
    <div
      role="group"
      aria-label={label}
      className={cx(styles.root, className)}
      onKeyDown={hasInterruptShortcut ? onInterruptKeyDown : undefined}
    >
      <div
        className={cx(
          styles.surface,
          multiline
            ? styles.multilineSurface
            : hasAdditionalActions
              ? styles.surfaceWithActions
              : styles.surfaceGrid
        )}
      >
        <textarea
          className={cx(
            styles.input,
            !multiline && hasAdditionalActions && styles.inputWithActions
          )}
          data-multiline={multiline ? '' : undefined}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          rows={1}
          aria-label={label}
          aria-describedby={description}
          placeholder={placeholder}
          readOnly={readOnly}
          maxLength={maxLength}
        />
        {multiline ? (
          <div className={styles.footer}>
            {!progress && status}
            {showNewlineHint && (
              <span id={hintId} className={styles.newlineHint}>
                {multiline.newlineHint}
              </span>
            )}
            {controls}
          </div>
        ) : (
          controls
        )}
      </div>
      {(progress || !multiline) && status}
    </div>
  );
}
