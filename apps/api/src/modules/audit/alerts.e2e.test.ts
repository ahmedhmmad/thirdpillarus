import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('misuse alerts', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string;
  let first: { id: string; email: string; sub: string }, second: { id: string; email: string; sub: string }, worker: { id: string };
  let firstS: Session, secondS: Session, manager: Session;
  const families: string[] = [];

  const alert = async (user: string, o: { signal?: string; from?: string; to?: string; count?: number; at?: string } = {}) => (await h.admin<{ id: string }>(
    `insert into misuse_alerts (country_id, user_id, signal, count, limit_value, window_from, window_to, created_at) values ($1,$2,$3,$4,60,$5,$6,$7) returning id`,
    [gz, user, o.signal ?? 'opens', o.count ?? 61, o.from ?? '2026-11-10T12:00:00Z', o.to ?? '2026-11-10T13:00:00Z', o.at ?? '2026-11-10T12:30:00Z']))[0]!.id;
  const open = (user: string, household: string, at: string) => h.admin(
    `insert into record_opens (user_id, household_id, country_id, hour, opened_at) values ($1,$2,$3,date_trunc('hour',$4::timestamptz,'UTC'),$4)`, [user, household, gz, at]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    first = await h.newUser([[gz, 'system_admin']]);
    second = await h.newUser([[gz, 'system_admin']]);
    worker = await h.newUser([[gz, 'case_worker']]);
    [firstS, secondS, manager] = [await h.login(first), await h.login(second), await h.login(await h.newUser([[gz, 'country_manager']]))];
    for (const n of [1, 2]) {
      families.push((await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, ref_code) values ($1,'active','staff','ar',$2) returning id`, [gz, `TP-GZ-AL${n}`]))[0]!.id);
    }
  });
  afterAll(() => h?.stop());
  beforeEach(() => h.admin(`delete from misuse_alerts`));

  it('a Country Manager gets 403 with the reason and who can open it, on every route', async () => {
    const id = await alert(worker.id);
    for (const res of [await h.get('/api/alerts', manager), await h.get(`/api/alerts/${id}`, manager), await h.post(`/api/alerts/${id}/review`, manager, {})]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ error: 'permission_denied', missingPermission: 'users', params: { needsRole: 'system_admin' } });
    }
  });

  it('lists newest first, in pages, with who, what, the limit and who reviewed it', async () => {
    const old = await alert(worker.id, { at: '2026-11-08T12:30:00Z', from: '2026-11-08T12:00:00Z', to: '2026-11-08T13:00:00Z' });
    const b = await alert(first.id, { at: '2026-11-10T12:30:00Z' });
    const p1 = (await h.get('/api/alerts?limit=1', firstS).expect(200)).body;
    expect(p1.items).toEqual([{
      id: b, countryId: gz, person: { nameEn: expect.stringMatching(/^User /), nameAr: null }, aboutYou: true, signal: 'opens', count: 61, limit: 60,
      from: '2026-11-10T12:00:00.000Z', to: '2026-11-10T13:00:00.000Z', createdAt: '2026-11-10T12:30:00.000Z', reviewedAt: null, reviewedBy: null, note: null,
    }]);
    const p2 = (await h.get(`/api/alerts?limit=1&cursor=${p1.nextCursor}`, firstS).expect(200)).body;
    expect(p2.items.map((x: Row) => [x.id, x.aboutYou])).toEqual([[old, false]]);
    expect(p2.nextCursor).toBeNull();
    await h.get('/api/alerts?cursor=zzz', firstS).expect(422);
  });

  it('shows what is behind it, by time and reference code or kind of file, for that person and time only', async () => {
    await open(worker.id, families[0]!, '2026-11-10T21:10:00Z');
    await open(worker.id, families[1]!, '2026-11-10T12:10:00Z'); // by day
    await open(first.id, families[1]!, '2026-11-10T21:12:00Z'); // someone else
    const person = randomUUID();
    await h.admin(`insert into persons (id, country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,'head','Test Head','1980-01-01','male')`, [person, gz, families[1]]);
    const log = (action: string, context: object, at: string) => h.admin(`insert into audit_log (at, action, kind, user_id, context) values ($1,$2,'business',$3,$4)`, [at, action, worker.id, JSON.stringify(context)]);
    await log('id_decrypt', { personId: person, countryId: gz }, '2026-11-10T21:20:00Z');
    await log('households_exported', { countryIds: [gz], rows: 12 }, '2026-11-10T21:30:00Z');
    await log('export_requested', { kind: 'statement', countryIds: [gz], personId: person }, '2026-11-10T21:40:00Z');
    const id = await alert(worker.id, { signal: 'off_hours', count: 4, from: '2026-11-10T20:00:00Z', to: '2026-11-11T04:00:00Z' });
    const res = await h.get(`/api/alerts/${id}`, firstS).expect(200);
    expect(res.body.events).toEqual([
      { at: '2026-11-10T21:40:00.000Z', kind: 'pdf_statement', refCode: null, rows: null },
      { at: '2026-11-10T21:30:00.000Z', kind: 'csv_families', refCode: null, rows: 12 },
      { at: '2026-11-10T21:20:00.000Z', kind: 'id', refCode: 'TP-GZ-AL2', rows: null },
      { at: '2026-11-10T21:10:00.000Z', kind: 'open', refCode: 'TP-GZ-AL1', rows: null },
    ]);
    expect(res.body).toMatchObject({ id, more: false });
    expect(JSON.stringify(res.body)).not.toContain('Test Head');
  });

  it('openings older than 90 days are said to be no longer kept', async () => {
    const day = 86_400_000;
    const at = (days: number) => new Date(Date.now() - days * day).toISOString();
    const kept = async (signal: string, days: number) => (await h.get(`/api/alerts/${await alert(worker.id, { signal, from: at(days), to: at(days - 1) })}`, firstS).expect(200)).body.opensKept;
    expect(await kept('opens', 91)).toBe(false);
    expect(await kept('opens', 89)).toBe(true);
    expect(await kept('exports', 91)).toBe(true); // in the audit log, which is never cleaned
  });

  it('the person it is about cannot review it: 403 alert_about_you', async () => {
    const id = await alert(first.id);
    const res = await h.post(`/api/alerts/${id}/review`, firstS, { note: 'nothing to see' }).expect(403);
    expect(res.body).toMatchObject({ error: 'alert_about_you', message: expect.stringContaining('Another System Admin must review it') });
    expect((await h.get('/api/alerts', secondS).expect(200)).body.items[0].reviewedAt).toBeNull();
  });

  it('reviewed with a note; reviewed twice, the first review stays', async () => {
    const id = await alert(worker.id);
    const one = (await h.post(`/api/alerts/${id}/review`, firstS, { note: ' Distribution day ' }).expect(200)).body;
    expect(one).toMatchObject({ note: 'Distribution day', reviewedBy: { nameEn: expect.any(String) }, reviewedAt: expect.any(String) });
    expect((await h.post(`/api/alerts/${id}/review`, secondS, { note: 'other' }).expect(200)).body).toEqual(one);
    const bare = await alert(first.id);
    expect((await h.post(`/api/alerts/${bare}/review`, secondS, {}).expect(200)).body).toMatchObject({ note: null, reviewedAt: expect.any(String) });
  });

  it('an unknown alert is 404 with a reason', async () => {
    expect((await h.get(`/api/alerts/${randomUUID()}`, firstS).expect(404)).body.error).toBe('alert_not_found');
    expect((await h.post(`/api/alerts/${randomUUID()}/review`, firstS, {}).expect(404)).body.error).toBe('alert_not_found');
  });

  it('the bell gives the name, the signal and the alert, never the id of the person', async () => {
    const id = await alert(worker.id);
    await h.admin(`insert into staff_notifications (user_id, country_id, kind, payload) values ($1,$2,'misuse_alert',$3)`, [first.id, gz, JSON.stringify({ userId: worker.id, signal: 'opens', count: 61, alertId: id })]);
    const item = (await h.get('/api/notifications', firstS).expect(200)).body.items[0];
    expect(item).toMatchObject({ kind: 'misuse_alert', payload: { actorName: expect.stringMatching(/^User /), signal: 'opens', count: 61, alertId: id } });
    expect(JSON.stringify(item)).not.toContain(worker.id);
  });
});
