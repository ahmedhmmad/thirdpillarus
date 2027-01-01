import { sql, type Kysely } from 'kysely';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

/**
 * True only when, for this person, contact point and channel, the newest event of EVERY listed consent purpose is a grant
 * (a message may need two, as an approval with a digital ID does). The same rule as the API's ConsentService.canSend, over the
 * `current_messaging_consent` view; the worker cannot import the API, and checks again right before it sends.
 */
export async function hasConsent(db: AnyDb, t: { personId: string; contactKey: string; channel: string; purposes: readonly string[] }): Promise<boolean> {
  const r = await sql<{ purpose: string; status: string }>`
    select purpose, status from current_messaging_consent
    where person_id = ${t.personId}::uuid and contact_key = ${t.contactKey} and channel = ${t.channel} and purpose = any(${[...t.purposes]}::text[])`.execute(db);
  return t.purposes.every((p) => r.rows.some((x) => x.purpose === p && x.status === 'granted'));
}

/** Whether the person withdrew email on this address. The approval email to an address given on the application needs no consent, only this. */
export async function emailWithdrawn(db: AnyDb, personId: string, email: string): Promise<boolean> {
  const r = await sql`
    select 1 from current_messaging_consent
    where person_id = ${personId}::uuid and channel = 'email' and contact_key = ${`e:${email.trim().toLowerCase()}`} and status = 'withdrawn' limit 1`.execute(db);
  return r.rows.length > 0;
}

/** Whether somebody pressed the unsubscribe link of an email to this address and has not agreed to email since (0127). `personId` null: an invitation. */
export async function emailStopped(db: AnyDb, email: string, personId: string | null): Promise<boolean> {
  const r = await sql<{ stopped: boolean }>`select app.email_stopped(${email}, ${personId}::uuid) as stopped`.execute(db);
  return r.rows[0]!.stopped;
}
