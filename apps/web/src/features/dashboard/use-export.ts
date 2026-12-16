import type { CreateExportInput, Export, Period } from '@bms/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api/client';
import { reportRefusal } from '../../api/locked';
import { newIdempotencyKey } from '../assistance/log-model';

export type ExportState = 'idle' | 'working' | 'ready' | 'failed' | 'slow';

/** Polling: every 2 s, for at most 3 minutes; after that the page says so and stops. */
export const POLL_EVERY_MS = 2000;
export const POLL_LIMIT_MS = 3 * 60 * 1000;
/** A retry only goes back to an earlier statement export requested within this time; an older PDF may be stale, so a new one is made. */
export const REUSE_WINDOW_MS = 15 * 60 * 1000;

type Dashboard = Extract<CreateExportInput, { kind: 'dashboard' }>;
type Statement = Extract<CreateExportInput, { kind: 'statement' }>;

/** What the page showed: its countries, period and the snapshot version of each country. */
export interface ExportPage { countryIds: readonly string[]; period: Period; versions: ReadonlyArray<{ countryId: string; version: string | null }> }

export interface ExportRequest {
  /** The `x-country-id` header: a chosen country where the user holds `export` (a statement: the person's country). */
  countryId: string;
  body: Omit<Dashboard, 'displayTimeZone' | 'snapshotVersions'> | Omit<Statement, 'displayTimeZone'>;
  /** Only for a dashboard export: what the page showed, so the export can freeze exactly those versions. */
  page?: ExportPage;
}

const samePeriod = (a: Period, b: Period): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The versions the page showed, or undefined when the dialog's countries or period differ from the page's
 * (then the server freezes the current figures) or any version is unknown.
 */
export function snapshotsFor(countryIds: readonly string[], period: Period, page: ExportPage | undefined): Array<{ countryId: string; version: string }> | undefined {
  if (!page) return undefined;
  const a = [...countryIds].sort();
  const b = [...page.countryIds].sort();
  if (a.length !== b.length || a.some((id, i) => id !== b[i]) || !samePeriod(period, page.period)) return undefined;
  const out: Array<{ countryId: string; version: string }> = [];
  for (const id of countryIds) {
    const v = page.versions.find((x) => x.countryId === id)?.version;
    if (!v) return undefined;
    out.push({ countryId: id, version: v });
  }
  return out.length ? out : undefined;
}

/** The link of a finished export; the browser then saves the file. */
export async function downloadExport(id: string): Promise<void> {
  const { url } = await api<{ url: string }>(`/api/reports/exports/${encodeURIComponent(id)}/download`);
  // Only a web link is followed (never javascript:, data: or file:); anything else is a server problem.
  let target: URL | null = null;
  if (!url) throw new ApiError(502, undefined);
  try { target = new URL(url); } catch {
    try { target = new URL(url, window.location.href); } catch { /* not a URL */ } // a path on this site
  }
  if (!target || (target.protocol !== 'https:' && target.protocol !== 'http:')) throw new ApiError(502, undefined);
  window.location.href = url;
}

const displayTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Creates one export and follows it. One Idempotency-Key per submit: it is kept when the request is retried after a
 * network error (the server may have received it) and dropped once the server answered. A second start while one is
 * being sent is ignored, so a double click sends one request.
 */
