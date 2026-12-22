import { CanActivate, ExecutionContext, ForbiddenException, HttpException, Inject, Injectable } from '@nestjs/common';
import { ContextIdFactory, ModuleRef, Reflector } from '@nestjs/core';
import { AUTHENTICATED_KEY, PERMISSION_KEY, PUBLIC_KEY, type PermissionMeta } from '../../platform/permission';
import { sql, type Kysely } from 'kysely';
import { ROLE_PERMISSIONS, ROLES, type PermissionName } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { PermissionsService } from '../identity/permissions.service';
import type { AuthedRequest } from './session.guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Enforces @Permission. Country scope reads the country from the `:countryId` route param,
 * falling back to the `x-country-id` header; if both are present and differ the request is refused.
 * PermissionsService is request-scoped, so it is resolved per request with the request's own
 * contextId (the guard itself stays a singleton, keeping the rest of the pipeline cheap).
 */
/**
 * The 403 for a missing permission. `needsRole` lists the roles that hold it, as role codes the web and the app show in
 * the user's language. A permission no role holds (medical: granted per person) names System Admin, who grants it.
 */
function denied(missing: PermissionName, inCountry: boolean): ForbiddenException {
  const roles = ROLES.filter((r) => ROLE_PERMISSIONS[r].includes(missing));
  const needsRole = (roles.length ? roles : ['system_admin']).join(', ');
  const where = inCountry ? ' in this country' : '';
  return new ForbiddenException({
    error: 'permission_denied',
    message: `Only ${needsRole} can do this. You do not have the ${missing} permission${where}; ask a System Admin if you need it.`,
    missingPermission: missing,
    params: { needsRole },
  });
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const meta = this.reflector.getAllAndOverride<PermissionMeta | undefined>(
      PERMISSION_KEY,
      targets,
    );
    if (!meta) {
      // Authenticated-only routes pass; anything undeclared fails closed.
      if (this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_KEY, targets)) return true;
      throw new ForbiddenException();
    }
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const ctx = req.ctx;
    if (!ctx) throw new ForbiddenException();

    const required = meta.anyOf ?? meta.allOf ?? [meta.permission];

    const contextId = ContextIdFactory.getByRequest(req);
    const perms = await this.moduleRef.resolve(PermissionsService, contextId, { strict: false });

    // Second RLS check for medical rows (app.can_medical): the open countries where `medical` is held,
    // set transaction-locally by withTx. Overrides count; a revoked or never-granted one leaves it empty.
    const open = new Set(ctx.countryIds);
    ctx.medicalCountryIds = (await perms.countriesWith(ctx.userId, 'medical')).filter((c) => open.has(c));
    // The review queue lists its kinds by these (a Sharia Reviewer holds zakat_review but not beneficiaries).
    ctx.zakatReviewCountryIds = (await perms.countriesWith(ctx.userId, 'zakat_review')).filter((c) => open.has(c));
    ctx.beneficiariesCountryIds = (await perms.countriesWith(ctx.userId, 'beneficiaries')).filter((c) => open.has(c));
    ctx.exportCountryIds = (await perms.countriesWith(ctx.userId, 'export')).filter((c) => open.has(c));
    ctx.recordsCountryIds = (await perms.countriesWith(ctx.userId, 'records')).filter((c) => open.has(c));
    ctx.programsCountryIds = (await perms.countriesWith(ctx.userId, 'programs')).filter((c) => open.has(c));
    // Read-only program readers: approvers, beneficiaries holders (the By program picker), and (for Log assistance) assistance_log and ledger_record_spend holders.
    const readers = await Promise.all((['approve_applications', 'assistance_log', 'ledger_record_spend', 'beneficiaries', 'programs_view'] as const).map((p) => perms.countriesWith(ctx.userId, p)));
    ctx.programReadCountryIds = [...new Set(readers.flat())].filter((c) => open.has(c));

    if (meta.scope === 'global') {
      // Locked countries are absent from ctx.countryIds (admins keep all), so a permission held
      // only through a locked country does not count.
      const held = await Promise.all(required.map(async (p) => new Set((await perms.countriesWith(ctx.userId, p)).filter((c) => open.has(c)))));
      // any-of: a country where any one is held; all-of: one country where every one is held.
      const ok = meta.anyOf ? held.some((s) => s.size > 0) : [...held[0]!].some((c) => held.every((s) => s.has(c)));
      if (ok) {
        ctx.actingRole = (await perms.actingRole(ctx.userId, null, required)) ?? undefined;
        return true;
      }
      // Say what is missing (the web shows errors.permission_denied with it): the first required permission held in no open country.
      const missing = meta.anyOf ? meta.permission : required[Math.max(0, held.findIndex((s) => s.size === 0))]!;
      throw denied(missing, false);
    }

    const fromParam = req.params?.countryId;
    const h = req.headers['x-country-id'];
    const fromHeader = typeof h === 'string' ? h : undefined;
    if (fromParam && fromHeader && fromParam.toLowerCase() !== fromHeader.toLowerCase()) {
      throw new ForbiddenException({ error: 'country_mismatch', message: 'The country in the address and the x-country-id header differ. Send the same country id in both.', params: {} });
    }
    const countryId = (fromParam ?? fromHeader ?? '').toLowerCase();
    // No country (or a malformed one): say so, so a client that forgot the header knows what to send.
    if (!UUID.test(countryId)) throw new ForbiddenException({ error: 'country_required', message: 'This request needs the x-country-id header with the id of the country you are working in.', params: {} });
    // The country must also be one the session is scoped to (locked countries are dropped from ctx).
    if (!ctx.countryIds.includes(countryId)) {
      await this.refuseLocked(req, perms, ctx.userId, countryId);
      throw new ForbiddenException({ error: 'country_not_allowed', message: 'You do not have access to this country. Ask a Country Manager or System Admin of that country to give you a role there.', params: {} });
    }
    const has = await Promise.all(required.map((p) => perms.can(ctx.userId, countryId, p)));
    if (meta.anyOf ? has.some(Boolean) : has.every(Boolean)) {
      ctx.actingRole = (await perms.actingRole(ctx.userId, countryId, required)) ?? undefined;
      return true;
    }
    // Say what is missing (the web shows errors.permission_denied with it): the first permission the user lacks, or the first listed of an any-of.
    const missing = meta.anyOf ? meta.permission : required[has.findIndex((h) => !h)]!;
    throw denied(missing, true);
  }

  /**
   * A country that is locked is dropped from the session, which would read as "no role there". When the user does hold a role in it,
   * say what is true instead: 423 country_locked naming it (en or ar by Accept-Language). A country with no role falls through.
   */
  private async refuseLocked(req: AuthedRequest, perms: PermissionsService, userId: string, countryId: string): Promise<void> {
    const db = this.moduleRef.get<Kysely<DB>>(DB_TOKEN, { strict: false });
    const c = (await sql<{ name_en: string; name_ar: string; locked_at: Date | null }>`select name_en, name_ar, locked_at from countries where id = ${countryId}::uuid`.execute(db)).rows[0];
    if (!c?.locked_at || (await perms.summary(userId, [countryId])).length === 0) return;
    const ar = /^\s*ar/i.test(String(req.headers['accept-language'] ?? ''));
    const countryName = ar ? c.name_ar : c.name_en;
    throw new HttpException({
      error: 'country_locked',
      message: `${countryName} is locked, so nothing in it can be opened or changed right now. Only a System Admin can unlock it. Until then, work in another country, or ask a System Admin to unlock it.`,
      params: { countryName },
    }, 423);
  }
}
