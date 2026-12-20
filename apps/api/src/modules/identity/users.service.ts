import {
  BadGatewayException, ConflictException, Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException,
} from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  LOCKED, TemporaryPasswordSchema, type CreateUserInput, type DeactivateInput, type GrantRoleInput, type GrantSystemAdminInput, type InviteUserInput,
  type OverrideInput, type Page, type PageQuery, type RevokeRoleInput, type Role,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { decodeCursor, toPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { countActiveAdmins, MIN_SYSTEM_ADMINS } from './admin-floor';
import { lockEmail } from './email-lock';
import {
  IDENTITY_PROVIDER, IdentityExistsError, INVITE_MAILER, WeakPasswordError, type IdentityProvider, type IdentityRef, type InviteMailer,
} from './identity.ports';

/** 422 `weak_password`. `rules` names the unmet policy rules; never the password. */
export class WeakPasswordException extends UnprocessableEntityException {
  constructor(rules: string[] = []) {
    super({ error: 'weak_password', message: 'the temporary password does not meet the password policy', rules });
  }
}

/** Audit reason of the role grants made by a direct creation. */
const CREATED_REASON = 'granted when the user was created';

export interface UserRow {
  id: string;
  email: string;
  nameEn: string;
  nameAr: string | null;
  locale: 'ar' | 'en';
  deactivatedAt: Date | null;
  createdAt: Date;
  roles?: Array<{ countryId: string; role: string }>;
}

interface RawUser { id: string; email: string; name_en: string; name_ar: string | null; locale: 'ar' | 'en'; deactivated_at: Date | null; created_at: Date }
const toUser = (r: RawUser): UserRow => ({
  id: r.id, email: r.email, nameEn: r.name_en, nameAr: r.name_ar, locale: r.locale, deactivatedAt: r.deactivated_at, createdAt: r.created_at,
});

/** The identity-provider lookup for a user: their bound sub, and the email as the fallback before first sign-in. */
async function identityRefOf(tx: Kysely<DB>, userId: string): Promise<IdentityRef | undefined> {
  const r = await sql<IdentityRef>`select cognito_sub as sub, email::text as email from users where id = ${userId}::uuid`.execute(tx);
  return r.rows[0];
}

const ADMIN_FLOOR_MSG = `at least ${MIN_SYSTEM_ADMINS} active system admins must remain`;

@Injectable()
export class UsersService {
  private readonly log = new Logger(UsersService.name);

  constructor(
    @Inject(IDENTITY_PROVIDER) private readonly idp: IdentityProvider,
    @Inject(INVITE_MAILER) private readonly mailer: InviteMailer,
  ) {}

  list(ctx: RequestCtx, q: PageQuery & { cursor?: string }): Promise<Page<UserRow>> {
    const after = decodeCursor(q.cursor);
    return withTx(ctx, async (tx) => {
      const rows = (await sql<RawUser>`
        select id, email, name_en, name_ar, locale, deactivated_at, created_at from users
        where not is_system and (${after}::uuid is null or id > ${after}::uuid) order by id limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toPage(rows.map((r) => ({ ...toUser(r) })), q);
      if (page.items.length) {
        const roles = await sql<{ user_id: string; country_id: string; role: string }>`
          select user_id, country_id, role from user_country_roles
          where user_id = any(${page.items.map((u) => u.id)}::uuid[]) order by country_id, role`.execute(tx);
        for (const u of page.items) {
          u.roles = roles.rows.filter((r) => r.user_id === u.id).map((r) => ({ countryId: r.country_id, role: r.role }));
        }
      }
      return page;
    });
  }

  async invite(ctx: RequestCtx, input: InviteUserInput): Promise<UserRow> {
    const row = await this.provision(ctx, input, undefined, async (tx, u) => {
      // Same transaction as the users row: the invite email is queued iff the user is created.
      await this.mailer.sendInvite(tx, { userId: u.id, email: input.email, locale: input.locale });
    });
    return toUser(row);
  }

  /**
   * Direct creation: the identity gets a temporary password (the hosted UI forces a new one at first
   * sign-in; TOTP is optional), the users row and the role grants are written in one transaction, and no email is sent. The password
   * goes only to the identity provider: it is not stored, audited, logged or returned.
   */
  async create(ctx: RequestCtx, input: CreateUserInput): Promise<UserRow> {
    const pw = TemporaryPasswordSchema.safeParse(input.temporaryPassword);
    if (!pw.success) throw new WeakPasswordException(pw.error.issues.map((i) => i.message));
    const grants = [...new Map(input.roles.map((r) => [`${r.countryId}:${r.role}`, r])).values()];
    // Checked before the identity exists, so a typo costs no identity round trip. RLS would refuse a country outside the scope anyway.
    const ids = [...new Set(grants.map((g) => g.countryId))];
    const known = await withTx(ctx, (tx) => sql<{ id: string }>`select id from countries where id = any(${ids}::uuid[])`.execute(tx));
    if (known.rows.length !== ids.length || ids.some((c) => !ctx.countryIds.includes(c))) throw new NotFoundException('unknown country');
    const row = await this.provision(ctx, input, input.temporaryPassword, async (tx, u) => {
      for (const g of grants) {
        await sql`insert into user_country_roles (user_id, country_id, role, created_by)
                  values (${u.id}, ${g.countryId}, ${g.role}, ${ctx.userId})
                  on conflict (user_id, country_id, role) do nothing`.execute(tx);
        await sql`select app.audit_business('role_change', ${CREATED_REASON},
          ${JSON.stringify({ action: 'grant', userId: u.id, countryId: g.countryId, role: g.role })}::jsonb)`.execute(tx);
      }
      if (input.systemAdmin) await this.grantSystemAdminEverywhere(tx, ctx, u.id, CREATED_REASON);
    });
    const roles = await withTx(ctx, async (tx) => (await sql<{ country_id: string; role: string }>`
      select country_id, role from user_country_roles where user_id = ${row.id} order by country_id, role`.execute(tx)).rows);
    return { ...toUser(row), roles: roles.map((r) => ({ countryId: r.country_id, role: r.role })) };
  }

  /**
   * Shared by invite and create: creates the identity, then the users row plus `afterInsert` in one transaction.
   * If that transaction fails, the identity created in this call is deleted again (compensation).
   */
  private async provision(
    ctx: RequestCtx,
    input: { email: string; nameEn: string; nameAr?: string; locale: 'ar' | 'en' },
    temporaryPassword: string | undefined,
    afterInsert: (tx: Kysely<DB>, user: RawUser) => Promise<void>,
  ): Promise<RawUser> {
    const redact = (m: string) => (temporaryPassword ? m.split(temporaryPassword).join('<redacted>') : m);
    // One transaction from the duplicate check to the insert, under a per-email lock held to commit (for create that
    // is the @Idempotent request transaction): a concurrent invite/create for the same email waits here, then sees the
    // committed row and answers 409. It can never replace or delete the identity of a user about to commit.
    return withTx(ctx, async (tx) => {
      await lockEmail(tx, input.email);
      const taken = await sql`select 1 from users where email = ${input.email}::citext`.execute(tx);
      if (taken.rows.length) throw new ConflictException('a user with this email already exists');
      let sub: string | undefined;
      let createdHere = false;
      try {
        try {
          sub = (await this.idp.createUser(input.email, temporaryPassword === undefined ? undefined : { temporaryPassword })).sub;
          createdHere = true;
        } catch (e) {
          if (!(e instanceof IdentityExistsError)) throw e;
          // Left over from an earlier attempt whose database step failed: no users row has this email, and the lock
          // means no other request is provisioning it now.
          if (temporaryPassword === undefined) {
            // Invite: reuse it.
            const existing = await this.idp.getUser(input.email);
            if (!existing) throw e;
            sub = existing.sub;
          } else {
            // Create: replace it, so the temporary password given now is the one that works.
            await this.idp.deleteUser(input.email);
            sub = (await this.idp.createUser(input.email, { temporaryPassword })).sub;
            createdHere = true;
          }
        }
      } catch (e) {
        if (e instanceof WeakPasswordError) throw new WeakPasswordException();
        this.log.error(`identity provider failed: ${redact(String((e as Error).message))}`);
        throw new BadGatewayException('could not create the login identity');
      }
      try {
        const u = (await sql<RawUser>`
          insert into users (email, name_en, name_ar, locale, cognito_sub, created_by)
          values (${input.email}::citext, ${input.nameEn}, ${input.nameAr ?? null}, ${input.locale}, ${sub ?? null}, ${ctx.userId})
          returning id, email, name_en, name_ar, locale, deactivated_at, created_at`.execute(tx)).rows[0]!;
        await afterInsert(tx, u);
        return u;
      } catch (e) {
        // Compensation, still under the lock. The transaction is rolled back when this rethrows.
        if (createdHere) {
          try {
            await this.idp.deleteUser(input.email);
          } catch (d) {
            this.log.error(`could not remove orphaned identity: ${redact(String((d as Error).message))}`);
          }
        }
        if (pgCode(e) === '23505') throw new ConflictException('a user with this email already exists');
        if (pgCode(e) === '23503') throw new NotFoundException('unknown country');
        throw e;
      }
    });
  }

  grantRole(ctx: RequestCtx, userId: string, input: GrantRoleInput): Promise<{ ok: true }> {
    return withTx(ctx, async (tx) => {
      await this.requireUser(tx, userId);
      const ins = await sql`
        insert into user_country_roles (user_id, country_id, role, created_by)
        values (${userId}, ${input.countryId}, ${input.role}, ${ctx.userId})
        on conflict (user_id, country_id, role) do nothing returning id`.execute(tx).catch((e) => {
        if (pgCode(e) === '23503') throw new NotFoundException('unknown country');
        throw e;
      });
      if (ins.rows.length) {
        await sql`select app.audit_business('role_change', ${input.reason ?? null},
          ${JSON.stringify({ action: 'grant', userId, countryId: input.countryId, role: input.role })}::jsonb)`.execute(tx);
      }
      return { ok: true } as const;
    });
  }

  /** System Admin in every country the user lacks it in; answers how many were added. */
  grantSystemAdmin(ctx: RequestCtx, userId: string, input: GrantSystemAdminInput): Promise<{ ok: true; added: number }> {
    return withTx(ctx, async (tx) => {
      const r = await sql`select 1 from users where id = ${userId}::uuid and deactivated_at is null`.execute(tx);
      if (!r.rows.length) throw new NotFoundException({ error: 'user_not_found', message: 'No user with this id exists.' });
      return { ok: true, added: await this.grantSystemAdminEverywhere(tx, ctx, userId, input.reason) } as const;
    });
  }

  /** Inserts system_admin for every row of countries the user lacks, one audit row per row inserted. */
  private async grantSystemAdminEverywhere(tx: Kysely<DB>, ctx: RequestCtx, userId: string, reason: string | undefined): Promise<number> {
    const ins = await sql<{ country_id: string }>`
      insert into user_country_roles (user_id, country_id, role, created_by)
      select ${userId}::uuid, c.id, 'system_admin', ${ctx.userId}::uuid from countries c
      on conflict (user_id, country_id, role) do nothing returning country_id`.execute(tx);
    for (const { country_id: countryId } of ins.rows) {
      await sql`select app.audit_business('role_change', ${reason ?? null},
        ${JSON.stringify({ action: 'grant', userId, countryId, role: 'system_admin', via: 'all-countries' })}::jsonb)`.execute(tx);
    }
    return ins.rows.length;
  }

  revokeRole(ctx: RequestCtx, userId: string, countryId: string, role: Role, input: RevokeRoleInput): Promise<{ ok: true }> {
    return withTx(ctx, async (tx) => {
      if (role === 'system_admin') {
        const before = await countActiveAdmins(tx);
        const after = await countActiveAdmins(tx, { exceptRole: { userId, countryId } });
        if (after < before && after < MIN_SYSTEM_ADMINS) throw new ConflictException(ADMIN_FLOOR_MSG);
      }
      const del = await sql`delete from user_country_roles
        where user_id = ${userId} and country_id = ${countryId} and role = ${role} returning id`.execute(tx);
      if (!del.rows.length) throw new NotFoundException('role not found');
      await sql`select app.audit_business('role_change', ${input.reason ?? null},
        ${JSON.stringify({ action: 'revoke', userId, countryId, role })}::jsonb)`.execute(tx);
      return { ok: true } as const;
    });
  }

  setOverride(ctx: RequestCtx, userId: string, input: OverrideInput): Promise<{ ok: true }> {
    return withTx(ctx, async (tx) => {
      await this.requireUser(tx, userId);
      const held = (await sql<{ role: Role }>`
        select role from user_country_roles where user_id = ${userId} and country_id = ${input.countryId}`.execute(tx)).rows.map((r) => r.role);
      if (!held.length) throw new ConflictException('the user holds no role in that country');
      const allowed = LOCKED[input.permission];
      if (input.effect === 'grant' && allowed && !held.some((r) => allowed.includes(r))) {
        throw new ConflictException(`'${input.permission}' is locked to ${allowed.join(', ')}`);
      }
      const cur = await sql<{ effect: string }>`select effect from user_permission_overrides
        where user_id = ${userId} and country_id = ${input.countryId} and permission = ${input.permission}`.execute(tx);
      if (cur.rows[0]?.effect === input.effect) return { ok: true } as const; // unchanged: nothing to audit
      await sql`
        insert into user_permission_overrides (user_id, country_id, permission, effect, created_by)
        values (${userId}, ${input.countryId}, ${input.permission}, ${input.effect}, ${ctx.userId})
        on conflict (user_id, country_id, permission) do update set effect = excluded.effect`.execute(tx);
      await sql`select app.audit_business('role_change', ${input.reason ?? null},
        ${JSON.stringify({ action: 'override', userId, countryId: input.countryId, permission: input.permission, effect: input.effect })}::jsonb)`.execute(tx);
      return { ok: true } as const;
    });
  }

  deactivate(ctx: RequestCtx, userId: string, input: DeactivateInput): Promise<{ ok: true }> {
    if (userId === ctx.userId) throw new ConflictException('you cannot deactivate yourself');
    return withTx(ctx, async (tx) => {
      const cur = await sql<{ deactivated_at: Date | null }>`select deactivated_at from users where id = ${userId}`.execute(tx);
      if (!cur.rows[0]) throw new NotFoundException('user not found');
      if (cur.rows[0].deactivated_at) return { ok: true } as const; // already deactivated: nothing to audit
      const before = await countActiveAdmins(tx);
      const after = await countActiveAdmins(tx, { exceptUser: userId });
      if (after < before && after < MIN_SYSTEM_ADMINS) throw new ConflictException(ADMIN_FLOOR_MSG);
      await sql`update users set deactivated_at = now() where id = ${userId}`.execute(tx);
      await sql`update sessions set ended_at = now() where user_id = ${userId} and ended_at is null`.execute(tx);
      await sql`select app.audit_business('user_deactivation', ${input.reason ?? null}, ${JSON.stringify({ userId })}::jsonb)`.execute(tx);
      return { ok: true } as const;
    });
  }

  /**
   * Two-step status of the signed-in person, read from the identity provider by the sub bound on their users row (by
   * email only while no sub is bound).
   */
  async mfaStatus(ctx: RequestCtx): Promise<{ applicable: boolean; enabled: boolean }> {
    const ref = await withTx(ctx, (tx) => identityRefOf(tx, ctx.userId));
    if (!ref) throw new NotFoundException({ error: 'user_not_found', message: 'Your user record could not be found.' });
    try {
      return await this.idp.getMfa(ref);
    } catch (e) {
      throw this.idpUnavailable(e);
    }
  }

  /**
   * Admin reset of a person's two-step sign-in so they can enrol again. Reads the user, calls the identity provider,
   * and only then audits: if the provider refuses or fails, nothing is audited. A deactivated user may still be reset.
   */
  resetMfa(ctx: RequestCtx, userId: string, input: { reason?: string }): Promise<{ ok: true }> {
    return withTx(ctx, async (tx) => {
      const ref = await identityRefOf(tx, userId);
      if (!ref) throw new NotFoundException({ error: 'user_not_found', message: 'No user with this id exists.' });
      try {
        await this.idp.resetMfa(ref);
      } catch (e) {
        if ((e as { name?: string }).name === 'UserNotFoundException') {
          throw new ConflictException({
            error: 'mfa_not_applicable',
            message: 'This user has no password sign-in here (for example Google or Microsoft), so two-step sign-in is managed by that account.',
          });
        }
        throw this.idpUnavailable(e);
      }
      await sql`select app.audit_business('mfa_reset', ${input.reason ?? null}, ${JSON.stringify({ userId })}::jsonb)`.execute(tx);
      return { ok: true } as const;
    });
  }

  /**
   * Whether the person still has to make their first sign-in (Cognito FORCE_CHANGE_PASSWORD), so the web shows Resend
   * invite or Reset password. applicable is false when there is no native Cognito user (federated sign-in or none).
   */
  async signInStatus(ctx: RequestCtx, userId: string): Promise<{ applicable: boolean; firstSignInPending: boolean }> {
    const ref = await withTx(ctx, (tx) => identityRefOf(tx, userId));
    if (!ref) throw new NotFoundException({ error: 'user_not_found', message: 'No user with this id exists.' });
    try {
      const st = await this.idp.getAccountState(ref);
      return { applicable: st !== null, firstSignInPending: st?.status === 'FORCE_CHANGE_PASSWORD' };
    } catch (e) {
      throw this.idpUnavailable(e);
    }
  }

  /**
   * Resend invite: only while the person has never signed in. Cognito generates the new temporary password and emails
   * its own invitation; the password never reaches this service. Audited after the provider call succeeds.
   */
  resendInvite(ctx: RequestCtx, userId: string, input: { reason?: string }): Promise<{ ok: true }> {
    return this.credentialAction(ctx, userId, input, 'invite_resend', async (ref, status) => {
      if (status !== 'FORCE_CHANGE_PASSWORD') {
        throw new ConflictException({
          error: 'invite_already_accepted',
          message: 'This person has already signed in, so there is no invitation to resend. Use Reset password instead.',
        });
      }
      await this.idp.resendInvite(ref);
    });
  }

  /**
   * Reset password: for a person who has signed in. Cognito emails a code, the person chooses a new password at their next
   * sign-in, and their refresh tokens are revoked. Not for your own account (use Account settings).
   */
  resetPassword(ctx: RequestCtx, userId: string, input: { reason?: string }): Promise<{ ok: true }> {
    if (userId === ctx.userId) {
      throw new ConflictException({
        error: 'cannot_reset_own_password',
        message: 'You cannot reset your own password here. Change it under Account settings.',
      });
    }
    return this.credentialAction(ctx, userId, input, 'password_reset', async (ref, status) => {
      if (status === 'FORCE_CHANGE_PASSWORD') {
        throw new ConflictException({
          error: 'sign_in_pending',
          message: 'This person has not signed in yet, so there is no password to reset. Use Resend invite instead.',
        });
      }
      await this.idp.resetPassword(ref);
    });
  }

  /** Shared by resend-invite and reset-password: user must exist and be active, have a native identity; audit only after the provider succeeded. */
  private credentialAction(
    ctx: RequestCtx, userId: string, input: { reason?: string }, action: 'invite_resend' | 'password_reset',
    act: (ref: IdentityRef, status: string) => Promise<void>,
  ): Promise<{ ok: true }> {
    return withTx(ctx, async (tx) => {
      const ref = await identityRefOf(tx, userId);
      if (!ref) throw new NotFoundException({ error: 'user_not_found', message: 'No user with this id exists.' });
      const sys = await sql`select 1 from users where id = ${userId}::uuid and is_system`.execute(tx);
      if (sys.rows.length) {
        throw new NotFoundException({ error: 'user_not_found', message: 'This is the system user: it has no sign-in, so no invitation or password reset applies.' });
      }
      const dis = await sql`select 1 from users where id = ${userId}::uuid and deactivated_at is not null`.execute(tx);
      if (dis.rows.length) {
        throw new ConflictException({
          error: 'user_deactivated',
          message: 'This user is deactivated. Only a System Admin can reactivate them, and only then can this be done.',
        });
      }
      try {
        const st = await this.idp.getAccountState(ref);
        if (!st) {
          throw new ConflictException({
            error: 'mfa_not_applicable',
            message: 'This user has no password sign-in here (for example Google or Microsoft), so their password is managed by that account.',
          });
        }
        await act(ref, st.status);
      } catch (e) {
        if (e instanceof ConflictException) throw e;
        throw this.idpUnavailable(e);
      }
      await sql`select app.audit_business(${action}, ${input.reason ?? null}, ${JSON.stringify({ userId })}::jsonb)`.execute(tx);
      return { ok: true } as const;
    });
  }

  private idpUnavailable(e: unknown): BadGatewayException {
    // Name only: the SDK error carries request metadata that is not ours to log.
    this.log.error(`identity provider call failed: ${(e as { name?: string }).name ?? 'error'}`);
    return new BadGatewayException({
      error: 'identity_provider_unavailable',
      message: 'The sign-in service did not answer. Please try again in a moment.',
    });
  }

  private async requireUser(tx: Parameters<Parameters<typeof withTx>[1]>[0], userId: string): Promise<void> {
    const r = await sql`select 1 from users where id = ${userId}`.execute(tx);
    if (!r.rows.length) throw new NotFoundException('user not found');
  }
}
