import { sql, type Kysely } from 'kysely';

export interface MisuseCheckDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  /** Hands a queued outbox row to the email.send queue. */
  enqueueEmail(outboxId: string): Promise<void>;
  log: (line: Record<string, unknown>) => void;
  now: () => Date;
  /** Public URL of the web app, for the link to the alert. */
  baseUrl: string;
}

/**
 * Makes the misuse alerts that are due (app.misuse_check), with a notice and an email for every other active System Admin, and deletes
 * openings older than 90 days. The alerts, the notices and the emails' outbox rows commit together. One log line, counts only.
 */
export async function runMisuseCheck(deps: MisuseCheckDeps): Promise<{ alerts: number; emails: number; purged: number }> {
  const now = deps.now().toISOString();
  const done = await deps.db.transaction().execute(async (tx) => {
    const told = (await sql<{ alert_id: string; recipient: string }>`select alert_id, recipient from app.misuse_check(${now}::timestamptz)`.execute(tx)).rows;
    const emails: string[] = [];
    for (const t of told) {
      const id = (await sql<{ id: string | null }>`
        select app.queue_misuse_email(${t.alert_id}::uuid, ${t.recipient}::uuid, ${`${deps.baseUrl}/audit?tab=alerts&alert=${t.alert_id}`}) as id`.execute(tx)).rows[0]!.id;
      if (id) emails.push(id);
    }
    return { alerts: new Set(told.map((t) => t.alert_id)).size, emails };
  });
  for (const id of done.emails) await deps.enqueueEmail(id);
  const purged = (await sql<{ n: number }>`select app.record_opens_purge(${now}::timestamptz) as n`.execute(deps.db)).rows[0]!.n;
  const out = { alerts: done.alerts, emails: done.emails.length, purged };
  deps.log({ event: 'audit.misuse_check', ...out });
  return out;
}
