import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';

/** The system keeps at least this many active System Admins (unlock needs two distinct ones). */
export const MIN_SYSTEM_ADMINS = 2;

/** Distinct active (not deactivated) users holding system_admin, optionally ignoring one user or one role row. */
export async function countActiveAdmins(
  tx: Kysely<DB>,
  except: { exceptUser?: string; exceptRole?: { userId: string; countryId: string } } = {},
): Promise<number> {
  const r = await sql<{ n: string }>`
    select count(distinct r.user_id)::text as n
    from user_country_roles r join users u on u.id = r.user_id
    where r.role = 'system_admin' and u.deactivated_at is null
      and (${except.exceptUser ?? null}::uuid is null or r.user_id <> ${except.exceptUser ?? null}::uuid)
      and (${except.exceptRole?.userId ?? null}::uuid is null
           or not (r.user_id = ${except.exceptRole?.userId ?? null}::uuid and r.country_id = ${except.exceptRole?.countryId ?? null}::uuid))`.execute(tx);
  return Number(r.rows[0]!.n);
}
