import {
  matchesAcpInputTextFormat,
  type AcpInputDecision,
  type AcpInputField,
  type AcpInputRequest,
  type AcpInputTextFormat,
  type AcpInputValue,
} from '@ply/core/runtimes/acp/api/client';
import { Button, Checkbox, Dialog, Input, RadioGroup } from '@ply/ui/react/primitives';
import { MessageCircleQuestion } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';

type DraftValue = string | string[] | boolean | undefined;

const textFormatHint = {
  email: '请输入有效的电子邮箱地址。',
  uri: '请输入完整的 URI（例如 https://example.com）。',
  date: '日期格式：YYYY-MM-DD。',
  'date-time': '请输入带时区的日期和时间，例如 2026-01-01T09:00:00+08:00。',
} satisfies Record<AcpInputTextFormat, string>;
const textFormatInputMode: Partial<Record<AcpInputTextFormat, 'email' | 'url'>> = {
  email: 'email',
  uri: 'url',
};

interface AcpInputRequestCardProps {
  request: AcpInputRequest;
  queueCount: number;
  disabled?: boolean;
  dialog?: {
    focused: boolean;
    dismissed: boolean;
    onDismissedChange: (dismissed: boolean) => void;
  };
  onResolve: (decision: AcpInputDecision) => Promise<void>;
}

function defaultDraft(field: AcpInputField): DraftValue {
  if (field.type === 'text' && field.secret) return undefined;
  if (field.type === 'single-select') {
    return field.options.some((option) => option.value === field.defaultValue)
      ? field.defaultValue
      : undefined;
  }
  if (field.type === 'multi-select' && field.defaultValue) {
    return [...new Set(field.defaultValue)].filter((value) =>
      field.options.some((option) => option.value === value)
    );
  }
  const value = field.defaultValue;
  return typeof value === 'number' ? String(value) : value;
}

function readDraft(
  field: AcpInputField,
  draft: DraftValue
): { value?: AcpInputValue; error?: string } {
  if (field.type === 'multi-select') {
    const selected = Array.isArray(draft) ? draft : [];
    if (!selected.length && !field.required) return {};
    const minimum = field.minItems ?? 0;
    if (selected.length < minimum) return { error: `请至少选择 ${minimum} 项。` };
    if (field.maxItems !== undefined && selected.length > field.maxItems) {
      return { error: `最多可以选择 ${field.maxItems} 项。` };
    }
    return { value: selected };
  }
  if (field.type === 'single-select' && typeof draft === 'string') return { value: draft };
  if (draft === undefined || (typeof draft === 'string' && !draft.trim())) {
    return field.required ? { error: '请填写这一项。' } : {};
  }
  if (field.type === 'boolean' && typeof draft === 'boolean') return { value: draft };
  if (typeof draft !== 'string') return { error: '请检查这一项。' };
  if (field.type === 'text') {
    const length = Array.from(draft).length;
    if (field.minLength !== undefined && length < field.minLength) {
      return { error: `请至少输入 ${field.minLength} 个字符。` };
    }
    if (field.maxLength !== undefined && length > field.maxLength) {
      return { error: `最多可以输入 ${field.maxLength} 个字符。` };
    }
    if (field.format && !matchesAcpInputTextFormat(draft, field.format)) {
      return { error: textFormatHint[field.format] };
    }
    return { value: draft };
  }
  if (field.type === 'number' || field.type === 'integer') {
    const number = Number(draft);
    if (!Number.isFinite(number)) return { error: '请输入有效的数字。' };
    if (field.type === 'integer' && !Number.isInteger(number)) return { error: '请输入整数。' };
    if (field.minimum !== undefined && number < field.minimum) {
      return { error: `请输入不小于 ${field.minimum} 的数字。` };
    }
    if (field.maximum !== undefined && number > field.maximum) {
      return { error: `请输入不大于 ${field.maximum} 的数字。` };
    }
    return { value: number };
  }
  return { error: '请检查这一项。' };
}

type Choice = {
  value: string | boolean | undefined;
  title: string;
  description?: string;
  custom?: true;
};

type AnswerCompanion = Extract<AcpInputField, { type: 'text' }>;

