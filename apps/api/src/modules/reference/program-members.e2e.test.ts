import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const BOM = '\uFEFF';

describe('program members and csv', () => {
  let h: H;
  let gz: string, eg: string;
  let cm: Session, cw: Session, viewer: Session;
  let cwId: string;
  let program: string;
  const inCountry = <T extends { set(k: string, v: string): T }>(r: T, c = gz) => r.set('x-country-id', c);
  const list = (s: Session, qs = '', id = program) => inCountry(h.get(`/api/programs/${id}/members${qs}`, s));
  const csv = (s: Session, qs = '', lang?: string) => {
    const r = inCountry(h.get(`/api/programs/${program}/members.csv${qs}`, s));
    if (lang) r.set('Accept-Language', lang);
    return r.buffer(true).parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => cb(null, Buffer.concat(parts)));
    });
  };
  const textOf = (res: { body: unknown }) => (res.body as Buffer).toString('utf8');

  const asUser = async (user: string, text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query(`select set_config('app.user_id', $1, false)`, [user]);
      return (await c.query(text, params)).rows;
    } finally {
      await c.end();
    }
  };

  async function family(o: { country?: string; nameEn?: string; nameAr?: string | null; status?: string; started?: string; kids?: number; caseWorker?: string | null } = {}) {
    const country = o.country ?? gz;
    const [hh] = await h.admin<{ id: string; ref_code: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, case_worker_id) values ($1,'active','single_mother','staff','ar',$2) returning id, ref_code`,
      [country, o.caseWorker === undefined ? null : o.caseWorker]);
    await h.admin(
      `insert into persons (country_id, household_id, role_in_household, name_ar, name_en, dob, gender, id_last4, details) values ($1,$2,'head',$3,$4,'1985-01-01','female','9876','{}')`,
      [country, hh!.id, o.nameAr === undefined ? 'س' : o.nameAr, o.nameEn ?? 'Head']);
    for (let i = 0; i < (o.kids ?? 0); i++) {
      await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob) values ($1,$2,'child','Kid','2015-01-01')`, [country, hh!.id]);
    }
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status, started_on) values ($1,$2,$3,$4,$5)`,
      [country, hh!.id, program, o.status ?? 'active', o.started ?? '2026-01-05']);
    return hh!;
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    program = (await h.post('/api/programs', a, { code: 'members_prog', nameAr: 'برنامج', nameEn: 'Members program' }).expect(201)).body.id;
    cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    const cwUser = await h.newUser([[gz, 'case_worker']]);
    cw = await h.login(cwUser);
    cwId = cwUser.id;
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
  });
  afterAll(() => h?.stop());

  it('lists active members with last aid', async () => {
    const hh = await family({ nameEn: 'Amal', nameAr: null, kids: 2, caseWorker: cwId, started: '2026-02-01' });
    const [head] = await h.admin<{ id: string }>(`select id from persons where household_id = $1 and role_in_household = 'head'`, [hh.id]);
    for (const d of ['2026-03-10', '2026-04-02']) {
      await asUser(cwId,
        `insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, usd_per_unit, usd_amount_minor)
         values ($1,$2,$3,$3,$4,'food_parcel','cash',1000,'USD','sadaqah','pool',$5,1,1000)`, [gz, hh.id, head!.id, program, d]);
    }
    const res = await list(cw).expect(200);
    expect(res.body.program).toMatchObject({ id: program, nameEn: 'Members program', nameAr: 'برنامج' });
    expect(res.body.program.activeCount).toBeGreaterThanOrEqual(1);
    const row = res.body.rows.find((r: { householdId: string }) => r.householdId === hh.id);
    expect(row).toMatchObject({ familyId: hh.ref_code, name: 'Amal', covers: 3, status: 'active', enrolledOn: '2026-02-01', lastAidOn: '2026-04-02' });
    expect(row.caseWorker).toEqual(expect.any(String));
  });

  it('status filter', async () => {
    const waiting = await family({ nameEn: 'Waiting Fam', status: 'waiting_list' });
    const ended = await family({ nameEn: 'Ended Fam', status: 'ended' });
    const ids = async (qs: string) => (await list(cw, qs).expect(200)).body.rows.map((r: { householdId: string }) => r.householdId);
    expect(await ids('?status=waiting_list')).toEqual([waiting.id]);
    expect(await ids('?status=ended')).toEqual([ended.id]);
    expect(await ids('?status=active')).not.toContain(waiting.id);
    expect(await ids('')).toEqual(expect.arrayContaining([waiting.id, ended.id]));
    await list(cw, '?status=nope').expect(422);
    expect((await list(cw, '', '00000000-0000-4000-8000-000000000000').expect(404)).body.error).toBe('program_not_found');
  });

  it("other country's households not returned", async () => {
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2) on conflict do nothing`, [program, eg]);
    const foreign = await family({ country: eg, nameEn: 'Foreign Fam' });
    const own = await list(cw).expect(200);
    expect(own.body.rows.map((r: { householdId: string }) => r.householdId)).not.toContain(foreign.id);
    // a Gaza-only user naming Egypt in the header is refused outright
    await inCountry(h.get(`/api/programs/${program}/members`, cw), eg).expect(403);
  });

  describe('csv', () => {
    it('csv starts with BOM, CRLF, escapes "a, b" and has no phone column', async () => {
      await family({ nameEn: 'Salma, "Q"', status: 'active', started: '2026-06-01' });
      const res = await csv(cm).expect(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="members-members_prog\.csv"$/);
      const text = textOf(res);
      expect(text.startsWith(BOM)).toBe(true);
      expect(text.endsWith('\r\n')).toBe(true);
      const lines = text.slice(1).trimEnd().split('\r\n');
      expect(lines[0]).toBe('Name,Family ID,Covers,Status,Enrolled,Last aid,Case worker');
      expect(lines[0]!.toLowerCase()).not.toMatch(/phone|id number|national/);
      expect(text).toContain('"Salma, ""Q"""');
      const ar = textOf(await csv(cm, '', 'ar').expect(200));
      expect(ar.slice(1).split('\r\n')[0]).toBe('الاسم,رقم العائلة,عدد الأفراد,الحالة,تاريخ التسجيل,آخر مساعدة,مسؤول الحالة');
      expect(ar).toContain('نشط');
      const pending = textOf(await csv(cm, '?status=waiting_list').expect(200));
      expect(pending).toContain('Pending');
      expect(pending).not.toContain('Salma');
      expect(await h.admin(`select 1 from audit_log where action = 'program_members_exported' and kind = 'business'`)).not.toHaveLength(0);
    });

    it("csv prefixes ' to cells starting with = + - @, tab or CR", async () => {
      const names = ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tTabbed', '\rCarriage', '\uFF1D1+1'];
      for (const n of names) await family({ nameEn: n, nameAr: null, status: 'completed' });
      const text = textOf(await csv(cm, '?status=completed').expect(200));
      expect(text).toContain(`'=1+1,`);
      expect(text).toContain(`'+SUM(A1),`);
      expect(text).toContain(`'-2+3,`);
      expect(text).toContain(`'@cmd,`);
      expect(text).toContain(`'\tTabbed,`);
      expect(text).toContain(`"'\rCarriage"`);
      expect(text).toContain(`'\uFF1D1+1,`);
      for (const line of text.slice(1).split('\r\n').slice(1)) expect(line).not.toMatch(/^[=+\-@]/);
    });

    it('a view_only user (beneficiaries only) lists the programs and opens the members in their own country', async () => {
      await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2) on conflict do nothing`, [program, gz]);
      const res = await h.get('/api/programs', viewer).expect(200);
      expect(res.body.items.map((p: { id: string }) => p.id)).toContain(program);
      await list(viewer).expect(200);
      await inCountry(h.get(`/api/programs/${program}/members`, viewer), eg).expect(403);
    });

    it('csv without export → 403', async () => {
      await csv(cw).expect(403);
      await csv(viewer).expect(403);
    });
  });
});
