import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

/**
 * Roles decision (2026-12-21): System Admin sets up and watches, Case Worker works on the ground. The server refuses
 * every write outside a role, whatever the screens show, and the audit log records the role an action was done under.
 */
describe('the server refuses writes outside the role', () => {
  let h: H;
  let gz: string, eg: string;
  let admin: Session, worker: Session, both: Session;
  let bothId: string;
  let program: string;
  let gzFamily: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const key = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());

  async function family(country: string, name: string) {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [country]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female')`, [country, hh!.id, name]);
    await h.admin(`insert into enrollments (country_id, household_id, program_id, status, started_on) values ($1,$2,$3,'active','2026-01-05')`, [country, hh!.id, program]);
    return hh!.id;
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const u = await h.newUser([[gz, 'system_admin'], [gz, 'case_worker']]);
    bothId = u.id;
    both = await h.login(u);
    program = (await h.post('/api/programs', admin, { code: 'roles_prog', nameAr: 'برنامج', nameEn: 'Roles program' }).expect(201)).body.id;
    await h.post(`/api/programs/${program}/countries`, admin, { countryId: gz }).expect(201);
    await h.post(`/api/programs/${program}/countries`, admin, { countryId: eg }).expect(201);
    gzFamily = await family(gz, 'Gaza family');
    await family(eg, 'Egypt family');
  });
  afterAll(() => h?.stop());

  describe('System Admin does no family or money work', () => {
    const refused = (res: { status: number; body: { error?: string; params?: { needsRole?: string } } }, role: string) => {
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('permission_denied');
      expect(res.body.params?.needsRole).toContain(role); // the refusal says who can do it
    };

    it('new intake: 403', async () => {
      refused(await inGz(h.post('/api/intake/drafts', admin, {})), 'case_worker');
    });
    it('log assistance: 403', async () => {
      refused(await key(inGz(h.post('/api/assistance-events', admin, {}))), 'case_worker');
    });
    it('create a distribution: 403', async () => {
      refused(await inGz(h.post('/api/distributions', admin, {})), 'case_worker');
    });
    it('mark a handover: 403', async () => {
      refused(await inGz(h.post(`/api/distributions/${randomUUID()}/collections`, admin, {})), 'case_worker');
      refused(await inGz(h.post(`/api/distributions/${randomUUID()}/marks`, admin, {})), 'case_worker');
    });
    it('edit a family: 403', async () => {
      refused(await inGz(h.post(`/api/households/${gzFamily}/notes`, admin, { body: 'x' })), 'case_worker');
    });
    it('sees distributions read-only: the list opens, nothing can be written', async () => {
      await inGz(h.get('/api/distributions', admin)).expect(200);
    });
  });

  describe('Case Worker sees programs read-only', () => {
    it('GET the program list and its rules: 200', async () => {
      const list = await h.get('/api/programs', worker).expect(200);
      expect(list.body.items.map((p: { id: string }) => p.id)).toContain(program);
      await h.get(`/api/programs/${program}/rules`, worker).expect(200);
    });
    it('edit a program or its rules: 403', async () => {
      for (const res of [
        await h.patch(`/api/programs/${program}`, worker, { oneOff: true }),
        await h.put(`/api/programs/${program}/rules`, worker, { rules: [] }),
        await h.post('/api/programs', worker, { code: 'nope', nameAr: 'لا', nameEn: 'No' }),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.params?.needsRole).toBe('system_admin');
      }
    });
    it('members of another country: no rows', async () => {
      const res = await inGz(h.get(`/api/programs/${program}/members`, worker)).expect(200);
      const names = res.body.rows.map((r: { name: string }) => r.name);
      expect(names).toContain('Gaza family');
      expect(names).not.toContain('Egypt family');
      await h.get(`/api/programs/${program}/members`, worker).set('x-country-id', eg).expect(403);
    });
  });

  describe('one user, System Admin plus a Gaza Case Worker role', () => {
    it('can do intake in Gaza', async () => {
      await inGz(h.post('/api/intake/drafts', both, {})).expect(201);
    });
    it('the audit row records the role the action was done under', async () => {
      await inGz(h.post(`/api/households/${gzFamily}/notes`, both, { body: 'Visited today' })).expect(201);
      const [note] = await h.admin<{ acting_role: string | null }>(
        `select acting_role from audit_log where table_name = 'case_notes' and user_id = $1 order by id desc limit 1`, [bothId]);
      expect(note?.acting_role).toBe('case_worker');
      await h.patch(`/api/programs/${program}`, both, { oneOff: true }).expect(200); // a real change, so the row trigger writes
      const [prog] = await h.admin<{ acting_role: string | null }>(
        `select acting_role from audit_log where table_name = 'programs' and user_id = $1 order by id desc limit 1`, [bothId]);
      expect(prog?.acting_role).toBe('system_admin');
    });
  });
});
