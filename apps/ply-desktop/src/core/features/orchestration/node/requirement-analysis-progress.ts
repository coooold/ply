import { redactSecrets } from '@ply/shared/logger';
import type { RequirementAnalysisProgress } from '../api/requirement-analysis-progress';

type Preview = Readonly<Pick<RequirementAnalysisProgress, 'phase' | 'markdown'>>;
type Progress = Readonly<Omit<RequirementAnalysisProgress, 'attemptId' | 'jobId'>>;
type Key = Readonly<{ requirementId: string; attemptId: string; jobId: string }>;

export type ReadRequirementAnalysisProgress = (
  requirementId: string,
  attemptId: string,
  jobId: string
) => Progress | undefined;

type Entry = {
  key: Key;
  value: Progress;
  lastNotification: number;
  timer?: ReturnType<typeof setTimeout>;
  cleanup(): void;
};

const UPDATE_INTERVAL_MS = 120;
const MAX_RESPONSE_LENGTH = 96 * 1024;

/** Transient preview only. The job result and artifact store remain the sources of truth. */
export function createRequirementAnalysisProgress(onChanged: (key: Key, value: Progress) => void) {
  const entries = new Map<string, Entry>();
  let disposed = false;
  const entryId = (requirementId: string, attemptId: string) =>
    JSON.stringify([requirementId, attemptId]);

  const read: ReadRequirementAnalysisProgress = (requirementId, attemptId, jobId) => {
    const entry = entries.get(entryId(requirementId, attemptId));
    return entry?.key.jobId === jobId ? entry.value : undefined;
  };

  function start(key: Key, signal: AbortSignal, provider?: Progress['provider']) {
    const id = entryId(key.requirementId, key.attemptId);
    const timestamp = () => performance.now();
    const isCurrent = () => !disposed && entries.get(id) === entry && !signal.aborted;
    const notify = () => {
      entry.lastNotification = timestamp();
      onChanged(key, entry.value);
    };
    const cleanup = () => {
      signal.removeEventListener('abort', finish);
      clearTimeout(entry.timer);
    };
    const finish = () => {
      cleanup();
      if (entries.get(id) !== entry) return;
      entries.delete(id);
    };
    const entry: Entry = {
      key,
      value: { phase: 'preparing', sequence: 0, ...(provider && { provider }) },
      lastNotification: 0,
      cleanup,
    };
    if (!disposed && !signal.aborted) {
      entries.get(id)?.cleanup();
      entries.set(id, entry);
      signal.addEventListener('abort', finish, { once: true });
      notify();
    }

    return {
      update(value: Preview) {
        if (
          !isCurrent() ||
          (entry.value.phase === value.phase && entry.value.markdown === value.markdown)
        )
          return;
        const firstMarkdown = value.markdown !== undefined && entry.value.markdown === undefined;
        entry.value = {
          ...value,
          sequence: entry.value.sequence + 1,
          ...(provider && { provider }),
        };
        // An invalid attempt must disappear from the UI before the next prompt's output.
        // Also reveal the first safe lines immediately; only subsequent updates are coalesced.
        if (value.phase === 'repairing' || firstMarkdown) {
          clearTimeout(entry.timer);
          entry.timer = undefined;
          notify();
          return;
        }
        if (entry.timer !== undefined) return;
        const delay = UPDATE_INTERVAL_MS - (timestamp() - entry.lastNotification);
        if (delay <= 0) notify();
        else {
          entry.timer = setTimeout(() => {
            entry.timer = undefined;
            if (isCurrent()) notify();
          }, delay);
        }
      },
      finish,
    };
  }

  return {
    read,
    start,
    dispose() {
      disposed = true;
      for (const entry of entries.values()) entry.cleanup();
      entries.clear();
    },
  };
}

const allowedFields = new Set(['title', 'goals', 'successCriteria', 'outOfScope', 'questions']);
const skipWhitespace = (text: string, start: number) => {
  while (/[ \r\n\t]/u.test(text[start] ?? '')) start++;
  return start;
};

