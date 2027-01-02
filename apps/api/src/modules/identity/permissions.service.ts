import { Inject, Injectable, Logger, Scope } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { decidePermission, LOCKED, PERMISSIONS, ROLE_PERMISSIONS, takenEverywhere, type PermissionName, type Role } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';

interface Grants {
  admin: boolean;
  roles: Map<string, Set<Role>>;
  overrides: Map<string, Map<string, 'grant' | 'revoke'>>;
  /** Organisation-wide permissions taken away from a System Admin, in whichever country it was done. */
  off: Set<PermissionName>;
}

/**
 * Role + override permission engine. Request-scoped: the instance cache lives for one request.
 * Reads go through SECURITY DEFINER functions so every country's rows are visible regardless
 * of the session's app.country_ids.
 */
@Injectable({ scope: Scope.REQUEST })
export class PermissionsService {
  private readonly cache = new Map<string, Promise<Grants>>();
  private allCountries?: Promise<string[]>;
  private readonly log = new Logger(PermissionsService.name);

  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}

  private load(userId: string): Promise<Grants> {
    let p = this.cache.get(userId);
    if (!p) {
      p = this.fetch(userId);
      this.cache.set(userId, p);
      p.catch(() => this.cache.delete(userId));
    }
    return p;
  }

  private async fetch(userId: string): Promise<Grants> {
    const [roleRows, overrideRows] = await Promise.all([
      sql<{ country_id: string; role: Role }>`select country_id, role from app.user_roles(${userId}::uuid)`.execute(this.db),
      sql<{ country_id: string; permission: string; effect: 'grant' | 'revoke' }>`
        select country_id, permission, effect from app.user_overrides(${userId}::uuid)`.execute(this.db),
    ]);
    const roles = new Map<string, Set<Role>>();
    let admin = false;
    for (const r of roleRows.rows) {
      if (r.role === 'system_admin') admin = true;
      (roles.get(r.country_id) ?? roles.set(r.country_id, new Set()).get(r.country_id)!).add(r.role);
    }
    const overrides = new Map<string, Map<string, 'grant' | 'revoke'>>();
    for (const o of overrideRows.rows) {
      if (!(PERMISSIONS as readonly string[]).includes(o.permission)) {
        this.log.warn(`Ignoring override with unknown permission '${o.permission}' for user ${userId}`);
        continue;
      }
      (overrides.get(o.country_id) ?? overrides.set(o.country_id, new Map()).get(o.country_id)!).set(o.permission, o.effect);
    }
    const off = new Set(admin ? takenEverywhere(overrideRows.rows.map((o) => ({ permission: o.permission as PermissionName, effect: o.effect }))) : []);
    return { admin, roles, overrides, off };
  }

  /** A country was added: read the list again. */
  countriesChanged(): void {
    this.allCountries = undefined;
  }

  private countries(): Promise<string[]> {
    if (!this.allCountries) {
      const p = sql<{ id: string }>`select id from countries`.execute(this.db).then((r) => r.rows.map((x) => x.id));
      this.allCountries = p;
      p.catch(() => { if (this.allCountries === p) this.allCountries = undefined; });
    }
    return this.allCountries;
  }

  private static decide(g: Grants, countryId: string, p: PermissionName): boolean {
    if (g.off.has(p)) return false;
    // system_admin in any country is system_admin everywhere.
    const roles = new Set<Role>(g.roles.get(countryId) ?? []);
    if (g.admin) roles.add('system_admin');
    const effects = g.overrides.get(countryId);
    return decidePermission([...roles], (x) => effects?.get(x), p);
  }

  async can(userId: string, countryId: string, p: PermissionName): Promise<boolean> {
    return PermissionsService.decide(await this.load(userId), countryId, p);
  }

  async isSystemAdmin(userId: string): Promise<boolean> {
    return (await this.load(userId)).admin;
  }

  /** Roles and effective permissions per country, for the countries given (the session's open scope). */
  async summary(userId: string, countryIds: string[]): Promise<Array<{ countryId: string; roles: Role[]; permissions: PermissionName[] }>> {
    const g = await this.load(userId);
    const visible = g.admin ? countryIds : countryIds.filter((c) => g.roles.has(c));
    return visible.map((countryId) => ({
      countryId,
      roles: [...new Set<Role>([...(g.roles.get(countryId) ?? []), ...(g.admin ? (['system_admin'] as Role[]) : [])])],
      permissions: PERMISSIONS.filter((p) => PermissionsService.decide(g, countryId, p)),
    }));
  }

  /**
   * The role a permitted action is done under, for the audit log (`app.acting_role`): the first of the user's roles that
   * confers one of `perms` in the country (any country for a global route). Country roles come before System Admin, so a
   * user who is System Admin and a Gaza Case Worker doing intake in Gaza acts as `case_worker`. `override` when only a
   * per-person grant confers it; null when nothing does.
   */
  async actingRole(userId: string, countryId: string | null, perms: PermissionName[]): Promise<string | null> {
    const g = await this.load(userId);
    const countries = countryId ? [countryId] : [...new Set([...g.roles.keys(), ...(g.admin ? await this.countries() : [])])];
    const confers = (r: Role, p: PermissionName) => ROLE_PERMISSIONS[r].includes(p) && (!LOCKED[p] || LOCKED[p]!.includes(r));
    for (const c of countries) {
      const roles: Role[] = [...(g.roles.get(c) ?? [])].filter((r) => r !== 'system_admin');
      if (g.admin) roles.push('system_admin');
      for (const r of roles) {
        if (perms.some((p) => confers(r, p) && g.overrides.get(c)?.get(p) !== 'revoke')) return r;
      }
    }
    for (const c of countries) if (perms.some((p) => PermissionsService.decide(g, c, p))) return 'override';
    return null;
  }

  async countriesWith(userId: string, p: PermissionName): Promise<string[]> {
    const g = await this.load(userId);
    const candidates = g.admin ? await this.countries() : [...g.roles.keys()];
    return candidates.filter((c) => PermissionsService.decide(g, c, p));
  }
}
