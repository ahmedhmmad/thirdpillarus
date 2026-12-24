import {
  BadGatewayException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException,
} from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  combinesDuties, defaultPermissions, effectivePermissions, notGivableTo, ORG_WIDE, overridesFor, PERMISSIONS, STAFF_ROLES, takenEverywhere, TemporaryPasswordSchema, VIEW_OF, withViews,
  type CreateUserInput, type DeactivateInput, type GrantRoleInput, type GrantSystemAdminInput, type InviteUserInput, type OverrideInput, type Page, type PageQuery,
  type PermissionName, type PermissionOverride, type ReactivateInput, type RevokeRoleInput, type Role, type UserAccessInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { decodeCursor, toPage } from '../../platform/pagination';
import { permissionDenied } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { countActiveAdmins, lockAdminSet, MIN_SYSTEM_ADMINS } from './admin-floor';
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
  /** What the person can do in each country: their roles with the per-person changes applied. */
  access?: CountryAccess[];
}

export interface CountryAccess { countryId: string; roles: Role[]; permissions: PermissionName[] }

interface RawUser { id: string; email: string; name_en: string; name_ar: string | null; locale: 'ar' | 'en'; deactivated_at: Date | null; created_at: Date }
const toUser = (r: RawUser): UserRow => ({
  id: r.id, email: r.email, nameEn: r.name_en, nameAr: r.name_ar, locale: r.locale, deactivatedAt: r.deactivated_at, createdAt: r.created_at,
});

/** The identity-provider lookup for a user: their bound sub, and the email as the fallback before first sign-in. */
async function identityRefOf(tx: Kysely<DB>, userId: string): Promise<IdentityRef | undefined> {
  const r = await sql<IdentityRef>`select cognito_sub as sub, email::text as email from users where id = ${userId}::uuid`.execute(tx);
  return r.rows[0];
}

const adminFloor = () => new ConflictException({
  error: 'admin_floor',
  message: `At least ${MIN_SYSTEM_ADMINS} active System Admins who can manage users must remain. Make someone else a System Admin first.`,
});
const userNotFound = () => new NotFoundException({ error: 'user_not_found', message: 'No user with this id exists.' });
const ownPermissions = () => new ForbiddenException({ error: 'own_permissions', message: 'Another System Admin must change your permissions', params: {} });

/** Refused until the admin confirms: one person could register, approve and pay a family alone. */
function dutiesUnconfirmed(countryIds: string[]): ConflictException {
  return new ConflictException({
    error: 'duties_confirmation_required',
    message: 'This person could register, approve and pay a family alone. Confirm it (confirmDuties) to save, or untick one of these permissions.',
    params: { countryIds },
  });
}

/** Refused until the admin confirms: families would be left with a case worker who can no longer follow them up. */
function holdsFamilies(countries: Array<{ countryId: string; families: number }>): ConflictException {
  const count = countries.reduce((n, c) => n + c.families, 0);
  return new ConflictException({
    error: 'holds_families',
    message: `This person is the case worker of families: ${count}. Reassign them, or deactivate now (confirmFamilies) and reassign later. A Country Manager or System Admin can do it.`,
    params: { count, countries },
  });
}

const accessChanged = () => new ConflictException({
  error: 'access_changed',
  message: "This person's access was changed after you opened the form, so nothing was saved. Check what they have now, then make your change again.",
  params: {},
});
/** The same roles and permissions in the same countries, in whatever order. */
const accessKey = (access: Iterable<CountryAccess>): string =>
  [...access].map((a) => `${a.countryId}|${[...a.roles].sort().join()}|${withViews(a.permissions).join()}`).sort().join('\n');

