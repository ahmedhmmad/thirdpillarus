import { sql, type Kysely } from 'kysely';

/**
 * Marks invitations past their expiry date `expired` (one statement; the staff list already reads an overdue invitation as expired, so this only
 * keeps the stored status honest and stops the message engine from sending one). An invitation the family finished or staff closed is left alone.
 * One log line, a count only.
 */
export async function runInvitationExpiry(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
): Promise<{ invitations: number }> {
  const r = await sql`
    update invitations set status = 'expired'
    where expires_at <= now() and status in ('queued', 'sent', 'delivered', 'failed', 'opened', 'started')`.execute(db);
  const n = Number(r.numAffectedRows ?? 0);
  log({ event: 'invitations.expiry', invitations: n });
  return { invitations: n };
}
