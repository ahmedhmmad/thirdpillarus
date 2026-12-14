import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { generateTemporaryPassword, InviteUserSchema } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTxOn, type RequestCtx } from '../../platform/tx';
import { countActiveAdmins } from './admin-floor';
import { lockEmail } from './email-lock';
import { IdentityExistsError, type IdentityProvider } from './identity.ports';

/** The script refused to run; the message says why and is safe to print. */
export class FirstAdminRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FirstAdminRefused';
  }
}

export interface FirstAdminInput {
  email: string;
  nameEn: string;
  nameAr?: string;
  locale?: 'ar' | 'en';
}

const REASON = 'first System Admin (create-first-admin script)';

/**
 * Creates the first System Admin of a new environment: a Cognito user with a generated temporary password (the hosted
 * UI forces a new password at first sign-in; TOTP is optional), the users row bound to its sub, and system_admin in every
 * country, all in one transaction. Refuses while any active user holds system_admin. If the database step fails, the
 * Cognito user is deleted again.
 *
 * `db` connects as app_api (like the API): with no acting user the audit rows have user_id null, and every country is
 * put in scope so RLS lets the grants through. The returned password is for the caller to show once; it is not stored.
 */
export async function createFirstAdmin(
  db: Kysely<DB>,
  idp: IdentityProvider,
  raw: FirstAdminInput,
  generate: () => string = () => generateTemporaryPassword(),
): Promise<{ userId: string; temporaryPassword: string }> {
  const input = InviteUserSchema.parse(raw);
  const countries = (await sql<{ id: string }>`select id from countries order by code`.execute(db)).rows.map((r) => r.id);
  if (!countries.length) throw new FirstAdminRefused('no countries found: run the migrations first');
  const ctx: RequestCtx = { userId: '', countryIds: countries, requestId: `create-first-admin:${randomUUID()}` };

  const refuseIfDone = async (tx: Kysely<DB>) => {
    if ((await countActiveAdmins(tx)) > 0) {
      throw new FirstAdminRefused('an active System Admin already exists: create further users from the Users screen');
    }
    const taken = await sql`select 1 from users where email = ${input.email}::citext`.execute(tx);
    if (taken.rows.length) throw new FirstAdminRefused(`a user with the email ${input.email} already exists`);
  };

  const temporaryPassword = generate();
  // One transaction from the refusal check to the insert, under the per-email lock and the admin-floor lock (taken
  // by countActiveAdmins), both held to commit: a concurrent run waits, then refuses. It can never replace or delete
  // the identity of an admin that is about to commit. Lock order (email, then admin floor) is the same in every path.
  const userId = await withTxOn(db, ctx, async (tx) => {
    await lockEmail(tx, input.email);
    await refuseIfDone(tx);
    let sub: string | undefined;
    try {
      sub = (await idp.createUser(input.email, { temporaryPassword })).sub;
    } catch (e) {
      if (!(e instanceof IdentityExistsError)) throw e;
      // A Cognito user with no users row is left over from an earlier failed run: replace it, so this password works.
      await idp.deleteUser(input.email);
      sub = (await idp.createUser(input.email, { temporaryPassword })).sub;
    }
    try {
      const u = (await sql<{ id: string }>`
        insert into users (email, name_en, name_ar, locale, cognito_sub, created_by)
        values (${input.email}::citext, ${input.nameEn}, ${input.nameAr ?? null}, ${input.locale}, ${sub ?? null}, null)
        returning id`.execute(tx)).rows[0]!;
      for (const countryId of countries) {
        await sql`insert into user_country_roles (user_id, country_id, role, created_by)
                  values (${u.id}, ${countryId}, 'system_admin', null)`.execute(tx);
        await sql`select app.audit_business('role_change', ${REASON},
          ${JSON.stringify({ action: 'grant', userId: u.id, countryId, role: 'system_admin', via: 'create-first-admin' })}::jsonb)`.execute(tx);
      }
      return u.id;
    } catch (e) {
      // Compensation, still under the locks; the transaction rolls back when this rethrows.
      try {
        await idp.deleteUser(input.email);
      } catch (d) {
        throw new Error(`database step failed (${(e as Error).message}) and the Cognito user ${input.email} could not be removed: ${(d as Error).message}`);
      }
      throw e;
    }
  });
  return { userId, temporaryPassword };
}
