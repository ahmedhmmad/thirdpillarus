import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { PDFParse } from 'pdf-parse';
import { startTestDb, type TestDb } from '@bms/test-db';
import type { ExportData } from '@bms/shared';
import type { PgBoss } from 'pg-boss';
import { createBoss, startBoss } from '../boss';
import { renderPdf } from '../pdf/render-pdf';
import { dashboardData, statementData } from '../pdf/pdf-fixtures';
import { runReportPdf, type ReportPdfDeps } from './report-pdf';
import { runReportSweep } from './report-sweep';
import { exportRow, FakeS3, makeAdmin, seedExport, seedRequester, type Admin } from './report-export-fixtures';

const text = async (pdf: Buffer) => {
  const p = new PDFParse({ data: new Uint8Array(pdf) });
  try { return (await p.getText()).text; } finally { await p.destroy(); }
};
const FAKE_PDF = Buffer.from('%PDF-1.4 fake');
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };

describe('report pdf job', () => {
  let tdb: TestDb;
  let boss: PgBoss;
  let admin: Admin;
  let eg: string;
  let s3: FakeS3;
  let logs: Record<string, unknown>[];
  let db: ReturnType<TestDb['asRole']>;
  const deps = (over: Partial<ReportPdfDeps> = {}): ReportPdfDeps => ({
    db, s3, render: renderPdf, now: () => new Date(), log: (l) => void logs.push(l), heartbeatMs: 60_000, ...over,
  });
  const first = { retryCount: 0, retryLimit: 2 };
  const mk = (data: ExportData | null = dashboardData(), over: Record<string, unknown> = {}) => seedExport(admin, eg, data, over);

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    boss = createBoss(tdb.url);
    await startBoss(boss, tdb.url);
    admin = makeAdmin(tdb.url);
    eg = await seedRequester(admin);
    db = tdb.asRole('app_worker');
  });
  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await tdb?.stop();
  });
  beforeEach(async () => {
    s3 = new FakeS3();
    logs = [];
    await admin(`delete from report_exports`);
    await admin(`update countries set locked_at = null`);
    await admin(`update countries set name_en = 'Egypt' where id = $1`, [eg]);
  });

  it('renders a queued dashboard export to exports/<id>-1.pdf and finishes it', async () => {
    const id = await mk();
    await runReportPdf(deps(), { data: { exportId: id }, ...first });
    const row = await exportRow(admin, id);
    expect(row).toMatchObject({ status: 'done', attempt_count: 1, s3_key: `exports/${id}-1.pdf`, error: null });
    expect(row.expires_at).not.toBeNull();
    const obj = s3.objects.get(`exports/${id}-1.pdf`)!;
    expect(obj.contentType).toBe('application/pdf');
    expect(obj.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(row.size_bytes).toBe(obj.body.length);
  });

  it('renders a statement export from its frozen rows', async () => {
    const id = await mk(statementData(), { kind: 'statement' });
    await runReportPdf(deps(), { data: { exportId: id }, ...first });
    expect((await exportRow(admin, id)).status).toBe('done');
    const t = await text(s3.objects.get(`exports/${id}-1.pdf`)!.body);
    expect(t).toContain('TP-EG-0042');
  });

  it('exits without error when the export is not claimable (already done or unknown)', async () => {
    const id = await mk();
    await runReportPdf(deps(), { data: { exportId: id }, ...first });
    await runReportPdf(deps(), { data: { exportId: id }, ...first }); // a duplicate delivery
    await runReportPdf(deps(), { data: { exportId: '00000000-0000-4000-8000-0000000000ff' }, ...first });
    expect((await exportRow(admin, id)).attempt_count).toBe(1);
    expect(s3.objects.size).toBe(1);
  });

  it('renders the frozen report_data even after the source tables change', async () => {
    const id = await mk();
    await admin(`update countries set name_en = 'Changed Name' where id = $1`, [eg]);
    try {
      await runReportPdf(deps(), { data: { exportId: id }, ...first });
    } finally {
      await admin(`update countries set name_en = 'Egypt' where id = $1`, [eg]);
    }
    const t = await text(s3.objects.get(`exports/${id}-1.pdf`)!.body);
    expect(t).toContain('Egypt');
    expect(t).not.toContain('Changed Name');
  });

  it('releases a failed attempt, so the retry claims it at once and writes exports/<id>-2.pdf (C1)', async () => {
    const id = await mk();
    let calls = 0;
    const render: ReportPdfDeps['render'] = async (html, o) => { if (++calls === 1) throw new Error('chromium crashed'); return renderPdf(html, o); };
    await expect(runReportPdf(deps({ render }), { data: { exportId: id }, retryCount: 0, retryLimit: 2 })).rejects.toThrow('chromium crashed');
    expect(await exportRow(admin, id)).toMatchObject({ status: 'queued', heartbeat_at: null, attempt_count: 1 });
    await runReportPdf(deps({ render }), { data: { exportId: id }, retryCount: 1, retryLimit: 2 });
    expect(await exportRow(admin, id)).toMatchObject({ status: 'done', attempt_count: 2, s3_key: `exports/${id}-2.pdf` });
    expect([...s3.objects.keys()]).toEqual([`exports/${id}-2.pdf`]);
  });

  it('fails with pdf_failed on the last attempt and does not throw', async () => {
    const id = await mk();
    const render: ReportPdfDeps['render'] = async () => { throw new Error('boom'); };
    await runReportPdf(deps({ render }), { data: { exportId: id }, retryCount: 2, retryLimit: 2 });
    expect(await exportRow(admin, id)).toMatchObject({ status: 'failed', error: 'pdf_failed' });
  });

  it('fails an export whose report_data is gone, without retrying', async () => {
    const id = await mk(null);
    await runReportPdf(deps(), { data: { exportId: id }, ...first });
    expect(await exportRow(admin, id)).toMatchObject({ status: 'failed', error: 'pdf_failed' });
  });

  it('ends failed with country_locked and the country name when the country is locked at the start, without throwing or rendering', async () => {
    const id = await mk();
    await admin(`update countries set locked_at = now() where id = $1`, [eg]);
    let rendered = 0;
    await runReportPdf(deps({ render: async (h, o) => { rendered++; return renderPdf(h, o); } }), { data: { exportId: id }, ...first });
    expect(await exportRow(admin, id)).toMatchObject({ status: 'failed', error: 'country_locked', error_params: { countryName: 'Egypt' } });
    expect(rendered).toBe(0);
    expect(s3.objects.size).toBe(0);
  });

  it('deletes the uploaded object when the country is locked during rendering', async () => {
    const id = await mk();
    const render: ReportPdfDeps['render'] = async () => { await admin(`update countries set locked_at = now() where id = $1`, [eg]); return FAKE_PDF; };
    await runReportPdf(deps({ render }), { data: { exportId: id }, ...first });
    expect(await exportRow(admin, id)).toMatchObject({ status: 'failed', error: 'country_locked', s3_key: null });
    expect(s3.objects.size).toBe(0);
    expect(s3.deleted).toEqual([`exports/${id}-1.pdf`]);
  });

  it('ends failed with permission_revoked when the requester lost the permission', async () => {
    const id = await mk();
    await admin(`delete from user_country_roles where user_id = '00000000-0000-0000-0000-0000000000b1'`);
    try {
      await runReportPdf(deps(), { data: { exportId: id }, ...first });
      expect(await exportRow(admin, id)).toMatchObject({ status: 'failed', error: 'permission_revoked' });
    } finally {
      await admin(`insert into user_country_roles (user_id, country_id, role) values ('00000000-0000-0000-0000-0000000000b1', $1, 'country_manager')`, [eg]);
    }
  });

  it('a stale attempt cannot finish: the sweeper requeues, attempt 2 finishes, attempt 1 resumes and its object is deleted', async () => {
    const id = await mk();
    const hold = gate();
    const slow: ReportPdfDeps['render'] = async () => { await hold.p; return FAKE_PDF; };
    const one = runReportPdf(deps({ render: slow }), { data: { exportId: id }, ...first });
    for (let i = 0; i < 100 && (await exportRow(admin, id)).attempt_count < 1; i++) await new Promise((r) => setTimeout(r, 50));
    await admin(`update report_exports set heartbeat_at = now() - interval '4 minutes' where id = $1`, [id]);
    const swept = await runReportSweep({ db, boss, now: () => new Date(), log: () => undefined });
    expect(swept.requeued).toBe(1);
    await runReportPdf(deps(), { data: { exportId: id }, retryCount: 1, retryLimit: 2 });
    expect(await exportRow(admin, id)).toMatchObject({ status: 'done', attempt_count: 2, s3_key: `exports/${id}-2.pdf` });
    hold.open();
    await one;
    expect(await exportRow(admin, id)).toMatchObject({ status: 'done', s3_key: `exports/${id}-2.pdf` });
    expect(s3.deleted).toContain(`exports/${id}-1.pdf`);
    expect([...s3.objects.keys()]).toEqual([`exports/${id}-2.pdf`]);
  });

  it('aborts the render when the heartbeat says the attempt is no longer current', async () => {
    const id = await mk();
    let closed = false;
    const hold = gate();
    const render: ReportPdfDeps['render'] = (_h, o) => {
      o?.onBrowser?.({ close: async () => { closed = true; hold.open(); } } as never, 'm');
      return hold.p.then(() => { throw new Error('browser closed'); });
    };
    const run = runReportPdf(deps({ render, heartbeatMs: 50 }), { data: { exportId: id }, ...first });
    for (let i = 0; i < 100 && (await exportRow(admin, id)).attempt_count < 1; i++) await new Promise((r) => setTimeout(r, 20));
    await admin(`update report_exports set attempt_count = 5 where id = $1`, [id]); // another attempt took over
    await run; // returns, does not throw, does not release or finish
    expect(closed).toBe(true);
    expect(await exportRow(admin, id)).toMatchObject({ status: 'running', attempt_count: 5 });
    expect(s3.objects.size).toBe(0);
  });

  it('deletes the uploaded object when the heartbeat turns false right after the put', async () => {
    const id = await mk();
    const slowPut = new (class extends FakeS3 {
      override async put(key: string, body: Buffer, contentType: string): Promise<void> {
        await super.put(key, body, contentType);
        await admin(`update report_exports set attempt_count = 9 where id = $1`, [id]); // another attempt took over
        await new Promise((r) => setTimeout(r, 400)); // the next beat (50 ms) sees it and marks this attempt lost
      }
    })();
    await runReportPdf(deps({ s3: slowPut, render: async () => FAKE_PDF, heartbeatMs: 50 }), { data: { exportId: id }, ...first });
    expect(slowPut.objects.size).toBe(0);
    expect(slowPut.deleted).toEqual([`exports/${id}-1.pdf`]);
    expect(await exportRow(admin, id)).toMatchObject({ status: 'running', attempt_count: 9, s3_key: null });
    expect(logs[0]).toMatchObject({ outcome: 'stale' });
  });

  it('logs one line per call with ids and codes only', async () => {
    const dash = dashboardData();
    const st = statementData();
    const a = await mk(dash);
    const b = await mk(st, { kind: 'statement' });
    await runReportPdf(deps(), { data: { exportId: a }, ...first });
    await runReportPdf(deps(), { data: { exportId: b }, ...first });
    const c = await mk(dash);
    await runReportPdf(deps({ render: async () => { throw new Error(`secret ${st.personName}`); } }), { data: { exportId: c }, retryCount: 2, retryLimit: 2 });
    expect(logs).toHaveLength(3);
    expect(logs[0]).toMatchObject({ event: 'reporting.pdf', exportId: a, kind: 'dashboard', attempt: 1, outcome: 'done' });
    expect(logs[0]!.sizeBytes).toBeGreaterThan(1000);
    expect(typeof logs[0]!.ms).toBe('number');
    expect(logs[1]).toMatchObject({ kind: 'statement', outcome: 'done' });
    expect(logs[2]).toMatchObject({ outcome: 'failed', error: 'pdf_failed' });
    const all = JSON.stringify(logs);
    for (const secret of [st.personName, st.familyRef, 'Egypt', 'report_data', 'Food parcels', 'secret']) expect(all).not.toContain(secret);
    for (const l of logs) expect(l).not.toHaveProperty('alert');
  });

  describe('Arabic PDF with 30 programs (Review Focus 5)', () => {
    it('renders, and the same HTML has no overflow, no bar wider than its track, and the Arabic font loaded', async () => {
      const data = dashboardData({ lang: 'ar', programs: 30, sameRange: false });
      const id = await mk(data, { lang: 'ar' });
      let html = '';
      await runReportPdf(deps({ render: async (h, o) => { html = h; return renderPdf(h, o); } }), { data: { exportId: id }, ...first });
      const pdf = s3.objects.get(`exports/${id}-1.pdf`)!.body;
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(await text(pdf)).toContain('412');
      expect(html).toContain('<html lang="ar" dir="rtl">');

      const browser = await chromium.launch({ executablePath: process.env.PDF_CHROMIUM_PATH || undefined, chromiumSandbox: true });
      try {
        const page = await (await browser.newContext({ viewport: { width: 794, height: 1123 } })).newPage();
        await page.setContent(html, { waitUntil: 'load' });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const r = await page.evaluate(() => {
          const over = [...document.querySelectorAll('body, body *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => `${e.tagName}.${e.className}`);
          const wide = [...document.querySelectorAll('.bar')].filter((b) => (b as HTMLElement).offsetWidth > ((b.parentElement as HTMLElement).clientWidth + 0.5)).length;
          return { over, wide, bars: document.querySelectorAll('.bar').length, font: document.fonts.check('16px "IBM Plex Sans Arabic"'), docW: document.documentElement.scrollWidth };
        });
        expect(r.over).toEqual([]);
        expect(r.bars).toBeGreaterThan(30);
        expect(r.wide).toBe(0);
        expect(r.font).toBe(true);
        expect(r.docW).toBeLessThanOrEqual(794);
      } finally {
        await browser.close();
      }
    });
  });
});
