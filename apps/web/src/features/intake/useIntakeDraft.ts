import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { classifyApiError, type ApiFailure } from './validate';

export type DraftStatus = 'idle' | 'saving' | 'saved' | 'error';
export const AUTOSAVE_MS = 2000;

/**
 * Debounced draft autosave. The first save POSTs the draft, every later one PUTs the whole payload (an omitted idNumber keeps the
 * sealed one, '' clears it). Saves never overlap. A failure is kept as `failure` for an inline message; the next edit tries again.
 */
export function useIntakeDraft(countryId: string, payload: unknown, enabled: boolean) {
  const [status, setStatus] = useState<DraftStatus>('idle');
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const idRef = useRef<string | null>(null);
  const latest = useRef(payload);
  const lastSent = useRef<string | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  latest.current = payload;
  const serialized = JSON.stringify(payload);

  const save = useCallback((): Promise<string | null> => {
    const run = async (): Promise<string | null> => {
      const body = JSON.stringify(latest.current);
      if (idRef.current && body === lastSent.current) return idRef.current;
      setStatus('saving');
      try {
        const headers = { 'x-country-id': countryId };
        if (!idRef.current) {
          const r = await api<{ id: string }>('/api/intake/drafts', { headers, json: { payload: JSON.parse(body) } });
          idRef.current = r.id;
        } else {
          await api(`/api/intake/drafts/${idRef.current}`, { headers, method: 'PUT', json: { payload: JSON.parse(body) } });
        }
        lastSent.current = body;
        setFailure(null);
        setStatus('saved');
        return idRef.current;
      } catch (e) {
        setFailure(classifyApiError(e));
        setStatus('error');
        return null;
      }
    };
    const next = chain.current.then(run, run);
    chain.current = next;
    return next;
  }, [countryId]);

  useEffect(() => {
    if (!enabled) return;
    timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(timer.current);
  }, [serialized, enabled, save]);

  /** Saves now (cancelling the pending debounce) and resolves to the draft id, or null if the save failed. */
  const flush = useCallback((): Promise<string | null> => {
    clearTimeout(timer.current);
    return save();
  }, [save]);

  return { status, failure, flush };
}