export function useExport(): {
  start: (req: ExportRequest) => Promise<void>;
  state: ExportState;
  error?: ApiError;
  /** Three polls in a row got no answer: the page says the status cannot be checked while it keeps trying. */
  pollFailed: boolean;
  exportRow?: Export;
  download: () => Promise<void>;
  reset: () => void;
} {
  const [state, setState] = useState<ExportState>('idle');
  const [error, setError] = useState<ApiError | undefined>();
  const [pollFailed, setPollFailed] = useState(false);
  const [exportRow, setExportRow] = useState<Export | undefined>();
  const sending = useRef(false);
  const attempt = useRef<{ key: string; fingerprint: string } | null>(null);
  const run = useRef(0); // a new start or reset cancels the polling of the one before
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const idRef = useRef<string | undefined>(undefined);
  /** The statement export the page stopped following (state 'slow'): a retry of the same statement looks at it first, so it is not requested twice. */
  const slowKey = useRef<string | undefined>(undefined); // identifies the statement being followed: person and language
  const slow = useRef<{ id: string; key: string; at: number } | null>(null);

  useEffect(() => () => { run.current += 1; clearTimeout(timer.current); }, []);

  const fail = (e: unknown) => {
    reportRefusal(e); // a locked country is said once, by the shell
    setError(e instanceof ApiError ? e : new ApiError(0, undefined));
    setState('failed');
  };

  const poll = useCallback((id: string, mine: number, since: number, requestedAt: number = since) => {
    let misses = 0;
    const tick = async () => {
      if (run.current !== mine) return;
      try {
        const row = await api<Export>(`/api/reports/exports/${encodeURIComponent(id)}`);
        if (run.current !== mine) return;
        misses = 0;
        setPollFailed(false);
        setExportRow(row);
        if (row.status === 'done') { setState('ready'); return; }
        if (row.status === 'failed') {
          setError(new ApiError(409, { error: row.error ?? 'pdf_failed', params: row.errorParams ?? {} }));
          setState('failed');
          return;
        }
      } catch (e) {
        if (run.current !== mine) return;
        if (e instanceof ApiError) { fail(e); return; } // a refusal ends it; a lost connection just tries again
        misses += 1;
        if (misses >= 3) setPollFailed(true);
      }
      if (Date.now() - since >= POLL_LIMIT_MS) { slow.current = slowKey.current ? { id, key: slowKey.current, at: requestedAt } : null; setState('slow'); return; }
      timer.current = setTimeout(() => void tick(), POLL_EVERY_MS);
    };
    timer.current = setTimeout(() => void tick(), POLL_EVERY_MS);
  }, []);

  const start = useCallback(async (req: ExportRequest) => {
    if (sending.current) return;
    sending.current = true;
    run.current += 1;
    clearTimeout(timer.current);
    const mine = run.current;
    const key = req.body.kind === 'statement' ? `${req.body.personId}:${req.body.lang}` : undefined;
    const earlier = slow.current && slow.current.key === key && Date.now() - slow.current.at < REUSE_WINDOW_MS ? slow.current : null;
    slow.current = null;
    slowKey.current = key;
    setError(undefined);
    setPollFailed(false);
    setExportRow(undefined);
    setState('working');
    if (earlier) {
      // The same statement was still being created when the page stopped checking: use that one when it has finished,
      // keep following it while it runs, and only ask for a new one when it failed or cannot be read.
      try {
        const row = await api<Export>(`/api/reports/exports/${encodeURIComponent(earlier.id)}`);
        if (run.current === mine && (row.status === 'done' || row.status === 'queued' || row.status === 'running')) {
          idRef.current = row.id;
          setExportRow(row);
          if (row.status === 'done') setState('ready');
          else poll(row.id, mine, Date.now(), earlier.at); // the window counts from the original request, not from this retry
          sending.current = false;
          return;
        }
      } catch { /* ask for a new one below */ }
    }
    const body: CreateExportInput = req.body.kind === 'dashboard'
      ? { ...req.body, displayTimeZone: displayTimeZone(), ...(snapshotsFor(req.body.countryIds, req.body.period, req.page) ? { snapshotVersions: snapshotsFor(req.body.countryIds, req.body.period, req.page)! } : {}) }
      : { ...req.body, displayTimeZone: displayTimeZone() };
    const fingerprint = JSON.stringify([req.countryId, body]);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { key: newIdempotencyKey(), fingerprint };
    try {
      const { id } = await api<{ id: string }>('/api/reports/exports', {
        method: 'POST', json: body, headers: { 'x-country-id': req.countryId, 'Idempotency-Key': attempt.current.key },
      });
      attempt.current = null;
      idRef.current = id;
      poll(id, mine, Date.now());
    } catch (e) {
      // A refusal is an answer: the next submit is a new one. Without an answer (network) the same key is used again.
      if (e instanceof ApiError) attempt.current = null;
      fail(e);
    } finally {
      sending.current = false;
    }
  }, [poll]);

  const download = useCallback(async () => {
    const id = idRef.current;
    if (!id) return;
    try {
      await downloadExport(id);
    } catch (e) {
      reportRefusal(e);
      setError(e instanceof ApiError ? e : new ApiError(0, undefined));
    }
  }, []);

  const reset = useCallback(() => {
    run.current += 1;
    clearTimeout(timer.current);
    setState('idle'); setError(undefined); setPollFailed(false); setExportRow(undefined);
  }, []);

  return { start, state, pollFailed, ...(error ? { error } : {}), ...(exportRow ? { exportRow } : {}), download, reset };
}
