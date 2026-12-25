import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { erasedSince, replayErasures, type ErasedEntry } from '../scripts/replay-erasures';
import { insertRow } from './full-family';

describe('deleting again after a restore (scripts/replay-erasures.ts)', () => {
  let db: TestDb;
  let c: pg.Client;
  let gz: string;
  let user: string;
  const q = async (t: string, p: unknown[] = []) => (await c.query(t, p)).rows as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const family = async () => {
    const h = await insertRow(c, 'households', { country_id: gz, status: 'active', intake_source: 'staff', preferred_language: 'ar' });
    await insertRow(c, 'persons', { country_id: gz, household_id: h.id, role_in_household: 'head', name_en: 'Restored' });
    return h.id as string;
  };
  const entry = (householdId: string, over: Partial<ErasedEntry> = {}): ErasedEntry => ({ erasureId: randomUUID(), householdId, countryId: gz, reason: 'request', requestedBy: user, requestedAt: '2027-01-01T08:00:00.000Z', ...over });
  const nameOf = async (h: string) => (await q(`select name_en from persons where household_id = $1`, [h]))[0]!.name_en;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    c = new pg.Client({ connectionString: db.url });
    await c.connect();
    gz = (await q(`select id from countries where code = 'GZ'`))[0]!.id;
    user = (await insertRow(c, 'users', { email: 'cm@x.org', name_en: 'CM' })).id;
    await q(`select set_config('app.user_id', $1, false)`, [user]); // an assistance event needs who logged it
  });
  afterAll(async () => { await c?.end(); await db?.stop(); });

  it('reads the deletions after the restore point from the day files, each once', () => {
    const e = entry(randomUUID());
    const line = (at: string, x: ErasedEntry, action = 'family_erased') => JSON.stringify({ action, at, context: x });
    const files = [`{"prev_sha256":null,"max_id":"1"}\n${line('2027-01-09T22:00:00Z', entry(randomUUID()))}\n`, `{"prev_sha256":"x","max_id":"2"}\n${line('2027-01-10T22:00:00Z', e)}\n${line('2027-01-10T22:00:00Z', e)}\n${line('2027-01-10T23:00:00Z', e, 'UPDATE')}\n`];
    expect(erasedSince(files, new Date('2027-01-10T00:00:00Z'))).toEqual([e]);
  });

  it('lists first; then deletes, also when the request is newer than the backup; a second run changes nothing', async () => {
    const [requested, missing] = [await family(), await family()];
    const known = (await insertRow(c, 'erasures', { country_id: gz, household_id: requested, reason: 'left', requested_by: user })).id as string;
    const entries = [entry(requested, { erasureId: known, reason: 'left' }), entry(missing), entry(randomUUID())];
    const results = async (apply: boolean) => (await replayErasures(c, entries, apply)).map((r) => r.result);
    expect(await results(false)).toEqual(['to_erase', 'to_erase', 'absent']);
    expect(await nameOf(missing)).toBe('Restored');
    expect(await results(true)).toEqual(['erased', 'erased', 'absent']);
    expect([await nameOf(requested), await nameOf(missing)]).toEqual(['Removed', 'Removed']);
    expect((await q(`select id, requested_by from erasures where household_id = $1`, [missing]))).toEqual([{ id: entries[1]!.erasureId, requested_by: user }]);
    expect(await results(true)).toEqual(['already', 'already', 'absent']);
  });

  it('a family that is blocked in the restored state is left for a person, and does not hold up the next one', async () => {
    const [blocked, unknownUser, fine] = [await family(), await family(), await family()];
    const person = (await q(`select id from persons where household_id = $1`, [blocked]))[0]!.id;
    const program = (await insertRow(c, 'programs', { code: 'RPL', name_ar: 'y', name_en: 'P' })).id;
    await insertRow(c, 'assistance_events', { country_id: gz, household_id: blocked, person_id: person, collected_by_person_id: person, program_id: program, type: 'food_parcel', method: 'cash', amount_minor: 100,
      currency: 'USD', fund: 'sadaqah', funding_source: 'pool', event_date: '2026-01-10', usd_per_unit: '1', usd_amount_minor: 100, flag_needs_review: true, source: 'web' });
    const r = await replayErasures(c, [entry(blocked), entry(unknownUser, { requestedBy: randomUUID() }), entry(fine)], true);
    expect(r.map((x) => [x.result, x.why])).toEqual([['needs_a_person', 'event_review'], ['needs_a_person', 'database error 23503'], ['erased', undefined]]);
    expect(await nameOf(blocked)).toBe('Restored');
  });
});