/** Roles, per-person changes and the resulting permissions of each person in each country. A System Admin has every country. */
async function accessOf(tx: Kysely<DB>, userIds: string[]): Promise<Map<string, Map<string, CountryAccess & { overrides: PermissionOverride[] }>>> {
  const roles = (await sql<{ user_id: string; country_id: string; role: Role }>`
    select user_id, country_id, role from user_country_roles where user_id = any(${userIds}::uuid[])
    union select r.user_id, c.id, 'system_admin' from user_country_roles r cross join countries c where r.user_id = any(${userIds}::uuid[]) and r.role = 'system_admin'
    order by country_id, role`.execute(tx)).rows;
  const changes = (await sql<{ user_id: string; country_id: string; permission: PermissionName; effect: 'grant' | 'revoke' }>`
    select user_id, country_id, permission, effect from user_permission_overrides
    where user_id = any(${userIds}::uuid[]) and permission = any(${[...PERMISSIONS]}::text[])`.execute(tx)).rows;
  const out = new Map(userIds.map((u) => [u, new Map<string, CountryAccess & { overrides: PermissionOverride[] }>()]));
  for (const r of roles) {
    const mine = out.get(r.user_id)!;
    const at = mine.get(r.country_id) ?? { countryId: r.country_id, roles: [], permissions: [], overrides: [] };
    at.roles.push(r.role);
    mine.set(r.country_id, at);
  }
  for (const [u, mine] of out) {
    const own = changes.filter((c) => c.user_id === u);
    const off = [...mine.values()].some((at) => at.roles.includes('system_admin')) ? takenEverywhere(own) : [];
    for (const at of mine.values()) {
      at.overrides = own.filter((c) => c.country_id === at.countryId).map(({ permission, effect }) => ({ permission, effect }));
      at.permissions = effectivePermissions(at.roles, at.overrides).filter((p) => !off.includes(p));
    }
  }
  return out;
}

/*
 * The limits of a holder of `staff_accounts` (ctx.managesUsers is false on a users route): a Country Manager who registers staff of
 * their own countries. The database refuses the same writes (0110); these checks come first, so that a refusal says why.
 */
const staffRoleNotAllowed = () => new ForbiddenException({
  error: 'staff_role_not_allowed', message: 'You can register only Case Workers, Intake only and View only. Ask a System Admin to add this role.', params: {},
});
const staffCountryNotAllowed = () => new ForbiddenException({
  error: 'staff_country_not_allowed',
  message: 'You cannot register staff in this country. Choose one where a System Admin gave you this permission, or ask them for it.',
  params: {},
});
const staffInviteOnly = () => new ForbiddenException({
  error: 'staff_invite_only',
  message: 'You cannot create an account with a temporary password, so nothing was created. Invite the person by email instead, or ask a System Admin to create the account.',
  params: {},
});
const staffCannotGrant = () => new ForbiddenException({
  error: 'staff_cannot_grant', message: 'You can take permissions away, not give them. Ask a System Admin.', params: {},
});
const OUT_OF_REACH = {
  other_role: 'This person holds a role only a System Admin manages. Ask a System Admin.',
  other_country: 'This person also works in a country where you cannot manage staff now. Ask a System Admin.',
  self: 'You cannot change your own account. Ask a System Admin.',
};
/** The email is taken. A holder is not told where that person works or whether the account is deactivated. */
const emailTaken = (ctx: RequestCtx) => new ConflictException(ctx.managesUsers ? 'a user with this email already exists' : {
  error: 'user_exists', message: 'This email already has an account. A System Admin can check it and give it a role.', params: {},
});

/** A holder acts only on people whose every role is a staff role in a country they manage. A person who works elsewhere is not found. */
async function requireReach(tx: Kysely<DB>, ctx: RequestCtx, userId: string): Promise<void> {
  if (ctx.managesUsers) return;
  const reason = (await sql<{ p: keyof typeof OUT_OF_REACH | 'not_found' | null }>`select app.staff_target_problem(${userId}::uuid) as p`.execute(tx)).rows[0]!.p;
  if (reason === null) return;
  if (reason === 'not_found') throw userNotFound();
  throw new ForbiddenException({ error: 'staff_out_of_reach', message: OUT_OF_REACH[reason], params: { reason } });
}

