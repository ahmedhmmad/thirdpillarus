import { useCallback, useEffect, useRef, useState } from 'react';
import { ApplyError, getConfig, saveDraft } from './api';
import type { Draft } from './types';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'retry';

interface Options {
  cc: string;
  /** The CSRF value in force (renewed from the config answer when the server refuses it). */
  csrf: { current: string };
  /** The latest answers; read at the moment of each save. */
  latest: { current: Draft };
  /** Called with exactly what was saved, so the page can drop the ID numbers it sent. */
  onSaved: (saved: Draft) => void;
  /** A refusal the page must show (expired, closed, an ID number the server refused). Saving stops. */
  onRefused: (e: ApplyError) => void;
}

/**
 * Saves the answers to the server: on a field's blur (soon), on each step change (now), and again with growing delays when the
 * connection fails. One request at a time; whatever changed meanwhile goes in the next. Nothing is written to the phone.
 */
export function useSaver({ cc, csrf, latest, onSaved, onRefused }: Options): { status: SaveStatus; touch: () => void; flushNow: () => Promise<boolean> } {
  const [status, setStatus] = useState<SaveStatus>('idle');
  const dirty = useRef(false);
  const busy = useRef<Promise<boolean> | null>(null);
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopped = useRef(false);
  const renewed = useRef(false);

  const run = useCallback(async (): Promise<boolean> => {
    if (stopped.current) return false;
    while (dirty.current) {
      dirty.current = false;
      const snapshot = latest.current;
      setStatus('saving');
      try {
        await saveDraft(cc, csrf.current, snapshot);
        attempt.current = 0;
        renewed.current = false;
        onSaved(snapshot);
        setStatus('saved');
      } catch (e) {
        dirty.current = true;
        if (e instanceof ApplyError && (e.status === 410 || e.status === 409 || e.code === 'invalid_id_number' || e.code === 'draft_too_large')) {
          dirty.current = false;
          // an answer the server refused can be corrected and saved again; an expired or closed application cannot
          stopped.current = e.status === 410 || e.status === 409;
          if (!stopped.current) setStatus('retry');
          onRefused(e);
          return false;
        }
        if (e instanceof ApplyError && e.status === 403 && !renewed.current) {
          // the CSRF pair is stale (the page was open for long, or in two windows): fetch a fresh one once and go again
          renewed.current = true;
          try { csrf.current = (await getConfig(cc)).csrfToken; continue; } catch { /* fall through to the retry below */ }
        }
        setStatus('retry');
        const wait = e instanceof ApplyError && typeof e.body.retryAfterSeconds === 'number' ? e.body.retryAfterSeconds * 1000 : Math.min(30_000, 1000 * 2 ** attempt.current);
        attempt.current += 1;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => { void flush(); }, wait);
        return false;
      }
    }
    return true;
  }, [cc, csrf, latest, onSaved, onRefused]);

  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    busy.current ??= run().finally(() => { busy.current = null; });
    return busy.current;
  }, [run]);

  /** A change is waiting: save it shortly (a blur is usually followed by the next field's focus). */
  const touch = useCallback(() => {
    if (stopped.current) return;
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, 400);
  }, [flush]);

  const flushNow = useCallback(async (): Promise<boolean> => {
    if (stopped.current) return false;
    dirty.current = true;
    // a save already in flight may not include the last change: wait for it, then save again
    if (busy.current) await busy.current;
    return flush();
  }, [flush]);

  useEffect(() => () => clearTimeout(timer.current), []);
  return { status, touch, flushNow };
}
