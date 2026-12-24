import { sql, type Kysely } from 'kysely';
import { effectivePermissions, type PermissionName, type PermissionOverride, type Role } from '@bms/shared';
import type { DB } from '../../platform/db';

export interface StaffMember { id: string; nameEn: string; nameAr: string | null }

/** Active staff who hold `permission` in the country, by role or given to them alone, by name. */
export async function staffWith(tx: Kysely<DB>, countryId: string, permission: PermissionName): Promise<StaffMember[]> {
  return (await sql<{ id: string; name_en: string; name_ar: string | null; roles: Role[]; changes: PermissionOverride[] }>`
    select u.id, u.name_en, u.name_ar, array_agg(r.role) as roles,
      coalesce((select jsonb_agg(jsonb_build_object('permission', o.permission, 'effect', o.effect)) from user_permission_overrides o
        where o.user_id = u.id and o.country_id = ${countryId}::uuid), '[]') as changes
    from users u join user_country_roles r on r.user_id = u.id
    where r.country_id = ${countryId}::uuid and u.deactivated_at is null group by u.id, u.name_en, u.name_ar order by u.name_en, u.id`.execute(tx)).rows
    .filter((u) => effectivePermissions(u.roles, u.changes).includes(permission))
    .map((u) => ({ id: u.id, nameEn: u.name_en, nameAr: u.name_ar }));
}