/** withTx for writes to people: when the database refuses one (0110), the caller lost their permission while the request ran. */
const writeTx = <T>(ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> => withTx(ctx, fn).catch((e: unknown) => {
  if (pgCode(e) !== '42501' || (e as Error).message !== 'staff_write_refused') throw e;
  throw ctx.managesUsers ? permissionDenied('users', false) : staffCountryNotAllowed();
});

type RoleGrant = { countryId: string; role: Role };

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
        where not is_system and (${after}::uuid is null or id > ${after}::uuid)
          and (${ctx.managesUsers === true} or app.staff_target_problem(id) is null) order by id limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toPage(rows.map((r) => ({ ...toUser(r) })), q);
      if (page.items.length) {
        const roles = await sql<{ user_id: string; country_id: string; role: string }>`
          select user_id, country_id, role from user_country_roles
          where user_id = any(${page.items.map((u) => u.id)}::uuid[]) order by country_id, role`.execute(tx);
        for (const u of page.items) {
          u.roles = roles.rows.filter((r) => r.user_id === u.id).map((r) => ({ countryId: r.country_id, role: r.role }));
        }
        const access = await accessOf(tx, page.items.map((u) => u.id));
        for (const u of page.items) u.access = [...access.get(u.id)!.values()].map(({ countryId, roles: held, permissions }) => ({ countryId, roles: held, permissions }));
      }
      return page;
    });
  }

  /**
   * Invite: Cognito makes the temporary password and emails it, as the last step before the commit. If that mail cannot be
   * sent, nobody is added and the refusal says so. The password never reaches this service.
   */
  async invite(ctx: RequestCtx, input: InviteUserInput): Promise<UserRow> {
    const { grants, combined } = await this.checkGrants(ctx, input.roles ?? [], false, input.confirmDuties);
    const row = await this.provision(ctx, input, undefined, async (tx, u, ref) => {
      await this.giveRoles(tx, ctx, u.id, grants, combined);
      try {
        const st = await this.idp.getAccountState(ref);
        if (!st || st.status === 'FORCE_CHANGE_PASSWORD') {
          await this.idp.resendInvite(ref);
          return;
        }
      } catch (e) {
        throw this.inviteNotSent(ctx, e);
      }
      // A left-over identity that already has its own password: Cognito cannot resend, and the link is enough.
      await this.mailer.sendInvite(tx, { userId: u.id, email: input.email, locale: input.locale });
    });
    return grants.length ? this.withRoles(ctx, row) : toUser(row);
  }

  /**
   * Direct creation: the identity gets a temporary password (the hosted UI forces a new one at first
   * sign-in; TOTP is optional), the users row and the role grants are written in one transaction, and no email is sent. The password
   * goes only to the identity provider: it is not stored, audited, logged or returned.
   */
  async create(ctx: RequestCtx, input: CreateUserInput): Promise<UserRow> {
    if (!ctx.managesUsers) throw staffInviteOnly(); // whoever only registers staff must never know a password
    const pw = TemporaryPasswordSchema.safeParse(input.temporaryPassword);
    if (!pw.success) throw new WeakPasswordException(pw.error.issues.map((i) => i.message));
    const { grants, combined } = await this.checkGrants(ctx, input.roles, input.systemAdmin, input.confirmDuties);
    const row = await this.provision(ctx, input, input.temporaryPassword, (tx, u) => this.giveRoles(tx, ctx, u.id, grants, combined, input.systemAdmin));
    return this.withRoles(ctx, row);
  }

  /** The roles given with a new account: allowed to this caller, in known countries, and confirmed when they combine duties. */
  private async checkGrants(ctx: RequestCtx, roles: RoleGrant[], systemAdmin: boolean, confirmDuties: boolean | undefined): Promise<{ grants: RoleGrant[]; combined: string[] }> {
    const grants = [...new Map(roles.map((r) => [`${r.countryId}:${r.role}`, r])).values()];
    if (!ctx.managesUsers) {
      if (grants.some((g) => !(STAFF_ROLES as readonly Role[]).includes(g.role))) throw staffRoleNotAllowed();
      if (!grants.length) throw new UnprocessableEntityException({ error: 'staff_role_required', message: 'Choose a country and a role for this person.', params: {} });
      const mine = (await withTx(ctx, (tx) => sql<{ ids: string[] }>`select app.staff_account_countries(${ctx.userId}::uuid) as ids`.execute(tx))).rows[0]!.ids;
      if (grants.some((g) => !mine.includes(g.countryId))) throw staffCountryNotAllowed();
      return { grants, combined: [] }; // no staff role can hold approve_applications
    }
    // Checked before the identity exists, so a typo costs no identity round trip. RLS would refuse a country outside the scope anyway.
    const ids = [...new Set(grants.map((g) => g.countryId))];
    const known = await withTx(ctx, (tx) => sql<{ id: string }>`select id from countries where id = any(${ids}::uuid[])`.execute(tx));
    if (known.rows.length !== ids.length || ids.some((c) => !ctx.countryIds.includes(c))) throw new NotFoundException('unknown country');
    // System Admin in one country is System Admin in all of them, so it counts next to a role in another one too.
    const admin = systemAdmin || grants.some((g) => g.role === 'system_admin');
    const combined = ids.filter((c) => combinesDuties(defaultPermissions([...grants.filter((g) => g.countryId === c).map((g) => g.role), ...(admin ? ['system_admin' as const] : [])])));
    if (combined.length && !confirmDuties) throw dutiesUnconfirmed(combined);
    return { grants, combined };
  }

  /** Writes the roles of the account being made, and tells the System Admins when it is not one of them who makes it. */
  private async giveRoles(tx: Kysely<DB>, ctx: RequestCtx, userId: string, grants: RoleGrant[], combined: string[], systemAdmin = false): Promise<void> {
    for (const g of grants) {
      await sql`insert into user_country_roles (user_id, country_id, role, created_by)
                values (${userId}, ${g.countryId}, ${g.role}, ${ctx.userId})
                on conflict (user_id, country_id, role) do nothing`.execute(tx);
      await this.logRole(tx, 'grant', userId, g.countryId, g.role, CREATED_REASON);
    }
    if (systemAdmin) await this.grantSystemAdminEverywhere(tx, ctx, userId, CREATED_REASON);
    for (const countryId of combined) await this.logDutiesConfirmed(tx, userId, countryId, CREATED_REASON);
    if (!ctx.managesUsers) await sql`select app.notify_staff_account(${userId}::uuid)`.execute(tx);
  }

  private async withRoles(ctx: RequestCtx, row: RawUser): Promise<UserRow> {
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
    afterInsert: (tx: Kysely<DB>, user: RawUser, ref: IdentityRef) => Promise<void>,
  ): Promise<RawUser> {
    const redact = (m: string) => (temporaryPassword ? m.split(temporaryPassword).join('<redacted>') : m);
    // One transaction from the duplicate check to the insert, under a per-email lock held to commit (for create that
    // is the @Idempotent request transaction): a concurrent invite/create for the same email waits here, then sees the
    // committed row and answers 409. It can never replace or delete the identity of a user about to commit.
    return writeTx(ctx, async (tx) => {
      await lockEmail(tx, input.email);
      const taken = await sql`select 1 from users where email = ${input.email}::citext`.execute(tx);
      if (taken.rows.length) throw emailTaken(ctx);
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
        throw this.idpUnavailable(e);
      }
      try {
        const u = (await sql<RawUser>`
          insert into users (email, name_en, name_ar, locale, cognito_sub, created_by)
          values (${input.email}::citext, ${input.nameEn}, ${input.nameAr ?? null}, ${input.locale}, ${sub ?? null}, ${ctx.userId})
          returning id, email, name_en, name_ar, locale, deactivated_at, created_at`.execute(tx)).rows[0]!;
        await afterInsert(tx, u, { sub: sub ?? null, email: input.email });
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
        if (pgCode(e) === '23505') throw emailTaken(ctx);
        if (pgCode(e) === '23503') throw new NotFoundException('unknown country');
        throw e;
      }
    });
  }

  /**
   * Every change of what a person may do runs through here: nobody changes their own; enough System Admins remain; a person who
   * would newly combine duties needs the admin's confirmation; and each permission changed for this person alone is logged with its
   * old and new value. What a role brings or takes is told by the role's own entry, so a permission ticked or unticked together with
   * a new role is logged against what that role brings.
   */
  private changeAccess<T>(ctx: RequestCtx, userId: string, input: { reason?: string | undefined; confirmDuties?: boolean | undefined; opened?: CountryAccess[] | undefined }, change: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
    if (userId === ctx.userId && ctx.managesUsers) throw ownPermissions();
    return writeTx(ctx, async (tx) => {
      const admins = await countActiveAdmins(tx); // also makes changes of access wait for each other
      await requireReach(tx, ctx, userId); // after the lock, so on what a concurrent change left
      const before = (await accessOf(tx, [userId])).get(userId)!;
      if (input.opened && accessKey(input.opened) !== accessKey(before.values())) throw accessChanged();
      // Changes made for a role the person no longer has: they must not come back with the next one. (A holder
      // may delete none, and gives no roles.)
      if (ctx.managesUsers) await sql`delete from user_permission_overrides where user_id = ${userId} and country_id <> all (${[...before.keys()]}::uuid[])`.execute(tx);
      const result = await change(tx);
      const left = await countActiveAdmins(tx);
      if (left < admins && left < MIN_SYSTEM_ADMINS) throw adminFloor();
      const after = (await accessOf(tx, [userId])).get(userId)!;
      const combined = [...after.values()].filter((a) => combinesDuties(a.permissions) && !combinesDuties(before.get(a.countryId)?.permissions ?? [])).map((a) => a.countryId);
      if (combined.length && !input.confirmDuties) throw dutiesUnconfirmed(combined);
      for (const countryId of new Set([...before.keys(), ...after.keys()])) {
        const [was, is] = [before.get(countryId), after.get(countryId)];
        const [wasDefault, isDefault] = [defaultPermissions(was?.roles ?? []), defaultPermissions(is?.roles ?? [])];
        for (const permission of PERMISSIONS) {
          const [from, to] = [was?.permissions.includes(permission) ?? false, is?.permissions.includes(permission) ?? false];
          const [wasOwn, isOwn] = [from !== wasDefault.includes(permission), to !== isDefault.includes(permission)];
          if (from === to ? wasOwn || !isOwn : !wasOwn && !isOwn) continue;
          await sql`select app.audit_business('role_change', ${input.reason ?? null},
            ${JSON.stringify({ action: 'permission', userId, countryId, permission, from: !to, to })}::jsonb)`.execute(tx);
        }
      }
      for (const countryId of combined) await this.logDutiesConfirmed(tx, userId, countryId, input.reason);
      return result;
    });
  }

  private async logDutiesConfirmed(tx: Kysely<DB>, userId: string, countryId: string, reason: string | undefined): Promise<void> {
    await sql`select app.audit_business('role_change', ${reason ?? null}, ${JSON.stringify({ action: 'duties_confirmed', userId, countryId })}::jsonb)`.execute(tx);
  }

  /** The Edit user form: replaces the person's roles and permissions in every country. */
  setAccess(ctx: RequestCtx, userId: string, input: UserAccessInput): Promise<{ ok: true }> {
    return this.changeAccess(ctx, userId, input, async (tx) => {
      await this.requireUser(tx, userId);
      const countries = (await sql<{ id: string }>`select id from countries`.execute(tx)).rows.map((r) => r.id);
      if (input.access.some((a) => !countries.includes(a.countryId))) throw new NotFoundException('unknown country');
      const admin = input.access.some((a) => a.roles.includes('system_admin'));
      const wanted = input.access.map((a) => ({ countryId: a.countryId, roles: [...new Set<Role>([...a.roles, ...(admin ? ['system_admin' as const] : [])])], permissions: withViews(a.permissions) }));
      for (const w of wanted) {
        for (const p of w.permissions) this.requireGivable(w.roles, p);
      }
      if (admin) {
        for (const countryId of countries) {
          if (!wanted.some((w) => w.countryId === countryId)) wanted.push({ countryId, roles: ['system_admin'], permissions: defaultPermissions(['system_admin']) });
        }
        const off = ORG_WIDE.filter((p) => wanted.some((w) => !w.permissions.includes(p)));
        for (const w of wanted) w.permissions = w.permissions.filter((p) => !off.includes(p));
      }
      const held = (await sql<{ country_id: string; role: Role }>`select country_id, role from user_country_roles where user_id = ${userId}`.execute(tx)).rows;
      for (const r of held) {
        const keep = r.role === 'system_admin' ? admin : wanted.some((w) => w.countryId === r.country_id && w.roles.includes(r.role));
        if (keep) continue;
        await sql`delete from user_country_roles where user_id = ${userId} and country_id = ${r.country_id} and role = ${r.role}`.execute(tx);
        await this.logRole(tx, 'revoke', userId, r.country_id, r.role, input.reason);
      }
      if (admin) await this.grantSystemAdminEverywhere(tx, ctx, userId, input.reason);
      for (const w of wanted) {
        for (const role of w.roles) {
          if (role === 'system_admin' || held.some((r) => r.country_id === w.countryId && r.role === role)) continue;
          await sql`insert into user_country_roles (user_id, country_id, role, created_by) values (${userId}, ${w.countryId}, ${role}, ${ctx.userId})`.execute(tx);
          await this.logRole(tx, 'grant', userId, w.countryId, role, input.reason);
        }
      }
      const changes = wanted.flatMap((w) => overridesFor(w.roles, w.permissions).map((o) => ({ country_id: w.countryId, ...o })));
      await sql`delete from user_permission_overrides o where o.user_id = ${userId}
        and not exists (select 1 from jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) as c(country_id uuid, permission text) where c.country_id = o.country_id and c.permission = o.permission)`.execute(tx);
      for (const c of changes) await this.putOverride(tx, ctx, userId, c.country_id, c);
      return { ok: true } as const;
    });
  }

  private requireGivable(roles: readonly Role[], permission: PermissionName): void {
    const why = notGivableTo(roles, permission);
    if (!why) return;
    throw new ConflictException({
      error: 'permission_not_givable',
      message: 'onlyRoles' in why
        ? `'${permission}' is locked to ${why.onlyRoles.join(', ')}, so it cannot be given to this person.`
        : `A person whose role is ${why.limitedRole} cannot be given '${permission}'. Change their role first.`,
      params: { missingPermission: permission, ...('onlyRoles' in why ? { needsRole: why.onlyRoles.join(', ') } : { limitedRole: why.limitedRole }) },
    });
  }

  private async putOverride(tx: Kysely<DB>, ctx: RequestCtx, userId: string, countryId: string, o: PermissionOverride): Promise<void> {
    await sql`
      insert into user_permission_overrides (user_id, country_id, permission, effect, created_by)
      values (${userId}, ${countryId}, ${o.permission}, ${o.effect}, ${ctx.userId})
      on conflict (user_id, country_id, permission) do update set effect = excluded.effect
      where user_permission_overrides.effect <> excluded.effect`.execute(tx);
  }

  private async logRole(tx: Kysely<DB>, action: 'grant' | 'revoke', userId: string, countryId: string, role: Role, reason: string | undefined): Promise<void> {
    await sql`select app.audit_business('role_change', ${reason ?? null}, ${JSON.stringify({ action, userId, countryId, role })}::jsonb)`.execute(tx);
  }

  grantRole(ctx: RequestCtx, userId: string, input: GrantRoleInput): Promise<{ ok: true }> {
    return this.changeAccess(ctx, userId, input, async (tx) => {
      await this.requireUser(tx, userId);
      const ins = await sql`
        insert into user_country_roles (user_id, country_id, role, created_by)
        values (${userId}, ${input.countryId}, ${input.role}, ${ctx.userId})
        on conflict (user_id, country_id, role) do nothing returning id`.execute(tx).catch((e) => {
        if (pgCode(e) === '23503') throw new NotFoundException('unknown country');
        throw e;
      });
      if (ins.rows.length) await this.logRole(tx, 'grant', userId, input.countryId, input.role, input.reason);
      return { ok: true } as const;
    });
  }

  /** System Admin in every country the user lacks it in; answers how many were added. */
  grantSystemAdmin(ctx: RequestCtx, userId: string, input: GrantSystemAdminInput): Promise<{ ok: true; added: number }> {
    return this.changeAccess(ctx, userId, input, async (tx) => {
      const r = await sql`select 1 from users where id = ${userId}::uuid and deactivated_at is null`.execute(tx);
      if (!r.rows.length) throw userNotFound();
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
    return this.changeAccess(ctx, userId, input, async (tx) => {
      const del = await sql`delete from user_country_roles
        where user_id = ${userId} and country_id = ${countryId} and role = ${role} returning id`.execute(tx);
      if (!del.rows.length) throw new NotFoundException('role not found');
      await this.logRole(tx, 'revoke', userId, countryId, role, input.reason);
      return { ok: true } as const;
    });
  }

  setOverride(ctx: RequestCtx, userId: string, input: OverrideInput): Promise<{ ok: true }> {
    return this.changeAccess(ctx, userId, input, async (tx) => {
      if (!ctx.managesUsers) {
        if (input.effect === 'grant') throw staffCannotGrant(); // undoing a change too: it may be a System Admin's
        const mine = (await sql<{ ok: boolean }>`select ${input.countryId}::uuid = any (app.staff_account_countries(${ctx.userId}::uuid)) as ok`.execute(tx)).rows[0]!.ok;
        if (!mine) throw staffCountryNotAllowed();
      }
      await this.requireUser(tx, userId);
      const all = (await sql<{ country_id: string; role: Role }>`select country_id, role from user_country_roles where user_id = ${userId}
        and (country_id = ${input.countryId}::uuid or role = 'system_admin')`.execute(tx)).rows;
      const held = [...new Set(all.map((r) => r.role))];
      if (!held.length) throw new ConflictException('the user holds no role in that country');
      if (input.effect === 'grant') this.requireGivable(held, input.permission);
      const everywhere = held.includes('system_admin') && ORG_WIDE.includes(input.permission);
      const at = everywhere ? (await sql<{ id: string }>`select id from countries`.execute(tx)).rows.map((r) => r.id) : [input.countryId];
      for (const countryId of at) await this.putOverride(tx, ctx, userId, countryId, input);
      // Edit includes view, so giving edit undoes taking view away.
      const view = input.effect === 'grant' ? VIEW_OF[input.permission] : undefined;
      if (view) await sql`delete from user_permission_overrides where user_id = ${userId} and country_id = ${input.countryId} and permission = ${view} and effect = 'revoke'`.execute(tx);
      return { ok: true } as const;
    });
  }

  deactivate(ctx: RequestCtx, userId: string, input: DeactivateInput): Promise<{ ok: true }> {
    if (userId === ctx.userId && ctx.managesUsers) throw new ConflictException('you cannot deactivate yourself');
    return writeTx(ctx, async (tx) => {
      await lockAdminSet(tx); // before the row, as in reactivate: what is read below is what a concurrent change left
      await requireReach(tx, ctx, userId);
      // locked first: families being given to them at this moment are counted below (CaseWorkersService.assign holds the row)
      const cur = await sql<{ deactivated_at: Date | null }>`select deactivated_at from users where id = ${userId} for no key update`.execute(tx);
      if (!cur.rows[0]) throw new NotFoundException('user not found');
      if (cur.rows[0].deactivated_at) return { ok: true } as const; // already deactivated: nothing to audit
      if (!input.confirmFamilies) {
        const held = (await sql<{ countryId: string; families: number }>`
          select country_id as "countryId", count(*)::int as families from households where case_worker_id = ${userId}::uuid group by country_id order by country_id`.execute(tx)).rows;
        if (held.length) throw holdsFamilies(held);
      }
      const before = await countActiveAdmins(tx);
      await sql`update users set deactivated_at = now() where id = ${userId}`.execute(tx);
      const after = await countActiveAdmins(tx);
      if (after < before && after < MIN_SYSTEM_ADMINS) throw adminFloor();
      await sql`update sessions set ended_at = now() where user_id = ${userId} and ended_at is null`.execute(tx);
      await sql`select app.audit_business('user_deactivation', ${input.reason ?? null}, ${JSON.stringify({ userId })}::jsonb)`.execute(tx);
      return { ok: true } as const;
    });
  }

  /**
   * Opens a deactivated account again with the access it still has. Nothing that ended comes back: sessions stay ended, and phones
   * revoked or ordered wiped stay so. No identity-provider call: deactivation does not close the identity there.
   */
  reactivate(ctx: RequestCtx, userId: string, input: ReactivateInput): Promise<{ ok: true }> {
    if (userId === ctx.userId) throw ownPermissions();
    return writeTx(ctx, async (tx) => {
      await lockAdminSet(tx); // first: the reads below then see what a concurrent change committed
      const u = (await sql<{ deactivated_at: Date | null }>`select deactivated_at from users where id = ${userId}::uuid and not is_system`.execute(tx)).rows[0];
      if (!u) throw userNotFound();
      if (!u.deactivated_at) return { ok: true } as const; // already active: nothing to audit
      const has = (await accessOf(tx, [userId])).get(userId)!;
      if (accessKey(input.opened) !== accessKey(has.values())) throw accessChanged();
      // One opened by a sign-in that crossed the deactivation must not start working now.
      await sql`update sessions set ended_at = now() where user_id = ${userId} and ended_at is null`.execute(tx);
      await sql`update users set deactivated_at = null where id = ${userId}`.execute(tx);
      await sql`select app.audit_business('user_reactivation', ${input.reason ?? null}, ${JSON.stringify({ userId })}::jsonb)`.execute(tx);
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
      if (!ref) throw userNotFound();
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
    const ref = await withTx(ctx, async (tx) => {
      await requireReach(tx, ctx, userId);
      return identityRefOf(tx, userId);
    });
    if (!ref) throw userNotFound();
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
          message: 'This person has already signed in, so there is no invitation to resend. A System Admin can use Reset password instead.',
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
      await requireReach(tx, ctx, userId);
      const ref = await identityRefOf(tx, userId);
      if (!ref) throw userNotFound();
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
    this.log.error(`identity provider failed: ${(e as { name?: string }).name ?? 'error'}`);
    return new BadGatewayException({
      error: 'identity_provider_unavailable',
      message: 'The sign-in service did not answer. Please try again in a moment.',
    });
  }

  private inviteNotSent(ctx: RequestCtx, e: unknown): BadGatewayException {
    this.log.error(`invitation email failed: ${(e as { name?: string }).name ?? 'error'}`); // name only, as above
    return new BadGatewayException({
      error: 'invite_not_sent',
      message: `The invitation email could not be sent, so the person was not added. Check the email address and try again, or ${ctx.managesUsers ? 'use Create user and give them the temporary password yourself' : 'ask a System Admin to add them'}.`,
    });
  }

  private async requireUser(tx: Parameters<Parameters<typeof withTx>[1]>[0], userId: string): Promise<void> {
    const r = await sql`select 1 from users where id = ${userId}`.execute(tx);
    if (!r.rows.length) throw new NotFoundException('user not found');
  }
}