/** Finds the longest valid prefix of a JSON string without interpreting an incomplete escape. */
function scanString(text: string, start: number) {
  if (text[start] !== '"') return;
  let end = start + 1;
  while (end < text.length) {
    const char = text[end];
    if (char === '"') return { end: end + 1, complete: true };
    if (char === '\\') {
      const next = text[end + 1];
      if (!next) break;
      if (next === 'u') {
        const hex = text.slice(end + 2, end + 6);
        if (!/^[0-9a-f]*$/iu.test(hex)) return;
        if (hex.length < 4) break;
        end += 6;
        continue;
      }
      if (!'"\\/bfnrt'.includes(next)) return;
      end += 2;
      continue;
    }
    if (char.charCodeAt(0) < 32) return;
    end++;
  }
  return { end, complete: false };
}

function skipString(text: string, start: number) {
  const value = scanString(text, start);
  return value?.complete ? value.end : undefined;
}

function skipArray(
  text: string,
  start: number,
  skipItem: (text: string, start: number) => number | undefined
) {
  if (text[start] !== '[') return;
  let index = skipWhitespace(text, start + 1);
  if (text[index] === ']') return index + 1;
  for (;;) {
    const end = skipItem(text, index);
    if (end === undefined) return;
    index = skipWhitespace(text, end);
    if (text[index] === ']') return index + 1;
    if (text[index] !== ',') return;
    index = skipWhitespace(text, index + 1);
  }
}

function skipQuestion(text: string, start: number) {
  if (text[start] !== '{') return skipString(text, start);
  let index = start;
  const seen = new Set<string>();
  for (;;) {
    index = skipWhitespace(text, index + 1);
    const fieldEnd = skipString(text, index);
    if (fieldEnd === undefined) return;
    const key = JSON.parse(text.slice(index, fieldEnd)) as string;
    if ((key !== 'question' && key !== 'options') || seen.has(key)) return;
    seen.add(key);
    index = skipWhitespace(text, fieldEnd);
    if (text[index] !== ':') return;
    index = skipWhitespace(text, index + 1);
    const end = key === 'options' ? skipArray(text, index, skipString) : skipString(text, index);
    if (end === undefined) return;
    index = skipWhitespace(text, end);
    if (text[index] === '}') return seen.size === 2 ? index + 1 : undefined;
    if (text[index] !== ',') return;
  }
}

/** Accepts only the top-level Markdown response field, never free-form or nested text. */
export function requirementMarkdownPreview(response: string): string | undefined {
  if (response.length > MAX_RESPONSE_LENGTH) return;
  const text = response.trimStart().replace(/^```(?:json)?[ \t]*\r?\n/iu, '');
  let index = skipWhitespace(text, 0);
  if (text[index] !== '{') return;
  const seen = new Set<string>();

  for (;;) {
    index = skipWhitespace(text, index + 1);
    const field = scanString(text, index);
    if (!field?.complete) return;
    const key = JSON.parse(text.slice(index, field.end)) as string;
    if (seen.has(key)) return;
    seen.add(key);
    index = skipWhitespace(text, field.end);
    if (text[index] !== ':') return;
    index = skipWhitespace(text, index + 1);
    if (key === 'markdown') {
      const content = scanString(text, index);
      if (!content) return;
      const decoded = JSON.parse(
        text.slice(index, content.end) + (content.complete ? '' : '"')
      ) as string;
      // Never publish a partial line: a URL or credential may not have enough bytes yet
      // to be recognized by the redactor. Suppress unclosed multi-line PEM as well.
      const preview = content.complete ? decoded : decoded.slice(0, decoded.lastIndexOf('\n') + 1);
      const withoutPem = preview.replace(
        /-----BEGIN[^-\n]{1,40}-----[\s\S]*?(?:-----END[^-\n]{1,40}-----|$)/gu,
        (block) => (/-----END[^-\n]{1,40}-----$/u.test(block) ? '[REDACTED_PEM_BLOCK]' : '')
      );
      const safe = redactSecrets(withoutPem);
      return safe.trim() ? safe : undefined;
    }
    if (key !== 'kind' && !allowedFields.has(key)) return;
    const end =
      key === 'kind' || key === 'title'
        ? skipString(text, index)
        : skipArray(text, index, key === 'questions' ? skipQuestion : skipString);
    if (key === 'kind' && text.slice(index, end) !== '"technical"') return;
    if (end === undefined) return;
    index = skipWhitespace(text, end);
    if (text[index] !== ',') return;
  }
}
