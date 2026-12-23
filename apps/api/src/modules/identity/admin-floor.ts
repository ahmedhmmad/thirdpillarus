import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';

/** The system keeps at least this many active System Admins (nobody changes their own access, so one alone could not be helped by anyone). */
export const MIN_SYSTEM_ADMINS = 2;

/** Arbitrary constant key serialising every check-then-change of the admin set. */
const ADMIN_FLOOR_LOCK_KEY = 7_310_001;

/**
 * Held to commit: concurrent revoke/deactivate/lock transactions queue here, so each sees the other's committed result
 * (READ COMMITTED re-reads on each statement after the lock).
 */
export async function lockAdminSet(tx: Kysely<DB>): Promise<void> {
  await sql`select pg_advisory_xact_lock(${ADMIN_FLOOR_LOCK_KEY})`.execute(tx);
}

/**
 * Distinct active (not deactivated) users holding system_admin and the Users permission that goes with it (one whose `users` was
 * unticked, in whichever country, cannot let anyone back in). */
export async function countActiveAdmins(tx: Kysely<DB>): Promise<number> {
  await lockAdminSet(tx);
  const r = await sql<{ n: string }>`
    select count(distinct r.user_id)::text as n
    from user_country_roles r join users u on u.id = r.user_id
    where r.role = 'system_admin' and u.deactivated_at is null
      and not exists (select 1 from user_permission_overrides o
        where o.user_id = r.user_id and o.permission = 'users' and o.effect = 'revoke')`.execute(tx);
  return Number(r.rows[0]!.n);
}
