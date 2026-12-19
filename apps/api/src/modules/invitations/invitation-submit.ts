import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';
import type { ConsentService } from '../messaging/consent.service';

/**
 * Called inside the public submit's transaction, once the households exist. If the draft belongs to an invitation, the consent stored on it is
 * copied to the person whose contact point matches (design 12.7), and the invitation becomes `submitted`. When nobody in the application has
 * that contact point, nothing is copied and an `invitation_unmatched` exception tells staff ("Invitation consent not matched").
 */
export async function completeInvitationForDraft(tx: Kysely<DB>, consent: ConsentService, draftId: string, householdIds: string[]): Promise<void> {
  const inv = (await sql<{ id: string; country_id: string; phone_number_id: string | null }>`
    select id, country_id, phone_number_id from invitations
    where draft_id = ${draftId}::uuid and status not in ('cancelled', 'submitted') order by created_at desc limit 1 for update`.execute(tx)).rows[0];
  if (!inv) return;
  const persons = (await sql<{ id: string }>`select id from persons where household_id = any (${sql.val(householdIds)}::uuid[]) order by created_at, id`.execute(tx)).rows;
  let copied = 0;
  for (const p of persons) copied += await consent.copyInvitationConsent(tx, inv.id, p.id);
  await sql`update invitations set status = 'submitted', household_ids = ${sql.val(householdIds)}::uuid[] where id = ${inv.id}::uuid`.execute(tx);
  if (copied === 0) {
    await sql`insert into consent_exceptions (country_id, kind, phone_number_id, household_ids, detail)
      values (${inv.country_id}::uuid, 'invitation_unmatched', ${inv.phone_number_id}::uuid, ${sql.val(householdIds)}::uuid[], ${JSON.stringify({ invitationId: inv.id })}::jsonb)`.execute(tx);
  }
}
