import { useCallback, useLayoutEffect, useRef, useState } from 'react';

const AUTOSAVE_MS = 400;

export type RequirementDraftSave = {
  kind: 'save';
  markdown: string;
  successCriteria?: string[];
};

export type RequirementDraftSaveAck = {
  requestId: string;
  markdown: string;
  criteria: string;
};

type SaveDraft = (
  value: RequirementDraftSave,
  requestId: string
) => Promise<RequirementDraftSaveAck | undefined>;
type Snapshot = { requestId: string; markdown: string; criteria: string };
type Attempt = Snapshot & {
  sourceRequestId: string;
  input: RequirementDraftSave;
  save: SaveDraft;
  onStart: (snapshot: Snapshot) => void;
};
type Scope = {
  requestId?: string;
  markdown: string;
  criteria: string;
  input?: RequirementDraftSave;
  busy: boolean;
  visible: boolean;
  save?: SaveDraft;
  onStart: (snapshot: Snapshot) => void;
};

type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed' | 'action-blocked';

export function useRequirementDraftAutosave(scope: Scope) {
  const latest = useRef(scope);
  const mounted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inFlight = useRef<Promise<boolean> | undefined>(undefined);
  const precedingSave = useRef<
    { sourceRequestId: string; ack: RequirementDraftSaveAck } | undefined
  >(undefined);
  const failed = useRef<Attempt | undefined>(undefined);
  const actionPending = useRef(false);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [queuedAction, setQueuedAction] = useState(false);

  const clearTimer = useCallback(() => clearTimeout(timer.current), []);
  const requestFor = useCallback((current: Scope) => {
    const saved = precedingSave.current;
    return saved && saved.sourceRequestId === current.requestId
      ? saved.ack.requestId
      : current.requestId;
  }, []);

  const dispatch = useCallback((attempt: Attempt) => {
    if (inFlight.current) return inFlight.current;
    const { input, requestId, markdown, criteria } = attempt;
    if (mounted.current) {
      attempt.onStart({ requestId, markdown, criteria });
      setStatus('saving');
    }
    const pending = (async () => {
      let ack: RequirementDraftSaveAck | undefined;
      try {
        ack = await attempt.save(input, requestId);
      } catch {
        // Keep the draft and the exact original operation for a bounded replay.
      }
      if (ack) {
        precedingSave.current = { sourceRequestId: attempt.sourceRequestId, ack };
        failed.current = undefined;
        if (mounted.current) setStatus('saved');
        return true;
      }
      failed.current = attempt;
      if (mounted.current) setStatus('failed');
      return false;
    })().finally(() => {
      if (inFlight.current === pending) inFlight.current = undefined;
    });
    inFlight.current = pending;
    return pending;
  }, []);

  const replayFailure = useCallback(() => {
    const attempt = failed.current;
    // If a fresher form is already visible, the host still checks the exact
    // event ID and payload; this replay cannot affect the new writer's draft.
    return attempt ? dispatch(attempt) : Promise.resolve(false);
  }, [dispatch]);

  const saveNow = useCallback(
    async (force = false, drain = false): Promise<boolean> => {
      clearTimer();
      if (actionPending.current) return false;
      while (inFlight.current) {
        const saved = await inFlight.current;
        if (!drain || actionPending.current) return saved;
        if (!saved && !(await replayFailure())) return false;
      }
      const current = latest.current;
      const requestId = requestFor(current);
      if (current.busy || !current.requestId || !requestId || !current.input || !current.save)
        return true;

      // A transport failure can mean the host already committed this save.
      // Recover the exact original operation before sending a different payload.
      if (failed.current) {
        if (!force && failed.current.input === current.input) return false;
        if (!(await replayFailure())) return false;
        return saveNow(false, false);
      }
      const previous = precedingSave.current?.ack;
      if (
        previous?.requestId === requestId &&
        previous.markdown === current.markdown &&
        previous.criteria === current.criteria
      )
        return true;
      const { input, save, requestId: sourceRequestId, markdown, criteria, onStart } = current;
      const saved = await dispatch({
        input,
        save,
        sourceRequestId,
        requestId,
        markdown,
        criteria,
        onStart,
      });
      if (mounted.current && !actionPending.current && latest.current.input !== input) {
        clearTimer();
        timer.current = setTimeout(() => void saveNow(), AUTOSAVE_MS);
      }
      return saved;
    },
    [clearTimer, dispatch, replayFailure, requestFor]
  );

  useLayoutEffect(() => {
    latest.current = scope;
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimer();
      // Drain the latest snapshot against the saved request ID even after the
      // view leaves. At most one replay is attempted per transport failure.
      void saveNow(true, true);
    };
  }, [clearTimer, saveNow]);
  useLayoutEffect(() => {
    clearTimer();
    if (!scope.input || scope.busy || queuedAction || actionPending.current) return;
    if (!scope.visible) void saveNow(true, true);
    else timer.current = setTimeout(() => void saveNow(), AUTOSAVE_MS);
    return clearTimer;
  }, [scope.input, scope.busy, scope.visible, queuedAction, clearTimer, saveNow]);

  async function runAction(run: (requestId?: string) => Promise<boolean>) {
    clearTimer();
    if (actionPending.current) return false;
    actionPending.current = true;
    setQueuedAction(true);
    try {
      if (inFlight.current) await inFlight.current;
      if (failed.current && !(await replayFailure())) {
        if (mounted.current) setStatus('action-blocked');
        return false;
      }
      if (!mounted.current) return false;
      return await run(requestFor(latest.current));
    } finally {
      actionPending.current = false;
      if (mounted.current) setQueuedAction(false);
      else void saveNow(true, true);
    }
  }

  return { status, queuedAction, runAction, flush: () => void saveNow(true, true) };
}
