import { sql, type Kysely } from 'kysely';

/**
 * Deletes the public application drafts 7 days past their last save (app.public_draft_expire), submitted or not, and clears the pointer of
 * any invitation to one (the invitation itself stays valid). One log line, a count only: never what a draft held.
 */
export async function runPublicDraftExpiry(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
): Promise<{ drafts: number }> {
  const n = Number((await sql<{ n: number }>`select app.public_draft_expire() as n`.execute(db)).rows[0]!.n);
  log({ event: 'public.draft_expiry', drafts: n });
  return { drafts: n };
}
