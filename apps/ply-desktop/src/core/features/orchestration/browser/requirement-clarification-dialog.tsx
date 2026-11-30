import { Button, Dialog, RadioGroup, Textarea } from '@ply/ui/react/primitives';
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  requirementAnalysisQuestionText,
  type RequirementAnalysisQuestion,
} from '../api/plugins/schemas';

const MAX_ANSWER_LENGTH = 12_000;
const OTHER = 'other';
const DELEGATE = 'delegate';

interface RequirementClarificationDialogProps {
  /** Identifies the question set, not a form ID that can change on document autosave. */
  requestKey: string;
  questions: readonly RequirementAnalysisQuestion[];
  title?: string;
  disabled?: boolean;
  /** Hide the portal while the parent tab is inactive without forgetting answers. */
  visible?: boolean;
  /** A null entry delegates that question, rather than recording a user-confirmed answer. */
  onSubmit: (answers: (string | null)[]) => Promise<boolean>;
}

type Answer = { selection: string; custom: string };

function optionText(question: RequirementAnalysisQuestion) {
  if (typeof question === 'string') return [];
  return [
    ...new Set(
      question.options
        .map((option) => option.trim())
        .filter((option) => option && !/^(?:其他|其它|other)$/iu.test(option))
    ),
  ];
}

function textOf(answer: Answer, options: string[]) {
  if (answer.selection === DELEGATE) return null;
  if (answer.selection === OTHER) return answer.custom.trim();
  if (!answer.selection) return '';
  return options[Number(answer.selection)] ?? '';
}

function isResolved(value: string | null) {
  return value === null || (value.length > 0 && value.length <= MAX_ANSWER_LENGTH);
}

export function RequirementClarificationDialog({
  requestKey,
  ...props
}: RequirementClarificationDialogProps) {
  if (!props.questions.length) return null;
  return <ClarificationRequest key={requestKey} {...props} />;
}

function ClarificationRequest({
  questions,
  title = '需求澄清',
  disabled,
  visible = true,
  onSubmit,
}: Omit<RequirementClarificationDialogProps, 'requestKey'>) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Answer[]>(() =>
    questions.map(() => ({ selection: '', custom: '' }))
  );
  const [status, setStatus] = useState<'idle' | 'sending' | 'failed' | 'completed'>('idle');
  const submitted = useRef(false);
  const questionHeading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const question = questions[step];
  const answer = answers[step];

  useLayoutEffect(() => {
    if (visible) questionHeading.current?.focus();
  }, [visible, step]);

  if (!question || !answer || status === 'completed') return null;
  const options = optionText(question);
  const currentReady = isResolved(textOf(answer, options));
  const last = step === questions.length - 1;
  const sending = status === 'sending';

  function editAnswer(change: Partial<Answer>) {
    setAnswers((current) =>
      current.map((item, index) => (index === step ? { ...item, ...change } : item))
    );
  }

  async function advance(nextAnswers: readonly Answer[]) {
    if (submitted.current || disabled || !isResolved(textOf(nextAnswers[step], options))) return;
    if (!last) {
      setStep(step + 1);
      return;
    }

    const selected = questions.map((item, index) => textOf(nextAnswers[index], optionText(item)));
    if (!selected.every(isResolved)) return;
    submitted.current = true;
    setStatus('sending');
    try {
      if (await onSubmit(selected)) {
        setStatus('completed');
        return;
      }
    } catch {
      // Keep the current step and all answers available for another attempt.
    }
    submitted.current = false;
    setStatus('failed');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void advance(answers);
  }

  function delegate() {
    if (submitted.current || disabled) return;
    const next = answers.map((item, index) =>
      index === step ? { ...item, selection: DELEGATE } : item
    );
    setAnswers(next);
    void advance(next);
  }

  return (
    <Dialog.Root
      open={visible}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen) details.cancel();
      }}
    >
      <Dialog.Content initialFocus={questionHeading}>
        <Dialog.Header showCloseButton={false}>
          <Dialog.Title>{title}</Dialog.Title>
        </Dialog.Header>
        <form className="flex min-h-0 flex-col" onSubmit={submit}>
          <Dialog.Body className="min-h-0 overflow-y-auto" topFade={false}>
            {questions.length > 1 && (
              <p className="text-xs text-foreground-muted" role="status">
                第 {step + 1} / {questions.length} 题
              </p>
            )}
            <h3
              id={headingId}
              ref={questionHeading}
              tabIndex={-1}
              className="wrap-anywhere whitespace-pre-wrap"
            >
              {requirementAnalysisQuestionText(question)}
            </h3>
            <RadioGroup.Root
              aria-labelledby={headingId}
              className="my-2 grid gap-2"
              value={answer.selection === DELEGATE ? '' : answer.selection}
              disabled={sending}
              onValueChange={(selection) => editAnswer({ selection })}
            >
              {[...options, '其他'].map((option, index) => {
                const value = index === options.length ? OTHER : String(index);
                const optionId = `${headingId}-option-${index}`;
                return (
                  <label key={value} className="flex cursor-pointer items-start gap-2 py-1">
                    <RadioGroup.Item value={value} aria-labelledby={optionId} />
                    <span id={optionId} className="wrap-anywhere whitespace-pre-wrap">
                      {option}
                    </span>
                  </label>
                );
              })}
            </RadioGroup.Root>
            {answer.selection === OTHER && (
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="text-foreground-muted">自定义回答</span>
                <Textarea
                  size="sm"
                  rows={2}
                  required
                  readOnly={sending}
                  maxLength={MAX_ANSWER_LENGTH}
                  className="w-full border-transparent bg-background-secondary"
                  value={answer.custom}
                  onChange={(event) => editAnswer({ custom: event.currentTarget.value })}
                />
              </label>
            )}
            {answer.selection === DELEGATE && (
              <p className="text-sm text-foreground-muted">该题已交给 Agent 补全。</p>
            )}
            {status === 'failed' && last && <p role="alert">答复未能发送，请重试。</p>}
          </Dialog.Body>
          <div className="flex shrink-0 justify-end gap-2 px-4 pb-4">
            <Button type="button" size="sm" disabled={disabled || sending} onClick={delegate}>
              跳过，由 Agent 补全
            </Button>
            {step > 0 && (
              <Button type="button" size="sm" disabled={sending} onClick={() => setStep(step - 1)}>
                上一题
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={disabled || sending || !currentReady}
            >
              {sending ? '正在发送…' : last ? '提交答复' : '下一题'}
            </Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
