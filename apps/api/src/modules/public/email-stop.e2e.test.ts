import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { OutboxService } from '../messaging/outbox.service';
import { newToken, type H } from './public-fixtures';

const ORIGIN = 'http://localhost:5173';
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PURPOSES = ['application_updates', 'assistance_notifications', 'digital_id', 'distribution_reminders', 'invitation'];

describe('the unsubscribe link of a family email', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let staffId: string;
  let n = 0;
  const post = (path: string) => h.withOrigin(h.http().post(`/api/public/apply/email/${path}`)).set('x-bms-client-ip', `198.51.100.${(++n % 250) + 1}`);
  const page = (path: 'open' | 'stop', token: string) => post(path).set('Origin', ORIGIN).send({ token });
  const events = (personId: string) => h.admin<Row>(`select * from messaging_consents where person_id = $1 order by id`, [personId]);
  const person = async (country: string, email: string, how: 'agreed' | 'given') => {
    const [x] = await h.admin<Row>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [country]);
    const [p] = await h.admin<Row>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender, details) values ($1,$2,'head','Mona Test','1990-01-01','female',$3) returning id`, [country, x!.id, how === 'given' ? JSON.stringify({ email: ` ${email.toUpperCase()}` }) : null]);
    if (how === 'agreed') await h.admin(`insert into messaging_consents (country_id, person_id, email, status, purposes, channels, source) values ($1,$2,$3,'granted','{application_updates,digital_id}','{email}','public_form')`, [country, p!.id, email]);
    return { id: p!.id as string, hh: x!.id as string };
  };
  /** An email that went out, with its code. */
  const sent = async (country: string, email: string, to: { person?: { id: string; hh: string }; invitation?: string }) => {
    const token = newToken();
    await h.admin(`insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, email, household_id, person_id, invitation_id, unsubscribe_hash)
      values ($1,'email','household',$2,'{}','sent',$2,$3,'ar','email',$4,$5,$6,$7,decode($8,'hex'))`,
      [`k:${randomUUID()}`, to.invitation ? 'invitation' : 'application_received', country, email, to.person?.hh ?? null, to.person?.id ?? null, to.invitation ?? null, createHash('sha256').update(token).digest('hex')]);
    return token;
  };
  const invitation = async (email: string) => {
    const [i] = await h.admin<Row>(`insert into invitations (country_id, name, email, language, token_hash, expires_at, sent_by) values ($1,'Guest',$2,'ar',decode($3,'hex'),now() + interval '7 days',$4) returning id`, [gz, email, createHash('sha256').update(randomUUID()).digest('hex'), staffId]);
    await h.admin(`insert into invitation_consents (invitation_id, purposes, channels, source, wording_version, recorded_by) values ($1,'{invitation}','{email}','invitation_only','v1',$2)`, [i!.id, staffId]);
    return i!.id as string;
  };
  const queueInvitation = (id: string) => withTx({ userId: staffId, countryIds: [gz], requestId: 'r' }, (tx) => h.app.get(OutboxService, { strict: false }).queueInvitationEmail(tx, { invitationId: id, idempotencyKey: `t:${randomUUID()}` }));

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    staffId = (await h.newUser([[gz, 'case_worker']])).id;
    await h.admin(`update countries set settings = settings || '{"familyEmailAllowed": true, "familyEmailWordingApproved": true}'::jsonb`);
  });
  afterAll(() => h?.stop());

  it('opening stops nothing; a press stops everyone on the address, each in their own country, and a second press adds nothing', async () => {
    const email = `a${randomUUID().slice(0, 8)}@example.org`;
    const a = await person(gz, email, 'agreed');
    const b = await person(eg, email, 'given');
    const other = await person(gz, `x${email}`, 'agreed');
    const token = await sent(gz, email, { person: a });
    expect((await page('open', token).expect(200)).body).toEqual({ language: 'ar', stopped: false });
    expect(await events(a.id)).toHaveLength(1);
    const r = await page('stop', token).expect(200);
    expect(r.body).toEqual({ language: 'ar', stopped: true });
    expect(r.headers['cache-control']).toBe('no-store');
    for (const [p, country] of [[a, gz], [b, eg]] as const) {
      const last = (await events(p.id)).at(-1)!;
      expect(last).toMatchObject({ country_id: country, status: 'withdrawn', source: 'unsubscribe_link', channels: ['email'], recorded_by: null });
      expect([...last.purposes].sort()).toEqual(PURPOSES);
    }
    await page('stop', token).expect(200);
    expect(await events(a.id)).toHaveLength(2);
    expect(await events(b.id)).toHaveLength(1);
    expect(await events(other.id)).toHaveLength(1);
    expect((await page('open', token).expect(200)).body.stopped).toBe(true);
  });

  it('the button of a mail program works without our page; the code of an unknown email does nothing', async () => {
    const email = `b${randomUUID().slice(0, 8)}@example.org`;
    const a = await person(gz, email, 'agreed');
    const token = await sent(gz, email, { person: a });
    await post(`one-click/${token}`).type('form').send('List-Unsubscribe=One-Click').expect(200);
    expect((await events(a.id)).at(-1)).toMatchObject({ source: 'unsubscribe_link' });
    await post(`one-click/${newToken()}`).type('form').send('List-Unsubscribe=One-Click').expect(404);
    expect((await page('stop', newToken()).expect(404)).body.code).toBe('link_not_valid');
  });

  it('an address stopped from an invitation gets no later invitation; somebody on it agreeing again lifts that', async () => {
    const email = `c${randomUUID().slice(0, 8)}@example.org`;
    const first = await invitation(email);
    expect(await queueInvitation(first)).toMatchObject({ status: 'queued' });
    await page('stop', await sent(gz, email, { invitation: first })).expect(200);
    expect(await queueInvitation(await invitation(email))).toMatchObject({ status: 'suppressed', reason: 'no_consent' });
    await person(gz, email, 'agreed');
    expect(await queueInvitation(await invitation(email))).toMatchObject({ status: 'queued' });
  });

  it('our page only, and never with the code in the address of the page\'s own requests; the list of stopped addresses is closed to the app', async () => {
    const token = newToken();
    expect((await post('stop').send({ token }).expect(403)).body.code).toBe('bad_origin');
    expect((await post(`stop?token=${token}`).set('Origin', ORIGIN).send({ token }).expect(400)).body.code).toBe('token_in_url');
    const may = await h.admin<Row>(`select r from unnest(array['app_api','app_worker','app_public']) r where has_table_privilege(r, 'email_stops', 'select, insert, update, delete')`);
    expect(may).toEqual([]);
    const fn = await h.admin<Row>(`select r from unnest(array['app_api','app_worker','app_public']) r where has_function_privilege(r, 'app.public_email_stop(bytea, boolean)', 'execute')`);
    expect(fn).toEqual([{ r: 'app_public' }]);
  });
});
