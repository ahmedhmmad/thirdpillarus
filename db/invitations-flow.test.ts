import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin(url: string, text: string, params: unknown[] = []): Promise<Row[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** 0064: the outbox points at invitations in the same country; an invitation starts queued and follows its message; the page's three functions. */
describe('invitation flow (0064)', () => {
  let db: TestDb;
  let gz: string, wb: string, phone: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  let n = 0;
  const invite = async (country = gz, status?: string) => {
    const cols = status ? ', status' : '';
    const vals = status ? ', $4' : '';
    return (await a(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at${cols}, cancel_reason) values ($1,'Guest',$2,'ar', sha256(($3)::text::bytea), now() + interval '30 days'${vals}, ${status === 'cancelled' ? "'x'" : 'null'}) returning id`,
      status ? [country, phone, `tok${n++}`, status] : [country, phone, `tok${n++}`]))[0]!.id as string;
  };
  const outbox = (invitation: string, country: string) =>
    a(`insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, invitation_id)
       values ($1,'whatsapp','household','invitation','{}','queued','invitation',$2,'ar','phone',$3,$4) returning id`, [`k${n++}`, country, phone, invitation]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    phone = (await a(`insert into phone_numbers (e164) values ('+970599000004') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('an outbox row cannot name an invitation of another country', async () => {
    const inv = await invite(gz);
    await expect(outbox(inv, wb)).rejects.toMatchObject({ code: '23503' });
    expect(await outbox(inv, gz)).toHaveLength(1);
  });

  it('an invitation starts queued, and queued is a valid status', async () => {
    const inv = await invite(gz);
    expect((await a(`select status from invitations where id = $1`, [inv]))[0]!.status).toBe('queued');
  });

  it('the invitation follows its message forward: sent, delivered; failed never moves an opened invitation back; a harmless skip says nothing', async () => {
    const inv = await invite(gz);
    const [m] = await outbox(inv, gz);
    const st = async () => (await a(`select status from invitations where id = $1`, [inv]))[0]!.status;
    await a(`update outbox_messages set status = 'sent', sent_at = now() where id = $1`, [m!.id]);
    expect(await st()).toBe('sent');
    await a(`update outbox_messages set status = 'delivered' where id = $1`, [m!.id]);
    expect(await st()).toBe('delivered');
    await a(`update invitations set status = 'opened' where id = $1`, [inv]);
    await a(`update outbox_messages set status = 'failed' where id = $1`, [m!.id]);
    expect(await st()).toBe('opened');

    const skipped = await invite(gz);
    const [s] = await outbox(skipped, gz);
    await a(`update outbox_messages set status = 'suppressed', suppress_reason = 'invitation_closed' where id = $1`, [s!.id]);
    expect((await a(`select status from invitations where id = $1`, [skipped]))[0]!.status).toBe('queued');
    await a(`update outbox_messages set suppress_reason = 'no_consent' where id = $1`, [s!.id]);
    await a(`update outbox_messages set status = 'queued' where id = $1`, [s!.id]);
    await a(`update outbox_messages set status = 'suppressed' where id = $1`, [s!.id]);
    expect((await a(`select status from invitations where id = $1`, [skipped]))[0]!.status).toBe('failed');
  });

  it('app_public reaches the page functions and nothing else: no table privilege, execute on exactly the three', async () => {
    const g = await a(`select has_function_privilege('app_public', 'app.public_invitation_open(bytea)', 'execute') as o,
      has_function_privilege('app_public', 'app.public_invitation_attach_draft(bytea, uuid, uuid)', 'execute') as d,
      has_function_privilege('app_public', 'app.public_invitation_progress(uuid, integer)', 'execute') as p,
      has_function_privilege('app_api', 'app.public_invitation_open(bytea)', 'execute') as api_open,
      has_function_privilege('app_public', 'app.invitation_follow_outbox()', 'execute') as trig`);
    expect(g[0]).toEqual({ o: true, d: true, p: true, api_open: false, trig: false });
    await expect(sql.raw('select * from invitations').execute(db.asRole('app_public'))).rejects.toThrow(/permission denied/);
  });

  it('opening a link: unknown, cancelled (no reveal), replaced, expired, submitted and ok; ok reports the link; a visit counts and moves to opened', async () => {
    const open = async (token: string) => {
      const r = await sql<{ r: Row }>`select app.public_invitation_open(sha256(${token}::text::bytea)) as r`.execute(db.asRole('app_public'));
      return r.rows[0]!.r;
    };
    const tok = async (status: string, extra = '') => {
      const t = `open-${n++}`;
      await a(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at, status, cancel_reason ${extra ? ', replaced_by' : ''})
        values ($1,'Mona',$2,'ar', sha256($3::text::bytea), ${status === 'expired' ? "now() - interval '1 minute'" : "now() + interval '1 day'"}, $4, ${status === 'cancelled' ? "'x'" : 'null'} ${extra ? ', $5' : ''})`,
      extra ? [gz, phone, t, status, extra] : [gz, phone, t, status]);
      return t;
    };
    expect(await open('nothing')).toEqual({ state: 'unknown' });
    expect(await open(await tok('cancelled'))).toEqual({ state: 'unknown' });
    expect(await open(await tok('cancelled', await invite(gz)))).toEqual({ state: 'replaced' });
    expect(await open(await tok('expired'))).toEqual({ state: 'expired' });
    expect(await open(await tok('submitted'))).toEqual({ state: 'submitted' });
    const t = await tok('sent');
    expect(await open(t)).toMatchObject({ state: 'ok', countryCode: 'GZ', name: 'Mona', phone: '+970599000004', language: 'ar', draftId: null });
    expect((await a(`select status, opened_count from invitations where token_hash = sha256($1::text::bytea)`, [t]))[0]).toEqual({ status: 'sent', opened_count: 0 }); // looking is not a visit
    for (let i = 0; i < 2; i++) await sql`select app.public_invitation_visit(sha256(${t}::text::bytea))`.execute(db.asRole('app_public'));
    expect((await a(`select status, opened_count from invitations where token_hash = sha256($1::text::bytea)`, [t]))[0]).toEqual({ status: 'opened', opened_count: 2 });
  });
});