function logicalQuestions(fields: readonly AcpInputField[]) {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const companions = new Map<string, AnswerCompanion>();
  for (const field of fields) {
    if (field.type !== 'text' || !field.customAnswerFor) continue;
    const { fieldId, optionValue } = field.customAnswerFor;
    const choice = byId.get(fieldId);
    if (!choice || (choice.type !== 'single-select' && choice.type !== 'multi-select')) continue;
    if (optionValue !== undefined && !choice.options.some(({ value }) => value === optionValue))
      continue;
    if (!companions.has(fieldId)) companions.set(fieldId, field);
  }
  const grouped = new Set(companions.values());
  return fields
    .filter((field) => field.type !== 'text' || !grouped.has(field))
    .map((field) => ({ field, companion: companions.get(field.id) }));
}

function ChoiceLabel({ id, title, description }: Omit<Choice, 'value'> & { id: string }) {
  return (
    <span className="min-w-0 break-words">
      <span id={id}>{title}</span>
      {description && (
        <span id={`${id}-desc`} className="block text-xs text-foreground-muted">
          {description}
        </span>
      )}
    </span>
  );
}

function InputRequestField({
  field,
  value,
  error,
  disabled,
  onChange,
  custom,
  nativeOther,
}: {
  field: AcpInputField;
  value: DraftValue;
  error?: string;
  disabled: boolean;
  onChange: (value: DraftValue) => void;
  custom?: { checked: boolean; onChange: (checked: boolean) => void };
  nativeOther?: string;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const descId = `${id}-desc`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const inputField = field.type === 'text' || field.type === 'number' || field.type === 'integer';
  const label = `${field.title}${field.required ? '（必填）' : ''}`;
  const format = field.type === 'text' ? field.format : undefined;
  const hint = format ? textFormatHint[format] : undefined;
  const a11y = {
    'aria-invalid': error ? true : undefined,
    'aria-describedby':
      [
        field.description ? descId : undefined,
        hint && hint !== error ? hintId : undefined,
        error ? errorId : undefined,
      ]
        .filter(Boolean)
        .join(' ') || undefined,
  };

  let control;
  if (inputField) {
    const secret = field.type === 'text' && field.secret;
    control = (
      <div className="rounded-md bg-background focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-border-primary">
        <Input
          {...a11y}
          bare
          id={id}
          type={secret ? 'password' : field.type === 'text' ? 'text' : 'number'}
          autoComplete={secret ? 'off' : undefined}
          spellCheck={secret ? false : undefined}
          inputMode={format && !secret ? textFormatInputMode[format] : undefined}
          step={field.type === 'integer' ? 1 : field.type === 'number' ? 'any' : undefined}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
          disabled={disabled}
        />
      </div>
    );
  } else if (field.type === 'multi-select') {
    const selected = Array.isArray(value) ? value : [];
    control = (
      <div role="group" aria-labelledby={labelId} {...a11y} className="grid gap-1">
        {field.options.map((option, index) => {
          const optionId = `${id}-option-${index}`;
          return (
            <label key={option.value} className="flex items-start gap-2 py-1">
              <Checkbox
                disabled={disabled}
                checked={selected.includes(option.value)}
                aria-labelledby={optionId}
                aria-describedby={option.description ? `${optionId}-desc` : undefined}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...selected, option.value]
                      : selected.filter((item) => item !== option.value)
                  )
                }
              />
              <ChoiceLabel
                id={optionId}
                title={option.value === nativeOther ? '其他' : option.title}
                description={option.value === nativeOther ? undefined : option.description}
              />
            </label>
          );
        })}
        {custom && (
          <label className="flex items-start gap-2 py-1">
            <Checkbox
              disabled={disabled}
              checked={custom.checked}
              onCheckedChange={custom.onChange}
            />
            <span>其他</span>
          </label>
        )}
      </div>
    );
  } else {
    const choices: Choice[] =
      field.type === 'single-select'
        ? field.options.map((option) =>
            option.value === nativeOther ? { value: option.value, title: '其他' } : option
          )
        : [
            { value: true, title: '是' },
            { value: false, title: '否' },
          ];
    if (custom) choices.push({ value: undefined, title: '其他', custom: true });
    const index = choices.findIndex((choice) =>
      custom?.checked ? choice.custom : !choice.custom && choice.value === value
    );
    control = (
      <div className="grid gap-1">
        <RadioGroup.Root
          {...a11y}
          aria-labelledby={labelId}
          aria-required={field.required || undefined}
          className="grid gap-1"
          value={index === -1 ? '' : String(index)}
          onValueChange={(choice) => {
            const selected = choices[Number(choice)];
            custom?.onChange(selected?.custom === true);
            if (!selected?.custom) onChange(selected?.value);
          }}
          disabled={disabled}
        >
          {choices.map((choice, position) => {
            const optionId = `${id}-option-${position}`;
            return (
              <label key={optionId} className="flex items-start gap-2 py-1">
                <RadioGroup.Item
                  value={String(position)}
                  aria-labelledby={optionId}
                  aria-describedby={choice.description ? `${optionId}-desc` : undefined}
                />
                <ChoiceLabel id={optionId} title={choice.title} description={choice.description} />
              </label>
            );
          })}
        </RadioGroup.Root>
        {!field.required && index !== -1 && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="justify-self-start"
            disabled={disabled}
            onClick={() => {
              custom?.onChange(false);
              onChange(undefined);
            }}
          >
            清空选择
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-1.5">
      {inputField ? (
        <label htmlFor={id} className="font-medium break-words">
          {label}
        </label>
      ) : (
        <span id={labelId} className="font-medium break-words">
          {label}
        </span>
      )}
      {field.description && (
        <p id={descId} className="text-xs break-words whitespace-pre-wrap text-foreground-muted">
          {field.description}
        </p>
      )}
      {hint && hint !== error && (
        <p id={hintId} className="text-xs text-foreground-muted">
          {hint}
        </p>
      )}
      {control}
      {error && (
        <p id={errorId} className="text-xs text-foreground-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function RequestForm({
  request,
  queueCount,
  disabled,
  dialog,
  onResolve,
}: AcpInputRequestCardProps) {
  const titleId = useId();
  const [draft, setDraft] = useState(
    () => new Map(request.fields.map((field) => [field.id, defaultDraft(field)]))
  );
  const [errors, setErrors] = useState(new Map<string, string>());
  const [step, setStep] = useState(0);
  const [customChoices, setCustomChoices] = useState<ReadonlySet<string>>(() => new Set());
  const [submitError, setSubmitError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const resolving = useRef(false);
  const isDisabled = Boolean(disabled || submitting);
  const questions = logicalQuestions(request.fields);
  const current = questions[step];
  const currentCompanion = current?.companion;
  const hasNext = step + 1 < questions.length;

  function isCustomAnswerSelected({ field, companion }: (typeof questions)[number]) {
    if (!companion) return false;
    const nativeOther = companion.customAnswerFor?.optionValue;
    if (nativeOther === undefined) return customChoices.has(field.id);
    const value = draft.get(field.id);
    return value === nativeOther || (Array.isArray(value) && value.includes(nativeOther));
  }

  function activeFields(question: (typeof questions)[number]): AcpInputField[] {
    const { field, companion } = question;
    if (!companion || !isCustomAnswerSelected(question)) return [field];
    const other = { ...companion, required: true };
    // Claude's single-select custom answer is a replacement, not an annotation.
    return field.type === 'single-select' && companion.customAnswerFor?.optionValue === undefined
      ? [other]
      : [field, other];
  }

  function updateField(id: string, value: DraftValue) {
    setDraft((previous) => new Map(previous).set(id, value));
    setErrors((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  }

  async function resolve(decision: AcpInputDecision) {
    if (disabled || resolving.current) return;
    resolving.current = true;
    setSubmitting(true);
    setSubmitError(false);
    try {
      // Keep this card disabled on success until the authoritative session state removes it.
      await onResolve(decision);
    } catch {
      resolving.current = false;
      setSubmitting(false);
      setSubmitError(true);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || resolving.current) return;
    const nextErrors = new Map<string, string>();
    const values: Array<[string, AcpInputValue]> = [];
    const relevant = hasNext && current ? [current] : questions;
    for (const field of relevant.flatMap(activeFields)) {
      const result = readDraft(field, draft.get(field.id));
      if (result.error) nextErrors.set(field.id, result.error);
      if (result.value !== undefined) values.push([field.id, result.value]);
    }
    setErrors(nextErrors);
    if (nextErrors.size) {
      if (!hasNext) {
        const invalid = questions.findIndex((question) =>
          activeFields(question).some(({ id }) => nextErrors.has(id))
        );
        if (invalid >= 0) setStep(invalid);
      }
      return;
    }
    if (hasNext) setStep(step + 1);
    else void resolve({ action: 'accept', content: Object.fromEntries(values) });
  }

  const count = queueCount > 1 && (
    <span className="text-xs text-foreground-muted">共 {queueCount} 条待回答</span>
  );
  const form = (
    <form
      aria-labelledby={titleId}
      aria-busy={submitting}
      onSubmit={submit}
      noValidate
      className={
        dialog
          ? 'grid min-w-0 gap-3 text-sm'
          : 'mx-3 mb-2 grid gap-2 rounded-lg bg-background-secondary px-3 py-2.5 text-sm'
      }
    >
      {!dialog && (
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 id={titleId} className="flex items-center gap-1.5 text-sm font-semibold">
            <MessageCircleQuestion aria-hidden className="size-4 text-foreground-warning" />
            Agent 问询
          </h2>
          {count}
        </header>
      )}
      <div className="grid max-h-[40vh] gap-3 overflow-y-auto overscroll-contain">
        <p className="break-words whitespace-pre-wrap">{request.message}</p>
        {questions.length > 1 && (
          <p aria-live="polite" className="text-xs text-foreground-muted">
            第 {step + 1} / {questions.length} 题
          </p>
        )}
        {current && (
          <>
            <InputRequestField
              key={current.field.id}
              field={current.field}
              value={draft.get(current.field.id)}
              error={errors.get(current.field.id)}
              disabled={isDisabled}
              onChange={(value) => updateField(current.field.id, value)}
              nativeOther={current.companion?.customAnswerFor?.optionValue}
              custom={
                current.companion && current.companion.customAnswerFor?.optionValue === undefined
                  ? {
                      checked: customChoices.has(current.field.id),
                      onChange: (checked) =>
                        setCustomChoices((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(current.field.id);
                          else next.delete(current.field.id);
                          return next;
                        }),
                    }
                  : undefined
              }
            />
            {currentCompanion && isCustomAnswerSelected(current) && (
              <InputRequestField
                key={currentCompanion.id}
                field={{
                  ...currentCompanion,
                  title: '其他回答',
                  description: undefined,
                  required: true,
                }}
                value={draft.get(currentCompanion.id)}
                error={errors.get(currentCompanion.id)}
                disabled={isDisabled}
                onChange={(value) => updateField(currentCompanion.id, value)}
              />
            )}
          </>
        )}
      </div>
      {submitError && (
        <p role="alert" className="text-xs text-foreground-destructive">
          未能提交问询，请重试。
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        {dialog && (
          <Dialog.Close render={<Button size="sm" type="button" variant="ghost" />}>
            稍后回答
          </Dialog.Close>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isDisabled}
          onClick={() => void resolve({ action: 'decline' })}
        >
          不回答
        </Button>
        {step > 0 && (
          <Button type="button" size="sm" disabled={isDisabled} onClick={() => setStep(step - 1)}>
            上一题
          </Button>
        )}
        <Button type="submit" variant="primary" size="sm" disabled={isDisabled}>
          {submitting ? '正在提交…' : hasNext ? '下一题' : questions.length ? '提交回答' : '确认'}
        </Button>
      </div>
    </form>
  );
  if (!dialog) return form;
  return (
    <Dialog.Root
      open={!dialog.dismissed && dialog.focused}
      onOpenChange={(open) => dialog.onDismissedChange(!open)}
    >
      <Dialog.Trigger render={<Button size="sm" type="button" className="mx-3 mb-2" />}>
        回答 Agent 问询
      </Dialog.Trigger>
      <Dialog.Content size="sm">
        <Dialog.Header showCloseButton={false}>
          <Dialog.Title id={titleId}>Agent 问询</Dialog.Title>
          {count}
        </Dialog.Header>
        <Dialog.Body>{form}</Dialog.Body>
      </Dialog.Content>
    </Dialog.Root>
  );
}

export function AcpInputRequestCard(props: AcpInputRequestCardProps) {
  return <RequestForm key={props.request.id} {...props} />;
}
