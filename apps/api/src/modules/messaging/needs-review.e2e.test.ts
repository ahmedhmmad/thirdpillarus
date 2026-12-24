import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;
type Item = { kind: string; key: string; action: string; actionAllowed: boolean; params: Record<string, unknown> };

describe('Needs review items for messaging', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let sysAdmin: Session;
  let manager: Session;
  let egManager: Session;
  let caseWorker: Session;
  let n = 0;
  const monthStart = () => new Date().toISOString().slice(0, 7) + '-01';
  const items = async (s: Session, country = gz): Promise<Item[]> => (await h.get('/api/review/messaging', s).set('x-country-id', country).expect(200)).body.items;
  const of = (list: Item[], kind: string) => list.filter((i) => i.kind === kind);

  async function household(country: string): Promise<{ hh: string; person: string; phone: string }> {
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, ref_code) values ($1,'active','staff','ar',$2) returning id`, [country, `TP-NR-${++n}`]))[0]!.id;
    const person = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Review Head','1985-01-01','female') returning id`, [country, hh]))[0]!.id;
    const phone = (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97059883${String(n).padStart(4, '0')}`]))[0]!.id;
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [country, person, phone]);
    return { hh, person, phone };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    sysAdmin = await h.login(await h.newUser([[gz, 'system_admin']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    egManager = await h.login(await h.newUser([[eg, 'country_manager']]));
    caseWorker = await h.login(await h.newUser([[gz, 'case_worker']]));
  });
  afterAll(() => h?.stop());

  it('the route is guarded and needs the messages permission', async () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
    const r = await h.get('/api/review/messaging', caseWorker).set('x-country-id', gz);
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: 'permission_denied', missingPermission: 'messages' });
    expect(await items(manager)).toEqual([]); // nothing wrong, nothing listed
  });

  it('template_not_approved appears per mapping with its action link, and leaves when the template is approved', async () => {
    await h.admin(`insert into twilio_templates (content_sid, name, language, whatsapp_state) values ('HXrej', 'invite_ar', 'ar', 'rejected')`);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1, 'invitation', 'ar', 'HXrej')`, [gz]);
    const forAdmin = of(await items(sysAdmin), 'template_not_approved');
    expect(forAdmin).toEqual([{ kind: 'template_not_approved', key: 'invitation/ar', action: 'open_messaging_settings', actionAllowed: true, params: { purpose: 'invitation', language: 'ar', state: 'rejected' } }]);
    // a Country Manager sees it but cannot open the settings: the item says so
    expect(of(await items(manager), 'template_not_approved')[0]).toMatchObject({ actionAllowed: false, action: 'open_messaging_settings' });
    // another country's mapping is not listed here
    expect(of(await items(egManager, eg), 'template_not_approved')).toEqual([]);
    await h.admin(`update twilio_templates set whatsapp_state = 'approved' where content_sid = 'HXrej'`);
    expect(of(await items(sysAdmin), 'template_not_approved')).toEqual([]);
  });

  it('sender_missing: a sender that is not available, or a country switched on with no sender at all', async () => {
    await h.admin(`insert into twilio_senders (sid, kind, address, state) values ('XEgone', 'whatsapp', 'whatsapp:+970590000001', 'removed')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid) values ($1, 'XEgone') on conflict (country_id) do update set whatsapp_sender_sid = 'XEgone'`, [gz]);
    expect(of(await items(sysAdmin), 'sender_missing')).toEqual([{ kind: 'sender_missing', key: 'whatsapp', action: 'open_messaging_settings', actionAllowed: true, params: { channel: 'whatsapp', sender: 'XEgone', state: 'removed' } }]);
    await h.admin(`update messaging_country_senders set whatsapp_sender_sid = null where country_id = $1`, [gz]);
    expect(of(await items(sysAdmin), 'sender_missing')).toEqual([]); // the global switch is paused (the default): no sender is expected yet
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
    expect(of(await items(sysAdmin), 'sender_missing')).toMatchObject([{ key: 'none', params: { channel: 'none', state: 'not_set' } }]);
    await h.admin(`update countries set settings = settings || '{"messagingPaused": true}'::jsonb where id = $1`, [gz]);
    expect(of(await items(sysAdmin), 'sender_missing')).toEqual([]); // a paused country expects no sender either
    await h.admin(`update countries set settings = settings - 'messagingPaused', locked_at = now() where id = $1`, [gz]);
    expect(of(await items(sysAdmin), 'sender_missing')).toEqual([]); // nor does a locked one
    await h.admin(`update messaging_config set global_paused = true where id = 1`);
    await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
  });

  it('awaiting_investigation lists household and invitation messages with a link to Messages', async () => {
    const f = await household(gz);
    await h.admin(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, last_error)
       values ($1,'whatsapp','household','application_received','{}'::jsonb,'awaiting_investigation','application_received',$2,'ar','phone',$3,$4,$5,'unknown_outcome')`,
      [`nr:${randomUUID()}`, gz, f.phone, f.hh, f.person]);
    const inv = (await h.admin<{ id: string }>(
      `insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at) values ($1,'Guest',$2,'ar', sha256(gen_random_uuid()::text::bytea), now() + interval '7 days') returning id`, [gz, f.phone]))[0]!.id;
    await h.admin(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, invitation_id, last_error)
       values ($1,'sms','household','invitation','{}'::jsonb,'awaiting_investigation','invitation',$2,'ar','phone',$3,$4,'ambiguous_candidates')`,
      [`nr:${randomUUID()}`, gz, f.phone, inv]);
    const list = of(await items(manager), 'awaiting_investigation');
    expect(list.map((i) => i.params.recipient).sort()).toEqual(['household', 'invitation']);
    expect(list.every((i) => i.action === 'open_messages' && i.actionAllowed)).toBe(true);
    expect(list.find((i) => i.params.recipient === 'invitation')!.params).toMatchObject({ channel: 'sms', purpose: 'invitation', reason: 'ambiguous_candidates' });
    // no number, name or email is in the item
    expect(JSON.stringify(list)).not.toMatch(/\+970|Guest|Review Head/);
    expect(of(await items(egManager, eg), 'awaiting_investigation')).toEqual([]);
    await h.admin(`update outbox_messages set status = 'failed' where status = 'awaiting_investigation'`);
    expect(of(await items(manager), 'awaiting_investigation')).toEqual([]);
  });

  it('consent_exception groups the open follow-up items by kind and links to the consent follow-up page', async () => {
    const f = await household(gz);
    for (const kind of ['shared_across_households', 'shared_across_households', 'relative_number']) {
      await h.admin(`insert into consent_exceptions (country_id, kind, phone_number_id, household_ids) values ($1,$2,$3,$4)`, [gz, kind, f.phone, [f.hh]]);
    }
    const list = of(await items(manager), 'consent_exception');
    expect(list).toEqual([
      { kind: 'consent_exception', key: 'relative_number', action: 'open_consent_followup', actionAllowed: true, params: { exceptionKind: 'relative_number', count: 1 } },
      { kind: 'consent_exception', key: 'shared_across_households', action: 'open_consent_followup', actionAllowed: true, params: { exceptionKind: 'shared_across_households', count: 2 } },
    ]);
    await h.admin(`update consent_exceptions set status = 'resolved', resolution = '{}'::jsonb, resolved_at = now() where country_id = $1`, [gz]);
    expect(of(await items(manager), 'consent_exception')).toEqual([]);
  });

  it('budget_warning appears at the warning percent and says when the budget is used up', async () => {
    await h.admin(`delete from messaging_budget_months where country_id = $1`, [gz]);
    await h.admin(`update countries set settings = settings || '{"monthlyBudgetUsd": 10, "warnPercent": 80}'::jsonb where id = $1`, [gz]);
    await h.admin(`insert into messaging_budget_months (country_id, month, spent_micros, reserved_micros) values ($1,$2,7000000,500000)`, [gz, monthStart()]);
    expect(of(await items(sysAdmin), 'budget_warning')).toEqual([]); // 75 %
    await h.admin(`update messaging_budget_months set reserved_micros = 1500000 where country_id = $1`, [gz]);
    const warn = of(await items(sysAdmin), 'budget_warning');
    expect(warn).toEqual([{ kind: 'budget_warning', key: monthStart().slice(0, 7), action: 'open_country_settings', actionAllowed: true, params: { usedUsd: 8.5, budgetUsd: 10, percent: 85, exhausted: false } }]);
    expect(of(await items(manager), 'budget_warning')[0]).toMatchObject({ actionAllowed: false });
    await h.admin(`update messaging_budget_months set spent_micros = 10000000 where country_id = $1`, [gz]);
    expect(of(await items(sysAdmin), 'budget_warning')[0]!.params).toMatchObject({ exhausted: true });
    await h.admin(`update countries set settings = settings - 'monthlyBudgetUsd' where id = $1`, [gz]);
    expect(of(await items(sysAdmin), 'budget_warning')).toEqual([]);
  });

  it('message_problem is a household kind of the main queue, and can be marked handled once', async () => {
    const f = await household(gz);
    const item = (await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id, person_id) values ($1,'message_problem',$2,$3) returning id`, [gz, f.hh, f.person]))[0]!.id;
    const list = await h.get('/api/review?kind=message_problem', manager).set('x-country-id', gz).expect(200);
    expect(list.body.items.map((i: { id: string; kind: string }) => [i.id, i.kind])).toEqual([[item, 'message_problem']]);
    const post = (s: Session) => h.post(`/api/review/${item}/message-problem/handled`, s, { note: 'Called the family' }).set('x-country-id', gz).set('Idempotency-Key', randomUUID());
    expect((await post(caseWorker)).status).toBe(403); // the fix is made on the Messages page: it needs `messages`
    expect((await post(manager).expect(201)).body).toMatchObject({ id: item, status: 'done' });
    const again = await post(manager).expect(409);
    expect(again.body).toMatchObject({ error: 'message_problem_not_open' });
    expect(again.body.message).toMatch(/Reload/);
    const done = await h.get('/api/review?kind=message_problem&view=done', manager).set('x-country-id', gz).expect(200);
    expect(done.body.items[0]).toMatchObject({ id: item, status: 'done', decision: { handled: true, note: 'Called the family' } });
    // another kind's item cannot be closed through this route
    const [other] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'missing_documents',$2) returning id`, [gz, f.hh]);
    const wrong = await h.post(`/api/review/${other!.id}/message-problem/handled`, manager, {}).set('x-country-id', gz).set('Idempotency-Key', randomUUID());
    expect(wrong.status).toBe(422);
  });
});
