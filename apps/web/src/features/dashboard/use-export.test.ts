import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadExport, POLL_LIMIT_MS, REUSE_WINDOW_MS, snapshotsFor, useExport, type ExportRequest } from './use-export';

const EG = '22222222-2222-4222-8222-222222222222';
const GZ = '11111111-1111-4111-8111-111111111111';
const ID = 'e0000000-0000-4000-8000-000000000001';
const base = { id: ID, kind: 'dashboard', fileName: 'metrics.pdf', createdAt: '2026-12-12T09:00:00Z', dataAsOf: '2026-12-12T09:00:00Z' };

const req = (over: Partial<ExportRequest> = {}): ExportRequest => ({
  countryId: EG,
  body: { kind: 'dashboard', countryIds: [EG, GZ], period: { kind: 'month' }, sections: ['key_figures'], lang: 'en' },
  page: { countryIds: [GZ, EG], period: { kind: 'month' }, versions: [{ countryId: EG, version: '7' }, { countryId: GZ, version: '3' }] },
  ...over,
});

type Call = { url: string; method: string; headers: Headers; body: unknown };
let calls: Call[];
let answers: Array<() => Response | Promise<Response>>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  answers = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET', headers: new Headers(init.headers), body: init.body ? JSON.parse(init.body as string) : null });
    const next = answers.shift();
    if (!next) throw new Error(`unexpected request ${url}`);
    return next();
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('snapshotsFor', () => {
  it('returns the page versions only when countries (any order) and period are the same', () => {
    const page = req().page!;
    expect(snapshotsFor([EG, GZ], { kind: 'month' }, page)).toEqual([{ countryId: EG, version: '7' }, { countryId: GZ, version: '3' }]);
    expect(snapshotsFor([EG], { kind: 'month' }, page)).toBeUndefined();
    expect(snapshotsFor([EG, GZ], { kind: 'year' }, page)).toBeUndefined();
    expect(snapshotsFor([EG, GZ], { kind: 'custom', from: '2026-12-01', to: '2026-12-05' }, { ...page, period: { kind: 'custom', from: '2026-12-01', to: '2026-12-06' } })).toBeUndefined();
    expect(snapshotsFor([EG, GZ], { kind: 'month' }, { ...page, versions: [{ countryId: EG, version: null }, { countryId: GZ, version: '3' }] })).toBeUndefined();
    expect(snapshotsFor([EG], { kind: 'month' }, undefined)).toBeUndefined();
  });
});

