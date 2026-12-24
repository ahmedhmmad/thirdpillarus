import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import type { AlertHook, EmailSender, OutgoingEmail } from '../email-ports';
import { renderStaffEmail } from '../render';
import { previousUtcDay } from '../boss';
import { sendEmail } from './send-email';

class FakeSender implements EmailSender {
  sent: OutgoingEmail[] = [];
  fail: Error | null = null;
  async send(m: OutgoingEmail) {
    if (this.fail) throw this.fail;
    this.sent.push(m);
    return { messageId: `ses-${this.sent.length}` };
  }
}

describe('email.send job', () => {
  let tdb: TestDb;
  const EN = 'dddddddd-0000-0000-0000-000000000001';
  const AR = 'dddddddd-0000-0000-0000-000000000002';
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  let n = 0;
  const row = async (user = EN, status = 'queued', vars = '{"link":"https://app.example.org/r","count":3}', template = 'status_changes') => {
    const id = (
      await admin<{ id: string }>(
        `insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars, status)
         values ($1, 'email', 'staff', $2, $3, $4::jsonb, $5) returning id`,
        [`k${++n}`, user, template, vars, status],
      )
    )[0]!.id;
    return id;
  };
  const state = async (id: string) => (await admin<{ status: string; provider_id: string | null; last_error: string | null }>(`select status, provider_id, last_error from outbox_messages where id = $1`, [id]))[0]!;

  let db: ReturnType<TestDb['asRole']>;
  let sender: FakeSender;
  let alerts: Parameters<AlertHook>[0][];
  const deps = () => ({ db, sender, alert: ((a) => void alerts.push(a)) as AlertHook, log: { error: () => undefined, info: () => undefined } });

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    await admin(`insert into users (id, email, name_en, name_ar, locale) values ($1, 'en@example.org', 'Eve', null, 'en'), ($2, 'ar@example.org', 'Amal', 'أمل', 'ar')`, [EN, AR]);
    db = tdb.asRole('app_worker');
  });
  afterAll(async () => {
    await tdb.stop();
  });

  it('marks sending, sends via SES, stores the MessageId', async () => {
    sender = new FakeSender();
    alerts = [];
    const id = await row();
    expect(await sendEmail(deps(), id)).toBe('sent');
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.to).toBe('en@example.org');
    expect(sender.sent[0]!.html).toContain('Hello Eve');
    expect(await state(id)).toMatchObject({ status: 'sent', provider_id: 'ses-1' });
  });

  it('staff email goes out while every country is locked', async () => {
    sender = new FakeSender();
    alerts = [];
    const id = await row();
    await admin(`update outbox_messages set provider_id = null where provider_id is not null`); // each fake sender numbers its ids from 1
    await admin(`update countries set locked_at = now()`);
    try {
      expect(await sendEmail(deps(), id)).toBe('sent');
    } finally {
      await admin(`update countries set locked_at = null`);
    }
    expect(sender.sent).toHaveLength(1);
  });

  it('delivering the same job twice sends once', async () => {
    sender = new FakeSender();
    alerts = [];
    const id = await row();
    await sendEmail(deps(), id);
    expect(await sendEmail(deps(), id)).toBe('skipped');
    expect(sender.sent).toHaveLength(1);
  });

  it('crash after SES accepted (row left in sending) is not resent, is failed and alerts', async () => {
    sender = new FakeSender();
    alerts = [];
    const id = await row(EN, 'sending'); // what a crash between the SES call and the MessageId write leaves
    expect(await sendEmail(deps(), id)).toBe('failed');
    expect(sender.sent).toHaveLength(0);
    expect((await state(id)).status).toBe('failed');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ alert: 'email_send_failed', outboxId: id });
    expect(await sendEmail(deps(), id)).toBe('skipped'); // and stays quiet afterwards
    expect(sender.sent).toHaveLength(0);
  });

  it('an SES error fails the row and alerts instead of leaving it to be resent', async () => {
    sender = new FakeSender();
    sender.fail = new Error('throttled');
    alerts = [];
    const id = await row();
    expect(await sendEmail(deps(), id)).toBe('failed');
    expect((await state(id)).last_error).toMatch(/throttled/);
    expect(alerts).toHaveLength(1);
  });

  it('uses the recipient locale and the Arabic template', async () => {
    sender = new FakeSender();
    alerts = [];
    const id = await row(AR, 'queued', '{"link":"https://app.example.org/r","count":2}', 'rate_stale');
    await sendEmail(deps(), id);
    expect(sender.sent[0]!.html).toContain('dir="rtl"');
    expect(sender.sent[0]!.html).toContain('أمل');
  });

  // Since Phase 4b (0052) the worker may insert fallback rows, so an insert is no longer refused by privilege: the table checks still bind it.
  it('app_worker cannot delete outbox rows, and an insert it makes must still fit the row shape', async () => {
    await expect(sql`delete from outbox_messages`.execute(db)).rejects.toThrow(/permission denied/i);
    await expect(sql`insert into outbox_messages (idempotency_key, channel, recipient_kind, template) values ('w', 'email', 'household', 'x')`.execute(db)).rejects.toThrow(/household_has_target|check constraint/i);
  });
});

describe('templates', () => {
  it('render in both locales, Arabic is rtl, values are escaped, no beneficiary data placeholders', async () => {
    for (const t of ['invite', 'status_changes', 'rate_stale', 'export_threshold'] as const) {
      const en = await renderStaffEmail(t, 'en', { recipientName: '<b>x</b>', link: 'https://a.example/?a=1&b=2', count: 4 });
      const ar = await renderStaffEmail(t, 'ar', { recipientName: 'س', link: 'https://a.example', count: 4 });
      expect(en.html).toContain('&lt;b&gt;x&lt;/b&gt;');
      expect(en.html).not.toContain('<b>x</b>');
      expect(en.html).not.toMatch(/\{\{/);
      expect(ar.html).toContain('dir="rtl"');
      if (t === 'export_threshold') {
        const named = await renderStaffEmail(t, 'en', { recipientName: 'A', link: 'https://a.example', count: 21, actorName: 'Nour Saleh' });
        expect(named.html).toContain('Nour Saleh');
        expect((await renderStaffEmail(t, 'ar', { recipientName: 'س', link: 'https://a.example', count: 21, actorName: 'نور صالح' })).html).toContain('نور صالح');
      }
      expect(en.html).not.toContain('dir="rtl"');
    }
  });
});

describe('previousUtcDay', () => {
  it('is the prior UTC calendar day', () => {
    expect(previousUtcDay(new Date('2026-03-01T00:15:00Z'))).toBe('2026-02-28');
    expect(previousUtcDay(new Date('2026-01-01T23:59:59Z'))).toBe('2025-12-31');
  });
});
