import { Button } from '@react/primitives/button';
import { cx } from '@styles/utilities/cx';
import { ArrowUp, Square } from 'lucide-react';
import { useId, useRef, type KeyboardEvent } from 'react';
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
  finishLabel?: string;
  workingLabel?: string;
  maxLength?: number;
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
  finishLabel = '结束',
  workingLabel = 'Agent 正在处理…',
  maxLength,
  className,
}: FloatingAgentComposerProps) {
  const activityId = useId();
  const composing = useRef(false);
  const text = value.trim();
  // Keep focus while a host command is being acknowledged. Native disabled would blur.
  const readOnly = disabled || running || inputReadOnly;
  const sendable = !!text && !readOnly && canSend;
  const currentActivity = activity?.trim() || (running ? workingLabel : '');

  function send() {
    if (sendable && !composing.current) onSend(text);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.defaultPrevented ||
      event.key !== 'Enter' ||
      event.shiftKey ||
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

  return (
    <div role="group" aria-label={label} className={cx(styles.root, className)}>
      <div className={styles.surface}>
        <textarea
          className={styles.input}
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
          aria-describedby={currentActivity ? activityId : undefined}
          placeholder={placeholder}
          readOnly={readOnly}
          maxLength={maxLength}
        />
        <div className={styles.actions}>
          {onFinish && (
            <Button size="sm" type="button" disabled={disabled || !canFinish} onClick={onFinish}>
              {finishLabel}
            </Button>
          )}
          {running && onInterrupt ? (
            <Button
              icon
              size="sm"
              type="button"
              variant="primary"
              aria-label={interruptLabel}
              title={interruptLabel}
              disabled={disabled}
              onClick={onInterrupt}
            >
              <Square aria-hidden="true" fill="currentColor" />
            </Button>
          ) : (
            <Button
              icon
              size="sm"
              type="button"
              variant="primary"
              aria-label={sendLabel}
              title={sendLabel}
              disabled={!sendable}
              onClick={send}
            >
              <ArrowUp aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <div
        role="status"
        id={activityId}
        className={styles.activity}
        data-running={running || undefined}
      >
        {currentActivity && <span title={currentActivity}>{currentActivity}</span>}
      </div>
    </div>
  );
}