describe('useExport', () => {
  it('sends one request with one key and the time zone; a second start while sending is ignored', async () => {
    answers.push(() => json({ id: ID }, 202));
    const { result } = renderHook(() => useExport());
    await act(async () => { void result.current.start(req()); void result.current.start(req()); });
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe('/api/reports/exports');
    expect(posts[0]!.headers.get('Idempotency-Key')).toMatch(/\S{8,}/);
    expect(posts[0]!.headers.get('x-country-id')).toBe(EG);
    expect((posts[0]!.body as { displayTimeZone: string }).displayTimeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect((posts[0]!.body as { snapshotVersions: unknown }).snapshotVersions).toEqual([{ countryId: EG, version: '7' }, { countryId: GZ, version: '3' }]);
    expect(result.current.state).toBe('working');
  });

  it('sends no snapshotVersions after a country changed', async () => {
    answers.push(() => json({ id: ID }, 202));
    const { result } = renderHook(() => useExport());
    await act(async () => { await result.current.start(req({ body: { kind: 'dashboard', countryIds: [EG], period: { kind: 'month' }, sections: ['key_figures'], lang: 'en' } })); });
    expect(calls[0]!.body).not.toHaveProperty('snapshotVersions');
  });

  it('reuses the key after a network error and takes a new one after a refusal', async () => {
    answers.push(() => { throw new TypeError('network'); }, () => json({ error: 'export_limit', params: { max: 3 } }, 429), () => json({ id: ID }, 202));
    const { result } = renderHook(() => useExport());
    await act(async () => { await result.current.start(req()); });
    expect(result.current.state).toBe('failed');
    await act(async () => { await result.current.start(req()); });
    expect(result.current.error?.status).toBe(429);
    await act(async () => { await result.current.start(req()); });
    const keys = calls.filter((c) => c.method === 'POST').map((c) => c.headers.get('Idempotency-Key'));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('polls every 2 s through queued, running, queued, running, done, then downloads through the link', async () => {
    const loc = { href: '' };
    vi.stubGlobal('location', loc);
    const st = (status: string) => () => json({ ...base, status });
    answers.push(() => json({ id: ID }, 202), st('queued'), st('running'), st('queued'), st('running'), st('done'), () => json({ url: 'https://files.example/metrics.pdf' }));
    const { result } = renderHook(() => useExport());
    await act(async () => { await result.current.start(req()); });
    expect(calls).toHaveLength(1);
    for (let i = 0; i < 4; i += 1) { await tick(2000); expect(result.current.state).toBe('working'); }
    expect(calls).toHaveLength(5);
    await tick(2000);
    expect(result.current.state).toBe('ready');
    expect(result.current.exportRow?.fileName).toBe('metrics.pdf');
    await tick(10_000);
    expect(calls).toHaveLength(6); // polling stopped
    await act(async () => { await result.current.download(); });
    expect(calls[6]!.url).toBe(`/api/reports/exports/${ID}/download`);
    expect(loc.href).toBe('https://files.example/metrics.pdf');
  });

  it('a failed export carries its code and params', async () => {
    answers.push(() => json({ id: ID }, 202), () => json({ ...base, status: 'failed', error: 'country_locked', errorParams: { countryName: 'Egypt' } }));
    const { result } = renderHook(() => useExport());
    await act(async () => { await result.current.start(req()); });
    await tick(2000);
    expect(result.current.state).toBe('failed');
    expect(result.current.error?.body).toEqual({ error: 'country_locked', params: { countryName: 'Egypt' } });
  });

  it('after 3 minutes it is slow and stops polling', async () => {
    answers.push(() => json({ id: ID }, 202));
    for (let i = 0; i < 200; i += 1) answers.push(() => json({ ...base, status: 'running' }));
    const { result } = renderHook(() => useExport());
    await act(async () => { await result.current.start(req()); });
    await tick(POLL_LIMIT_MS + 4000);
    expect(result.current.state).toBe('slow');
    const n = calls.length;
    await tick(30_000);
    expect(calls).toHaveLength(n);
    expect(n).toBeLessThanOrEqual(92);
  });

  describe('a statement that went slow', () => {
    const PERSON = '33333333-3333-4333-8333-333333333333';
    const stmt = (): ExportRequest => ({ countryId: GZ, body: { kind: 'statement', personId: PERSON, lang: 'en' } });
    const goSlow = async (result: { current: ReturnType<typeof useExport> }) => {
      answers.push(() => json({ id: ID }, 202));
      for (let i = 0; i < 200; i += 1) answers.push(() => json({ ...base, kind: 'statement', status: 'running' }));
      await act(async () => { await result.current.start(stmt()); });
      await tick(POLL_LIMIT_MS + 4000);
      expect(result.current.state).toBe('slow');
      answers.length = 0;
    };

    it('a retry offers the earlier export when it has finished, without a new request', async () => {
      const { result } = renderHook(() => useExport());
      await goSlow(result);
      const n = calls.length;
      answers.push(() => json({ ...base, kind: 'statement', status: 'done', finishedAt: '2026-12-12T09:05:00Z' }));
      await act(async () => { await result.current.start(stmt()); });
      expect(result.current.state).toBe('ready');
      expect(result.current.exportRow?.id).toBe(ID);
      expect(calls.slice(n).map((c) => `${c.method} ${c.url}`)).toEqual([`GET /api/reports/exports/${ID}`]);
    });

    it('reuses the earlier export 14 minutes after it was requested, and requests a new one after 16', async () => {
      const PERIOD = 60_000;
      const early = renderHook(() => useExport());
      await goSlow(early.result);
      await tick(11 * PERIOD); // about 14 minutes after the request
      let n = calls.length;
      answers.push(() => json({ ...base, kind: 'statement', status: 'done', finishedAt: '2026-12-12T09:05:00Z' }));
      await act(async () => { await early.result.current.start(stmt()); });
      expect(early.result.current.state).toBe('ready');
      expect(calls.slice(n).map((c) => c.method)).toEqual(['GET']);

      const late = renderHook(() => useExport());
      await goSlow(late.result);
      await tick(13 * PERIOD); // about 16 minutes after the request
      n = calls.length;
      answers.push(() => json({ id: 'e0000000-0000-4000-8000-000000000002' }, 202));
      await act(async () => { await late.result.current.start(stmt()); });
      expect(calls.slice(n).map((c) => c.method)).toEqual(['POST']);
      expect(REUSE_WINDOW_MS).toBe(15 * PERIOD);
    });

    it('chained retries do not extend the window: a retry at 14 minutes follows it, one at 28 minutes asks for a new export', async () => {
      const MIN = 60_000;
      const { result } = renderHook(() => useExport());
      await goSlow(result); // requested at 0, 184 s have passed
      await tick(14 * MIN - 184_000);
      answers.push(() => json({ ...base, kind: 'statement', status: 'running' }), ...Array.from({ length: 200 }, () => () => json({ ...base, kind: 'statement', status: 'running' })));
      let n = calls.length;
      await act(async () => { await result.current.start(stmt()); });
      expect(calls.slice(n).some((c) => c.method === 'POST')).toBe(false); // 14:00: the earlier export is followed
      await tick(POLL_LIMIT_MS + 4000); // slow again, about 17 minutes after the request
      expect(result.current.state).toBe('slow');
      await tick(11 * MIN - 4000 - POLL_LIMIT_MS); // 28 minutes after the request
      answers.length = 0;
      answers.push(() => json({ id: 'e0000000-0000-4000-8000-000000000002' }, 202));
      n = calls.length;
      await act(async () => { await result.current.start(stmt()); });
      expect(calls.slice(n).map((c) => c.method)).toEqual(['POST']);
    });

    it('a retry at exactly 15 minutes asks for a new export', async () => {
      const { result } = renderHook(() => useExport());
      await goSlow(result);
      await tick(15 * 60_000 - 184_000);
      answers.push(() => json({ id: 'e0000000-0000-4000-8000-000000000002' }, 202));
      const n = calls.length;
      await act(async () => { await result.current.start(stmt()); });
      expect(calls.slice(n).map((c) => c.method)).toEqual(['POST']);
    });

    it('a retry keeps following the earlier export while it runs, and asks for a new one only when it failed', async () => {
      const { result } = renderHook(() => useExport());
      await goSlow(result);
      const n = calls.length;
      answers.push(() => json({ ...base, kind: 'statement', status: 'running' }), () => json({ ...base, kind: 'statement', status: 'running' }));
      await act(async () => { await result.current.start(stmt()); });
      expect(result.current.state).toBe('working');
      expect(calls.slice(n).some((c) => c.method === 'POST')).toBe(false);
      await tick(POLL_LIMIT_MS + 4000); // slow again; now the earlier one failed
      answers.length = 0;
      answers.push(() => json({ ...base, kind: 'statement', status: 'failed', error: 'pdf_failed' }), () => json({ id: 'e0000000-0000-4000-8000-000000000002' }, 202));
      const m = calls.length;
      await act(async () => { await result.current.start(stmt()); });
      expect(calls.slice(m).map((c) => c.method)).toEqual(['GET', 'POST']);
    });
  });

  it('after 3 failed polls in a row it says the status cannot be checked, keeps polling, and clears the notice on the next success', async () => {
    const fail = () => { throw new TypeError('network'); };
    answers.push(() => json({ id: ID }, 202), fail, fail, () => json({ ...base, status: 'running' }), fail, fail, fail, () => json({ ...base, status: 'running' }));
    const { result } = renderHook(() => useExport());
    await act(async () => { await result.current.start(req()); });
    await tick(2000); await tick(2000);
    expect(result.current.pollFailed).toBe(false); // two in a row
    await tick(2000); // a success resets the count
    await tick(2000); await tick(2000);
    expect(result.current.pollFailed).toBe(false);
    await tick(2000); // third failure in a row
    expect(result.current.pollFailed).toBe(true);
    expect(result.current.state).toBe('working');
    await tick(2000);
    expect(result.current.pollFailed).toBe(false);
  });
});

describe('downloadExport', () => {
  it('navigates only to http(s) links', async () => {
    const loc = { href: 'https://app.example/' };
    vi.stubGlobal('location', loc);
    answers.push(() => json({ url: 'https://files.example/a.pdf' }));
    await downloadExport(ID);
    expect(loc.href).toBe('https://files.example/a.pdf');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '']) {
      loc.href = 'https://app.example/';
      answers.push(() => json({ url: bad }));
      await expect(downloadExport(ID)).rejects.toMatchObject({ status: 502 });
      expect(loc.href).toBe('https://app.example/');
    }
  });
});
