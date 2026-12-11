import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { classifyApiError, type ApiFailure } from './validate';

export type DraftStatus = 'idle' | 'saving' | 'saved' | 'error';
export const AUTOSAVE_MS = 2000;

/**
 * Debounced draft autosave. The first save POSTs the draft, every later one PUTs the whole payload (an omitted idNumber keeps the
 * sealed one, '' clears it). Saves are strictly serialized, so the newest state is always the last one the server receives, whatever
 * order responses arrive in. A pending edit is flushed when the form unmounts, and the browser asks before closing the tab while
 * edits are unsaved. A failure is kept as `failure` for an inline message; the next edit tries again.
 */
export function useIntakeDraft(countryId: string, payload: unknown, enabled: boolean) {
  const [status, setStatus] = useState<DraftStatus>('idle');
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const idRef = useRef<string | null>(null);
  const latest = useRef(payload);
  const lastSent = useRef<string | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const enabledRef = useRef(enabled);
  const queued = useRef(0);
  latest.current = payload;
  enabledRef.current = enabled;
  const serialized = JSON.stringify(payload);

  const save = useCallback((): Promise<string | null> => {
    const run = async (): Promise<string | null> => {
      const body = JSON.stringify(latest.current);
      if (idRef.current && body === lastSent.current) {
        if (mounted.current && queued.current === 1) setStatus('saved');
        return idRef.current;
      }
      if (mounted.current) setStatus('saving');
      try {
        const headers = { 'x-country-id': countryId };
        if (!idRef.current) {
          const r = await api<{ id: string }>('/api/intake/drafts', { headers, json: { payload: JSON.parse(body) } });
          idRef.current = r.id;
        } else {
          await api(`/api/intake/drafts/${idRef.current}`, { headers, method: 'PUT', json: { payload: JSON.parse(body) } });
        }
        lastSent.current = body;
        if (mounted.current) {
          setSent(body);
          setFailure(null);
          // Only the last queued save reports "saved"; an earlier one finishing must not hide a newer one still going.
          if (queued.current === 1) setStatus('saved');
        }
        return idRef.current;
      } catch (e) {
        if (mounted.current) {
          setFailure(classifyApiError(e));
          setStatus('error');
        }
        return null;
      }
    };
    queued.current += 1;
    const next = chain.current.then(run, run).finally(() => { queued.current -= 1; });
    chain.current = next;
    return next;
  }, [countryId]);

  useEffect(() => {
    if (!enabled) return;
    timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(timer.current);
  }, [serialized, enabled, save]);

  // Leaving the form with an edit still waiting for its timer: send it now.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      if (enabledRef.current && JSON.stringify(latest.current) !== lastSent.current) void save();
    };
  }, [save]);

  const unsaved = enabled && serialized !== sent;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  /** Saves now (cancelling the pending debounce) and resolves to the draft id, or null if the save failed. Waits for a save already in flight. */
  const flush = useCallback((): Promise<string | null> => {
    clearTimeout(timer.current);
    return save();
  }, [save]);

  return { status, failure, flush, unsaved };
}
