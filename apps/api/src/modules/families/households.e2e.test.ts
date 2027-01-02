import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { FakeIdNumbers } from '../../platform/id-number.fake';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { buildListQuery } from './households.service';

type H = Awaited<ReturnType<typeof startHarness>>;
const ids = new FakeIdNumbers();

describe('beneficiaries list, search and household records', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session;
  let intakeOnly: Session;
  let viewer: Session;
  let workerUser: { id: string };
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);

  /** Inserts a household with a head (and optional extras) straight through the superuser connection. */
  async function seedHousehold(o: { country?: string; nameAr?: string | null; nameEn?: string | null; ref?: string | null; idNumber?: string; phone?: string; status?: string; source?: string; noHead?: boolean }) {
    const country = o.country ?? gz;
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,$2,'two_parents',$3,'ar',$4) returning id`,
      [country, o.status ?? 'active', o.source ?? 'staff', o.ref ?? null]);
    const personId = randomUUID();
    if (!o.noHead) {
      const s = o.idNumber ? await ids.seal(o.idNumber, `person:${personId}:national_id`) : null;
      await h.admin(
        `insert into persons (id, country_id, household_id, role_in_household, name_ar, name_en, dob, gender, id_number_enc, id_last4, id_hmac) values ($1,$2,$3,'head',$4,$5,'1980-01-01','male',$6,$7,$8)`,
        [personId, country, hh!.id, o.nameAr ?? null, o.nameEn ?? (o.nameAr ? null : 'Nameless'), s?.enc ?? null, s?.last4 ?? null, s?.hmac ?? null]);
      if (o.phone) {
        await h.admin(`insert into phone_numbers (e164) values ($1) on conflict do nothing`, [o.phone]);
        await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) select $1, $2, id, 'own' from phone_numbers where e164 = $3`, [country, personId, o.phone]);
      }
    }
    return { householdId: hh!.id, personId };
  }

  const list = (s: Session, qs = '') => inGz(h.get(`/api/households${qs}`, s));
  const ref = (res: { body: { items: Array<{ id: string }> } }) => res.body.items.map((i) => i.id);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    workerUser = await h.newUser([[gz, 'case_worker']]);
    worker = await h.login(workerUser);
    intakeOnly = await h.login(await h.newUser([[gz, 'intake_only']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
  });
  afterAll(() => h?.stop());

  it('"would you rent?" is saved for a displaced family only, by staff who may edit records', async () => {
    const { householdId } = await seedHousehold({ nameEn: 'Rent Answer' });
    const answer = (id: string, s: Session, wouldRent: unknown = 'yes') => inGz(h.patch(`/api/households/${id}/would-rent`, s, { wouldRent }));
    await h.admin(`update households set housing = '{"type":"owned"}' where id = $1`, [householdId]);
    expect((await answer(householdId, worker).expect(409)).body.error).toBe('would_rent_not_displaced');
    await h.admin(`update households set housing = '{"type":"displaced","answers":{"shelterType":"tent"}}' where id = $1`, [householdId]);
    await answer(householdId, viewer).expect(403);
    await answer(householdId, worker, true).expect(422);
    await answer(householdId, worker).expect(200);
    const saved = async () => (await h.admin<{ housing: unknown }>(`select housing from households where id = $1`, [householdId]))[0]!.housing;
    expect(await saved()).toEqual({ type: 'displaced', answers: { shelterType: 'tent', wouldRent: 'yes' } }); // the form's other answers stay
    for (const said of ['no', 'unsure']) {
      await answer(householdId, worker, said).expect(200);
      expect(await saved()).toEqual({ type: 'displaced', answers: { shelterType: 'tent', wouldRent: said } });
    }
    const other = await seedHousehold({ country: eg, nameEn: 'Elsewhere' });
    expect((await answer(other.householdId, worker).expect(404)).body.error).toBe('household_not_found');
  });

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  describe('search', () => {
    it('finds the Arabic name typed in another form (احمد finds أحمد, abd spaced)', async () => {
      const a = await seedHousehold({ nameAr: 'أحمد عبدالله', ref: 'TP-GZ-90001' });
      await seedHousehold({ nameAr: 'سعيد خالد', ref: 'TP-GZ-90002' });
      expect(ref(await list(worker, `?q=${encodeURIComponent('احمد')}`).expect(200))).toEqual([a.householdId]);
      expect(ref(await list(worker, `?q=${encodeURIComponent('احمد عبد الله')}`).expect(200))).toEqual([a.householdId]);
      expect(ref(await list(worker, `?q=${encodeURIComponent('أحمد')}`).expect(200))).toEqual([a.householdId]);
    });

    it('finds a bilingual person by the Arabic full name, the family name alone, the first name alone, variant spellings and the English name', async () => {
      // Arabic-only queries never reached the whole-string similarity threshold against name_search (Arabic + English):
      // every word of the query must match a word of the name instead.
      const inDenied = async (q: string) => ref(await list(worker, `?status=denied&q=${encodeURIComponent(q)}`).expect(200));
      const najjar = await seedHousehold({ nameAr: 'محمد أحمد النجار', nameEn: 'Mohammed Ahmad Al-Najjar', status: 'denied' });
      const shamala = await seedHousehold({ nameAr: 'فاطمة خالد أبو شمالة', nameEn: 'Fatima Khaled Abu Shamala', status: 'denied' });
      const hamdan = await seedHousehold({ nameAr: 'محمد أحمد حمدان', nameEn: 'Mohammed Ahmad Hamdan', status: 'denied' });

      expect(await inDenied('محمد أحمد النجار')).toEqual([najjar.householdId]);
      expect(await inDenied('النجار')).toEqual([najjar.householdId]);
      expect(await inDenied('نجار')).toEqual([najjar.householdId]);
      expect((await inDenied('محمد')).sort()).toEqual([najjar.householdId, hamdan.householdId].sort());
      expect(await inDenied('محمد النجار')).toEqual([najjar.householdId]); // first + family, the father's name skipped
      expect(await inDenied('احمد النجار')).toEqual([najjar.householdId]); // أحمد typed without hamza
      expect(await inDenied('فاطمه')).toEqual([shamala.householdId]); // ة typed as ه
      expect(await inDenied('ابو شماله')).toEqual([shamala.householdId]);
      expect(await inDenied('فاطِمة أبو شمالـة')).toEqual([shamala.householdId]); // a diacritic and a tatweel
      expect(await inDenied('Mohammed Al-Najjar')).toEqual([najjar.householdId]);
      expect(await inDenied('al-najjar')).toEqual([najjar.householdId]);
      expect(await inDenied('M Najjar')).toEqual([najjar.householdId]); // a one-letter word (an initial) is dropped
      expect(await inDenied('Fatima Shamala')).toEqual([shamala.householdId]);
      expect(await inDenied('Mohamed')).toEqual(expect.arrayContaining([najjar.householdId, hamdan.householdId])); // one letter off still matches
    });

    it('does not flood: a one- or two-letter query or an unrelated word matches nobody, and every word of the query must match', async () => {
      const inDenied = async (q: string) => ref(await list(worker, `?status=denied&q=${encodeURIComponent(q)}`).expect(200));
      await seedHousehold({ nameAr: 'محمود سعيد الكرد', nameEn: 'Mahmoud Saeed Al-Kurd', status: 'denied' });
      expect(await inDenied('م')).toEqual([]);
      expect(await inDenied('مح')).toEqual([]);
      expect(await inDenied('M')).toEqual([]);
      expect(await inDenied('ma')).toEqual([]);
      expect(await inDenied('زينب')).toEqual([]);
      expect(await inDenied('محمود النجار')).toEqual([]); // two real words, but no one person has both
      expect(await inDenied('-')).toEqual([]);
      expect(await inDenied('م ع')).toEqual([]); // only one-letter words: nothing to match
      expect(await inDenied('محمود الك')).toEqual([]); // a half-typed last word does not match by prefix (0026 explains why)
    });

    it('finds a household by phone in E.164 and in national format with the country code', async () => {
      const p = await seedHousehold({ nameEn: 'Phone Family', phone: '+970599123456' });
      for (const q of ['+970599123456', '0599 123 456', '٠٥٩٩١٢٣٤٥٦']) {
        expect(ref(await list(worker, `?q=${encodeURIComponent(q)}`).expect(200)), q).toEqual([p.householdId]);
      }
    });

    it('finds a household by reference code in either case', async () => {
      const r = await seedHousehold({ nameEn: 'Coded', ref: 'TP-GZ-00001' });
      expect(ref(await list(worker, '?q=TP-GZ-00001').expect(200))).toEqual([r.householdId]);
      expect(ref(await list(worker, '?q=tp-gz-00001').expect(200))).toEqual([r.householdId]);
    });

    it('finds by the full ID number but not by its last 4, and never returns an ID', async () => {
      const r = await seedHousehold({ nameEn: 'Identified', idNumber: '400123987' });
      const found = await list(worker, '?q=400123987').expect(200);
      expect(ref(found)).toEqual([r.householdId]);
      expect(ref(await list(worker, '?q=٤٠٠١٢٣٩٨٧').expect(200))).toEqual([r.householdId]);
      expect(ref(await list(worker, '?q=3987').expect(200))).toEqual([]);
      // an ID number with a letter: random ids in the answer can hold any four digits, but never a Z
      const z = await seedHousehold({ nameEn: 'Identified Too', idNumber: '40012Z987' });
      const shown = await list(worker, '?q=40012Z987').expect(200);
      expect(ref(shown)).toEqual([z.householdId]);
      const text = JSON.stringify(shown.body);
      expect(text).not.toContain('40012Z987');
      expect(text).not.toContain('idNumber');
      expect(text).not.toContain('id_number');
      expect(text).not.toContain('Z987');
    });

    it('does not throw on an ID-shaped query outside 5 to 32 characters, nor on a blank q', async () => {
      await list(worker, `?q=${'9'.repeat(40)}`).expect(200);
      await list(worker, '?q=12').expect(200);
      await list(worker, '?q=%25').expect(200); // a LIKE wildcard is data, not a pattern
      await list(worker, '?q=').expect(200);
    });

    it('does not match persons of another country', async () => {
      await seedHousehold({ country: eg, nameEn: 'Egyptian Only Zed', ref: 'TP-EG-00077' });
      expect(ref(await list(worker, '?q=Egyptian%20Only%20Zed').expect(200))).toEqual([]);
      expect(ref(await list(worker, '?q=TP-EG-00077').expect(200))).toEqual([]);
    });
  });

  describe('filters and rows', () => {
    it('filters by status and source, and programId matches nothing for a program with no enrollments', async () => {
      const w = await seedHousehold({ nameEn: 'Waiting Imported', status: 'waiting_list', source: 'import', ref: 'TP-GZ-91001' });
      const byStatus = await list(worker, '?status=waiting_list').expect(200);
      expect(ref(byStatus)).toContain(w.householdId);
      expect(byStatus.body.items.every((i: { status: string }) => i.status === 'waiting_list')).toBe(true);
      const bySource = await list(worker, '?source=import').expect(200);
      expect(ref(bySource)).toContain(w.householdId);
      expect(ref(await list(worker, `?programId=${randomUUID()}`).expect(200))).toEqual([]);
      await list(worker, '?status=bogus').expect(422);
    });

    it('returns the documented row shape with programs [] (no enrollments) and zakat null when the head has no determination', async () => {
      const r = await seedHousehold({ nameAr: 'نور الهدى', nameEn: 'Nour', ref: 'TP-GZ-91002' });
      await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'child','Kid','2015-01-01','female'), ($1,$2,'child','Gone','2012-01-01','male')`, [gz, r.householdId]);
      await h.admin(`update persons set deceased = true where household_id = $1 and name_en = 'Gone'`, [r.householdId]);
      const res = await list(worker, '?q=TP-GZ-91002').expect(200);
      expect(res.body.items).toEqual([
        { id: r.householdId, countryId: gz, refCode: 'TP-GZ-91002', head: { nameAr: 'نور الهدى', nameEn: 'Nour' }, familyType: 'two_parents', dependents: 1, programs: [], zakat: null, status: 'active', caseWorker: null, approvedAt: null, approvedOn: null, receivedYtdUsd: '0.00', lastAssistanceOn: null },
      ]);
    });

    it('is country scoped: EG households never show in the GZ list, and a non-member gets 403', async () => {
      const e = await seedHousehold({ country: eg, nameEn: 'Only Egypt', ref: 'TP-EG-00099' });
      expect(ref(await list(worker, '?limit=200').expect(200))).not.toContain(e.householdId);
      await h.get('/api/households', worker).set('x-country-id', eg).expect(403);
    });
  });

  describe('zakat on the list and the record', () => {
    /** Inserts an assessment and a determination for a person straight through the superuser connection. */
    async function seedDetermination(personId: string, o: { status: string; reason?: string | null; validTo?: string | null; validFrom?: string }) {
      const [a] = await h.admin<{ id: string }>(
        `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,$3,'{x}','intake') returning id`,
        [gz, personId, o.status],
      );
      await h.admin(
        `insert into zakat_eligibility_determinations (country_id, person_id, status, reason, valid_from, valid_to, assessment_id)
         values ($1,$2,$3,$4, coalesce($5::timestamptz, now() - interval '10 days'), $6::timestamptz, $7)`,
        [gz, personId, o.status, o.reason ?? null, o.validFrom ?? null, o.validTo ?? null, a!.id],
      );
    }
    const zakatOf = (res: { body: { items: Array<{ id: string; zakat: string | null }> } }, id: string) => res.body.items.find((i) => i.id === id)?.zakat;

    it("fills the list's zakat with the head's current outcome and filters by it", async () => {
      const eligible = await seedHousehold({ nameEn: 'Zakat Eligible Head' });
      await seedDetermination(eligible.personId, { status: 'eligible', reason: 'below_nisab', validTo: new Date(Date.now() + 86400000 * 300).toISOString() });
      const nisab = await seedHousehold({ nameEn: 'Zakat Above Nisab Head' });
      await seedDetermination(nisab.personId, { status: 'not_eligible_nisab', validTo: null });
      const none = await seedHousehold({ nameEn: 'Zakat None Head' });

      const res = await list(worker, '?limit=200').expect(200);
      expect(zakatOf(res, eligible.householdId)).toBe('eligible');
      expect(zakatOf(res, nisab.householdId)).toBe('not_eligible_nisab');
      expect(zakatOf(res, none.householdId)).toBeNull();

      const filtered = await list(worker, '?zakat=eligible&limit=200').expect(200);
      expect(ref(filtered)).toContain(eligible.householdId);
      expect(ref(filtered)).not.toContain(nisab.householdId);
      expect(ref(filtered)).not.toContain(none.householdId);
      expect(filtered.body.items.every((i: { zakat: string }) => i.zakat === 'eligible')).toBe(true);
      expect(ref(await list(worker, '?zakat=bogus').expect(200))).toEqual([]);
    });

    it('shows an expired determination as needs_review in the list, the filter and the record, and only the newest counts', async () => {
      const hh = await seedHousehold({ nameEn: 'Zakat Expired Head' });
      // an older eligible one superseded by an expired not_eligible_nisab: the newest valid_from decides
      await seedDetermination(hh.personId, { status: 'eligible', reason: 'below_nisab', validFrom: new Date(Date.now() - 86400000 * 30).toISOString(), validTo: new Date(Date.now() - 86400000 * 20).toISOString() });
      await seedDetermination(hh.personId, { status: 'not_eligible_nisab', reason: 'above_nisab', validFrom: new Date(Date.now() - 86400000 * 20).toISOString(), validTo: new Date(Date.now() - 86400000).toISOString() });
      expect(zakatOf(await list(worker, '?limit=200').expect(200), hh.householdId)).toBe('needs_review');
      expect(ref(await list(worker, '?zakat=needs_review&limit=200').expect(200))).toContain(hh.householdId);
      expect(ref(await list(worker, '?zakat=not_eligible_nisab&limit=200').expect(200))).not.toContain(hh.householdId);
      const rec = await inGz(h.get(`/api/households/${hh.householdId}`, worker)).expect(200);
      expect(rec.body.members[0].determination).toMatchObject({ status: 'needs_review', reason: 'expired', expired: true });
    });

    it("fills each member's determination in the record", async () => {
      const hh = await seedHousehold({ nameEn: 'Zakat Record Head' });
      const kid = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'child','Kid','2015-01-01','female') returning id`, [gz, hh.householdId]))[0]!;
      await seedDetermination(hh.personId, { status: 'eligible', reason: 'below_nisab', validTo: new Date(Date.now() + 86400000 * 100).toISOString() });
      const rec = (await inGz(h.get(`/api/households/${hh.householdId}`, worker)).expect(200)).body;
      const head = rec.members.find((m: { id: string }) => m.id === hh.personId);
      const child = rec.members.find((m: { id: string }) => m.id === kid.id);
      expect(head.determination).toMatchObject({ status: 'eligible', reason: 'below_nisab', expired: false, validTo: expect.any(String) });
      expect(typeof head.determination.validFrom).toBe('string');
      expect(child.determination).toBeNull();
    });
  });

  describe('paging', () => {
    it('sorts by head name (ar collation), puts households without a head last, and pages without gaps or repeats', async () => {
      const tag = 'inactive';
      const names = ['ب', 'أ', 'ت', 'ا', 'ث'];
      const made: string[] = [];
      for (const n of names) made.push((await seedHousehold({ nameAr: `${n}${n}`, status: tag })).householdId);
      const headless = (await seedHousehold({ noHead: true, status: tag })).householdId;
      const all: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const res = await list(worker, `?status=${tag}&limit=2${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
        all.push(...ref(res));
        if (!res.body.nextCursor) break;
        cursor = res.body.nextCursor;
      }
      expect(new Set(all).size).toBe(all.length);
      expect(all).toHaveLength(6);
      expect(all[all.length - 1]).toBe(headless);
      const nameOf = new Map(await h.admin<{ household_id: string; name_ar: string }>(`select household_id, name_ar from persons where household_id = any($1)`, [made]).then((r) => r.map((x) => [x.household_id, x.name_ar] as const)));
      const sorted = (await h.admin<{ n: string }>(`select n from unnest($1::text[]) n order by n collate "ar-x-icu"`, [[...nameOf.values()]])).map((r) => r.n);
      expect(all.slice(0, 5).map((id) => nameOf.get(id))).toEqual(sorted);
      await list(worker, '?cursor=garbage').expect(422);
    });
  });

  describe('household record', () => {
    it('returns members with idLast4 only, relations, links with the other head, notes, and empty determinations and scopes', async () => {
      const main = await seedHousehold({ nameEn: 'Main Head', nameAr: 'رب الأسرة', idNumber: '400555123', ref: 'TP-GZ-92001', phone: '+970599000111' });
      const other = await seedHousehold({ nameEn: 'Linked Head', ref: 'TP-GZ-92002' });
      const [kid] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender, details) values ($1,$2,'child','Kid','2015-01-01','female', '{"schooling":"in_school","consent":{"agreed":true}}') returning id`, [gz, main.householdId]);
      await h.admin(`insert into person_relations (country_id, person_id, related_person_id, relation) values ($1,$2,$3,'father')`, [gz, kid!.id, main.personId]);
      await h.admin(`insert into household_links (country_id, household_id, linked_household_id, reason) values ($1,$2,$3,'married_child')`, [gz, other.householdId, main.householdId]);
      await h.admin(`insert into case_notes (country_id, household_id, body) values ($1,$2,'first note')`, [gz, main.householdId]);

      const res = await inGz(h.get(`/api/households/${main.householdId}`, worker)).expect(200);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain('400555123');
      expect(text).not.toMatch(/id_number|idNumber|idHmac|medical/);
      expect(res.body).toMatchObject({ id: main.householdId, refCode: 'TP-GZ-92001', status: 'active' });
      expect(res.body.members[0]).toMatchObject({ id: main.personId, roleInHousehold: 'head', idLast4: '5123', phones: ['+970599000111'], determination: null, wakalahScopes: [] });
      expect(res.body.members[1]).toMatchObject({ id: kid!.id, schooling: 'in_school', idLast4: null });
      expect(res.body.relations).toEqual([expect.objectContaining({ personId: kid!.id, relatedPersonId: main.personId, relation: 'father' })]);
      expect(res.body.notes).toEqual([expect.objectContaining({ body: 'first note' })]);
      expect(res.body.links).toEqual([expect.objectContaining({ householdId: other.householdId, refCode: 'TP-GZ-92002', direction: 'linked_from', reason: 'married_child', head: { nameAr: null, nameEn: 'Linked Head' } })]);
      const back = await inGz(h.get(`/api/households/${other.householdId}`, worker)).expect(200);
      expect(back.body.links[0]).toMatchObject({ householdId: main.householdId, direction: 'linked_to' });
    });

    it('fills each member\'s wakalahScopes with the union of the active scopes today', async () => {
      const hh = await seedHousehold({ nameEn: 'Wakalah Head' });
      const ins = (scopes: string, extra = '') =>
        h.admin(`insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, other_project, wording_version, consent_method, staff_user_id ${extra ? ', ' + extra.split('|')[0] : ''})
          values ($1,$2,$2,${scopes}, 'Tank', 'v1','signature', gen_random_uuid() ${extra ? ', ' + extra.split('|')[1] : ''})`, [gz, hh.personId]);
      await ins(`array['school','orphan']`);
      await ins(`array['other']`);
      await ins(`array['rent']`, 'valid_from, valid_until|current_date - 10, current_date - 1'); // ended yesterday
      await ins(`array['rent']`, 'valid_from|current_date + 1'); // starts tomorrow
      await h.admin(`update wakalah_authorizations set revoked_at = now(), revoked_by = gen_random_uuid(), revoke_reason = 'x' where person_id = $1 and scopes = array['other']`, [hh.personId]);
      const res = await inGz(h.get(`/api/households/${hh.householdId}`, worker)).expect(200);
      expect(res.body.members[0].wakalahScopes).toEqual(['orphan', 'school']);
    });

    it('answers 404 for a household of another country and 400-class for a bad id', async () => {
      const e = await seedHousehold({ country: eg, nameEn: 'Egypt Rec' });
      await inGz(h.get(`/api/households/${e.householdId}`, worker)).expect(404);
      await inGz(h.get(`/api/households/${randomUUID()}`, worker)).expect(404);
      await inGz(h.get('/api/households/not-a-uuid', worker)).expect(422);
    });
  });

  describe('person edits', () => {
    it('View Only is read-only: it reads the record but gets 403 on every edit', async () => {
      const p = await seedHousehold({ nameEn: 'View Target', idNumber: '400222111' });
      await inGz(h.get(`/api/households/${p.householdId}`, viewer)).expect(200);
      await inGz(h.patch(`/api/persons/${p.personId}`, viewer, { nameEn: 'X' })).expect(403);
      await inGz(h.post(`/api/households/${p.householdId}/members`, viewer, { nameEn: 'N', dob: '2000-01-01', gender: 'male', roleInHousehold: 'sibling' })).expect(403);
      await inGz(h.post(`/api/households/${p.householdId}/head`, viewer, { personId: p.personId, reason: 'x' })).expect(403);
      await inGz(h.post(`/api/households/${p.householdId}/notes`, viewer, { body: 'x' })).expect(403);
      await inGz(h.post(`/api/persons/${p.personId}/id-number`, viewer)).expect(201); // decrypt stays on records (audited)
    });

    it('refuses a user without records or records_edit (Intake Only) with 403', async () => {
      const p = await seedHousehold({ nameEn: 'Edit Target' });
      await inGz(h.patch(`/api/persons/${p.personId}`, intakeOnly, { nameEn: 'X' })).expect(403);
      await inGz(h.post(`/api/households/${p.householdId}/notes`, intakeOnly, { body: 'x' })).expect(403);
      await inGz(h.post(`/api/persons/${p.personId}/id-number`, intakeOnly)).expect(403);
    });

    it('patches name, dob, phone and ID number; the ID is sealed and clears with an empty value', async () => {
      const p = await seedHousehold({ nameEn: 'Before Name' });
      await inGz(h.patch(`/api/persons/${p.personId}`, worker, { nameEn: 'After Name', nameAr: 'بعد', dob: '1975-05-05', phone: '0599 222 333', idNumber: '400777001' })).expect(200);
      const [row] = await h.admin<{ name_en: string; name_ar: string; dob: string; id_last4: string; enc: string; ph: string }>(
        `select p.name_en, p.name_ar, p.dob::text, p.id_last4, encode(p.id_number_enc, 'escape') as enc, n.e164 as ph
         from persons p left join person_contacts c on c.person_id = p.id left join phone_numbers n on n.id = c.phone_number_id where p.id = $1`, [p.personId]);
      expect(row).toMatchObject({ name_en: 'After Name', name_ar: 'بعد', dob: '1975-05-05', id_last4: '7001', ph: '+970599222333' });
      expect(row!.enc).not.toContain('400777001');
      await inGz(h.patch(`/api/persons/${p.personId}`, worker, { phone: '' , idNumber: '' })).expect(200);
      const [cleared] = await h.admin<{ id_last4: string | null; id_hmac: Buffer | null; phone_number_id: string | null }>(
        `select p.id_last4, p.id_hmac, c.phone_number_id from persons p join person_contacts c on c.person_id = p.id where p.id = $1`, [p.personId]);
      expect(cleared).toEqual({ id_last4: null, id_hmac: null, phone_number_id: null });
    });

    it('answers 422 for a bad ID, an empty patch and removing the only name, and 404 for another country', async () => {
      const p = await seedHousehold({ nameEn: 'Only Name' });
      const bad = await inGz(h.patch(`/api/persons/${p.personId}`, worker, { idNumber: '12' })).expect(422);
      expect(bad.body.error).toBe('invalid_id_number');
      await inGz(h.patch(`/api/persons/${p.personId}`, worker, {})).expect(422);
      const noName = await inGz(h.patch(`/api/persons/${p.personId}`, worker, { nameEn: null })).expect(422);
      expect(noName.body.error).toBe('name_required');
      const e = await seedHousehold({ country: eg, nameEn: 'Egypt Person' });
      await inGz(h.patch(`/api/persons/${e.personId}`, worker, { nameEn: 'Hacked' })).expect(404);
    });

    it('flags a duplicate national ID with 409 possible_duplicate and saves it with confirmDuplicates', async () => {
      const first = await seedHousehold({ nameEn: 'Original Holder', idNumber: '400888222', ref: 'TP-GZ-93001' });
      const second = await seedHousehold({ nameEn: 'Second Holder' });
      const warn = await inGz(h.patch(`/api/persons/${second.personId}`, worker, { idNumber: '400888222' })).expect(409);
      expect(warn.body.error).toBe('possible_duplicate');
      expect(warn.body.matches).toEqual([{ personId: first.personId, householdId: first.householdId, refCode: 'TP-GZ-93001', personName: 'Original Holder', countryId: gz }]);
      expect(JSON.stringify(warn.body)).not.toContain('400888222');
      await inGz(h.patch(`/api/persons/${second.personId}`, worker, { idNumber: '400888222', confirmDuplicates: true })).expect(200);
      // re-saving the person's own ID is not a duplicate of itself
      const solo = await seedHousehold({ nameEn: 'Solo', idNumber: '400999333' });
      await inGz(h.patch(`/api/persons/${solo.personId}`, worker, { idNumber: '400999333' })).expect(200);
    });

    it('adds a member, with phone and sealed ID, and refuses the head role', async () => {
      const hh = await seedHousehold({ nameEn: 'Family Head' });
      const res = await inGz(h.post(`/api/households/${hh.householdId}/members`, worker, { nameEn: 'New Child', dob: '2018-01-01', gender: 'female', roleInHousehold: 'child', relationToHead: 'daughter', schooling: 'in_school', phone: '0599 444 555', idNumber: '400111222' })).expect(201);
      const [row] = await h.admin<{ role_in_household: string; id_last4: string; details: { relationToHead: string; schooling: string } }>(`select role_in_household, id_last4, details from persons where id = $1`, [res.body.id]);
      expect(row).toMatchObject({ role_in_household: 'child', id_last4: '1222', details: { relationToHead: 'daughter', schooling: 'in_school' } });
      await inGz(h.post(`/api/households/${hh.householdId}/members`, worker, { nameEn: 'Usurper', dob: '2000-01-01', gender: 'male', roleInHousehold: 'head' })).expect(422);
      const dup = await inGz(h.post(`/api/households/${hh.householdId}/members`, worker, { nameEn: 'Same Id', dob: '2000-01-01', gender: 'male', roleInHousehold: 'sibling', idNumber: '400111222' })).expect(409);
      expect(dup.body.error).toBe('possible_duplicate');
      const e = await seedHousehold({ country: eg, nameEn: 'Egypt Head' });
      await inGz(h.post(`/api/households/${e.householdId}/members`, worker, { nameEn: 'X', dob: '2000-01-01', gender: 'male', roleInHousehold: 'sibling' })).expect(404);
    });

    it('refuses a child who is not younger than the parents, on adding and on changing a date, and leaves an older mistake editable', async () => {
      const hh = await seedHousehold({ nameEn: 'Age Head' }); // born 1980-01-01
      const add = (o: object) => inGz(h.post(`/api/households/${hh.householdId}/members`, worker, { nameEn: 'Kid', gender: 'male', roleInHousehold: 'child', ...o }));
      expect((await add({ dob: '1975-01-01' }).expect(422)).body).toMatchObject({ error: 'child_not_younger' });
      expect(await h.admin(`select 1 from persons where household_id = $1 and role_in_household = 'child'`, [hh.householdId])).toHaveLength(0);
      await add({ dob: '1975-01-01', roleInHousehold: 'other_child' }).expect(201);
      const kid = (await add({ dob: '2010-01-01' }).expect(201)).body.id as string;
      const patch = (id: string, dob: string) => inGz(h.patch(`/api/persons/${id}`, worker, { dob }));
      expect((await patch(kid, '1979-01-01').expect(422)).body.error).toBe('child_not_younger');
      expect((await patch(hh.personId, '2012-01-01').expect(422)).body.error).toBe('child_not_younger');
      await h.admin(`update persons set dob = '1970-01-01' where id = $1`, [kid]);
      await patch(hh.personId, '1981-01-01').expect(200);
      await patch(kid, '2011-01-01').expect(200);
    });

    it('changes the head: roles swap, a reason is audited, a deceased or foreign person is refused', async () => {
      const hh = await seedHousehold({ nameEn: 'Old Head' });
      const [wife] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'spouse','Wife','1984-01-01','female') returning id`, [gz, hh.householdId]);
      const [dead] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender, deceased) values ($1,$2,'sibling','Dead','1984-01-01','male', true) returning id`, [gz, hh.householdId]);
      await inGz(h.post(`/api/households/${hh.householdId}/head`, worker, { personId: wife!.id })).expect(422);
      await inGz(h.post(`/api/households/${hh.householdId}/head`, worker, { personId: dead!.id, reason: 'x' })).expect(422);
      await inGz(h.post(`/api/households/${hh.householdId}/head`, worker, { personId: randomUUID(), reason: 'x' })).expect(404);
      await inGz(h.post(`/api/households/${hh.householdId}/head`, worker, { personId: wife!.id, reason: 'Husband travelled' })).expect(201);
      const roles = await h.admin<{ name_en: string; role_in_household: string }>(`select name_en, role_in_household from persons where household_id = $1 order by name_en`, [hh.householdId]);
      expect(roles).toEqual([{ name_en: 'Dead', role_in_household: 'sibling' }, { name_en: 'Old Head', role_in_household: 'spouse' }, { name_en: 'Wife', role_in_household: 'head' }]);
      const audit = await h.admin<{ reason: string; context: { householdId: string; countryId: string } }>(`select reason, context from audit_log where action = 'head_change' and context->>'householdId' = $1`, [hh.householdId]);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ reason: null, context: { countryId: gz } });
      // the reason lives in a case note of the family, and nowhere in the audit log
      const notes = await h.admin<{ body: string }>(`select body from case_notes where household_id = $1`, [hh.householdId]);
      expect(notes).toEqual([{ body: 'تغيير رب الأسرة / Head of family changed: Husband travelled' }]);
      expect(await h.admin(`select 1 from audit_log where audit_log::text like '%Husband travelled%'`)).toEqual([]);
    });

    it('adds a case note and shows it on the record', async () => {
      const hh = await seedHousehold({ nameEn: 'Noted' });
      await inGz(h.post(`/api/households/${hh.householdId}/notes`, worker, { body: '' })).expect(422);
      const n = await inGz(h.post(`/api/households/${hh.householdId}/notes`, worker, { body: 'Called, will visit Tuesday.', personId: hh.personId })).expect(201);
      const rec = await inGz(h.get(`/api/households/${hh.householdId}`, worker)).expect(200);
      expect(rec.body.notes).toEqual([expect.objectContaining({ id: n.body.id, body: 'Called, will visit Tuesday.', personId: hh.personId, createdBy: workerUser.id })]);
      const e = await seedHousehold({ country: eg, nameEn: 'Egypt Noted' });
      await inGz(h.post(`/api/households/${e.householdId}/notes`, worker, { body: 'x' })).expect(404);
    });
  });

  describe('ID number decrypt', () => {
    it('returns the plain number and writes one id_decrypt audit row per call, without the number; idempotency_keys never holds it', async () => {
      const p = await seedHousehold({ nameEn: 'Decrypt Me', idNumber: '400246810' });
      const count = async () => Number((await h.admin<{ n: string }>(`select count(*)::text as n from audit_log where action = 'id_decrypt' and context->>'personId' = $1`, [p.personId]))[0]!.n);
      const res = await inGz(h.post(`/api/persons/${p.personId}/id-number`, worker)).expect(201);
      expect(res.body).toEqual({ idNumber: '400246810' });
      const rows = await h.admin<{ user_id: string; kind: string; reason: string | null; context: object; text: string }>(
        `select user_id, kind, reason, context, audit_log::text as text from audit_log where action = 'id_decrypt' and context->>'personId' = $1`, [p.personId]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ user_id: workerUser.id, kind: 'business', reason: null, context: { personId: p.personId, countryId: gz } });
      expect(rows[0]!.text).not.toContain('400246810');
      // an Idempotency-Key header changes nothing: the route is not idempotent, so each call is audited
      await inGz(h.post(`/api/persons/${p.personId}/id-number`, worker)).set('Idempotency-Key', randomUUID()).expect(201);
      expect(await count()).toBe(2);
      const stored = await h.admin(`select 1 from idempotency_keys where response::text like '%400246810%'`);
      expect(stored).toHaveLength(0);
    });

    it('answers 404 without an ID or for another country, and audits nothing then', async () => {
      const none = await seedHousehold({ nameEn: 'No Id' });
      const eg1 = await seedHousehold({ country: eg, nameEn: 'Egypt Id', idNumber: '400135791' });
      await inGz(h.post(`/api/persons/${none.personId}/id-number`, worker)).expect(404);
      await inGz(h.post(`/api/persons/${eg1.personId}/id-number`, worker)).expect(404);
      const rows = await h.admin(`select 1 from audit_log where action = 'id_decrypt' and context->>'personId' = any($1)`, [[none.personId, eg1.personId]]);
      expect(rows).toHaveLength(0);
    });

    it('does not decrypt for a user whose role lacks records', async () => {
      const p = await seedHousehold({ nameEn: 'Guarded', idNumber: '400864209' });
      await inGz(h.post(`/api/persons/${p.personId}/id-number`, intakeOnly)).expect(403);
    });
  });

  describe('list performance', () => {
    type Reads = { householdsSeq: number; householdsIdx: number; personsSeq: number; personsIdx: number; nameSearchScans: number };
    /**
     * Rows read by one run of the query, from this backend's not-yet-flushed statistics. Those can still hold earlier
     * transactions' counts (PG 15+ flushes at most once a second), so the reads are the difference around the query.
     */
    async function readsOf(db: ReturnType<H['db']['asRole']>, query: ReturnType<typeof buildListQuery>): Promise<Reads & { rows: number }> {
      const counts = (trx: Parameters<typeof query.execute>[0]) => sql<Reads>`
        select coalesce(sum(seq_tup_read) filter (where relname = 'households'), 0)::int as "householdsSeq",
               coalesce(sum(idx_tup_fetch) filter (where relname = 'households'), 0)::int as "householdsIdx",
               coalesce(sum(seq_tup_read) filter (where relname = 'persons'), 0)::int as "personsSeq",
               coalesce(sum(idx_tup_fetch) filter (where relname = 'persons'), 0)::int as "personsIdx",
               pg_stat_get_xact_numscans('persons_name_search'::regclass)::int as "nameSearchScans"
        from pg_stat_xact_user_tables where relname in ('households', 'persons')`.execute(trx).then((r) => r.rows[0]!);
      return db.transaction().execute(async (trx) => {
        const before = await counts(trx);
        const rows = (await query.execute(trx)).rows.length;
        const after = await counts(trx);
        const d = (k: keyof Reads) => after[k] - before[k];
        return { rows, householdsSeq: d('householdsSeq'), householdsIdx: d('householdsIdx'), personsSeq: d('personsSeq'), personsIdx: d('personsIdx'), nameSearchScans: d('nameSearchScans') };
      });
    }

    it('pages by index: a page (the first, page 20, a status filter) reads about one page of households and their people, not the whole country', async () => {
      await h.admin(`
        with hs as (
          insert into households (country_id, status, family_type, intake_source, preferred_language)
          select $1, case when g % 4 = 0 then 'waiting_list' else 'active' end, 'two_parents', 'staff', 'ar' from generate_series(1, 1200) g returning id)
        insert into persons (country_id, household_id, role_in_household, name_ar, name_en, dob, gender)
        select $1, hs.id, case when k = 1 then 'head' else 'child' end, 'اسم ' || md5(hs.id::text || k), 'Name ' || k, '2010-01-01', 'male'
        from hs, generate_series(1, 4) k`, [gz]);
      await h.admin('analyze households');
      await h.admin('analyze persons');
      const db = h.db.asRole('app_api', [gz], workerUser.id);
      type After = { values: (string | null)[]; id: string } | null;
      const args = (filter: Record<string, string>, after: After) => ({ countryIds: [gz], filter, phones: [], idHmac: null, after, limit: 50 });
      let page20: After = null;
      for (let i = 0; i < 19; i++) {
        const rows = (await buildListQuery(args({}, page20)).execute(db)).rows as Array<{ id: string; sort_name: string | null }>;
        page20 = { values: [rows[49]!.sort_name], id: rows[49]!.id };
      }
      for (const [filter, after] of [[{}, null], [{}, page20], [{ status: 'waiting_list' }, null]] as const) {
        const r = await readsOf(db, buildListQuery(args(filter, after)));
        const at = JSON.stringify({ filter, page20: after !== null });
        expect(r.rows, at).toBe(51);
        expect(r.householdsSeq, `${at}: households read in full`).toBe(0);
        expect(r.householdsIdx, `${at}: households fetched`).toBeLessThan(200);
        expect(r.personsSeq, `${at}: persons read in full`).toBe(0);
        expect(r.personsIdx, `${at}: persons fetched`).toBeLessThan(600);
      }
      const plan = await sql<{ 'QUERY PLAN': string }>`explain ${buildListQuery(args({}, page20))}`.execute(db);
      expect(plan.rows.map((x) => x['QUERY PLAN']).join('\n')).toMatch(/Index Scan using households_list on households/);
      await db.destroy();
    });

    it('on 5,000 persons the name search uses persons_name_search under RLS, the trigram match as its index condition, and runs well under 500 ms', async () => {
      await h.admin(`
        with hs as (
          insert into households (country_id, status, family_type, intake_source, preferred_language)
          select $1, 'active', 'two_parents', 'staff', 'ar' from generate_series(1, 5000) returning id)
        insert into persons (country_id, household_id, role_in_household, name_en, name_ar, dob, gender)
        select $1, id, 'head', 'Perf ' || md5(id::text), 'اسم ' || md5(id::text), '1980-01-01', 'male' from hs`, [gz]);
      // The other countries' persons: the search must stay inside one country (household_ids_by_name filters the trigram
      // matches by country; the households query checks h.country_id again).
      await h.admin(`
        with hs as (
          insert into households (country_id, status, family_type, intake_source, preferred_language)
          select c, 'active', 'two_parents', 'staff', 'ar' from unnest($1::uuid[]) c, generate_series(1, 5000) returning id, country_id)
        insert into persons (country_id, household_id, role_in_household, name_en, dob, gender)
        select country_id, id, 'head', 'Other ' || md5(id::text), '1980-01-01', 'male' from hs`, [[eg, h.country('WB')]]);
      await h.admin('analyze persons');
      await h.admin('analyze households');
      const [target] = await h.admin<{ name_en: string }>(`select name_en from persons where name_en like 'Perf %' limit 1`);
      const db = h.db.asRole('app_api', [gz], workerUser.id);
      const query = buildListQuery({ countryIds: [gz], filter: { q: target!.name_en }, phones: [], idHmac: null, after: null, limit: 50 });

      // 1. The plan the planner picks on its own, as the API role (RLS applies): it must run far under 500 ms.
      const natural = await sql<{ 'QUERY PLAN': Array<{ 'Execution Time': number }> }>`explain (analyze, format json) ${query}`.execute(db);
      expect(natural.rows[0]!['QUERY PLAN'][0]!['Execution Time']).toBeLessThan(500);

      // 2. As the API role (RLS applies) the trigram index serves the name match and persons is never read in full. pg_trgm
      //    operators are not leakproof, so under RLS they only reach the index inside app.household_ids_by_name (0026).
      const stats = await readsOf(db, query);
      expect(stats.nameSearchScans, 'persons_name_search is used').toBeGreaterThan(0);
      expect(stats.personsSeq, 'no sequential read of persons').toBe(0);
      // and the function's own plan, as it really runs: app.household_ids_by_name called as app_api, its inner statement
      // captured by auto_explain (log_nested_statements, sent to this client as LOG notices; LOAD needs the superuser this
      // connection starts as). The trigram match is the index condition, and persons is read through nothing else.
      const c = new pg.Client({ connectionString: h.db.url });
      const logged: string[] = [];
      c.on('notice', (m: { message?: string }) => logged.push(m.message ?? ''));
      await c.connect();
      try {
        await c.query(`load 'auto_explain'`);
        for (const s of ['auto_explain.log_min_duration = 0', 'auto_explain.log_nested_statements = on', 'auto_explain.log_format = json', 'client_min_messages = log']) {
          await c.query(`set ${s}`);
        }
        await c.query('begin');
        await c.query('set local role app_api');
        await c.query(`select set_config('app.country_ids', $1, true)`, [gz]);
        const found = await c.query<{ id: string }>('select app.household_ids_by_name($1::uuid, $2) as id', [gz, target!.name_en]);
        expect(found.rows).toHaveLength(1);
        await c.query('rollback');
        type Node = { 'Relation Name'?: string; 'Index Name'?: string; 'Index Cond'?: string; 'Node Type': string; Plans?: Node[] };
        const plans = logged.filter((m) => m.includes('name_search')).map((m) => JSON.parse(m.slice(m.indexOf('{'))) as { 'Query Text': string; Plan: Node });
        const inner = plans.find((p) => p['Query Text'].includes('from public.persons p'));
        expect(inner, `the function's statement was logged: ${logged.length} notices`).toBeDefined();
        const nodes: Node[] = [];
        const walk = (n: Node) => { nodes.push(n); (n.Plans ?? []).forEach(walk); };
        walk(inner!.Plan);
        const trigram = nodes.find((n) => n['Index Name'] === 'persons_name_search');
        expect(trigram, 'the function reads persons through persons_name_search').toBeDefined();
        expect(trigram!['Index Cond']).toMatch(/^\(+name_search OPERATOR\(public\.%>>\)/);
        expect(nodes.filter((n) => n['Index Name'] && n['Index Name'] !== 'persons_name_search')).toEqual([]);
        expect(nodes.some((n) => n['Node Type'] === 'Seq Scan')).toBe(false);
      } finally {
        await c.end();
      }

      // and through HTTP the search finds that household
      const res = await list(worker, `?q=${encodeURIComponent(target!.name_en)}`).expect(200);
      expect(res.body.items).toHaveLength(1);
      await db.destroy();
    });
  });
});
