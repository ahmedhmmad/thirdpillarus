import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { ContextIdFactory, ModuleRef, Reflector } from '@nestjs/core';
import type { PermissionName } from '@bms/shared';
import { AUTHENTICATED_KEY, PERMISSION_KEY, PUBLIC_KEY } from '../../platform/permission';
import { PermissionsService } from '../identity/permissions.service';
import type { AuthedRequest } from './session.guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Enforces @Permission. Country scope reads the country from the `:countryId` route param,
 * falling back to the `x-country-id` header; if both are present and differ the request is refused.
 * PermissionsService is request-scoped, so it is resolved per request with the request's own
 * contextId (the guard itself stays a singleton, keeping the rest of the pipeline cheap).
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const meta = this.reflector.getAllAndOverride<{ permission: PermissionName; scope: 'country' | 'global' } | undefined>(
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

    const contextId = ContextIdFactory.getByRequest(req);
    const perms = await this.moduleRef.resolve(PermissionsService, contextId, { strict: false });

    if (meta.scope === 'global') {
      // Locked countries are absent from ctx.countryIds (admins keep all), so a permission held
      // only through a locked country does not count.
      const open = new Set(ctx.countryIds);
      if ((await perms.countriesWith(ctx.userId, meta.permission)).some((c) => open.has(c))) return true;
      throw new ForbiddenException();
    }

    const fromParam = req.params?.countryId;
    const h = req.headers['x-country-id'];
    const fromHeader = typeof h === 'string' ? h : undefined;
    if (fromParam && fromHeader && fromParam.toLowerCase() !== fromHeader.toLowerCase()) throw new ForbiddenException();
    const countryId = (fromParam ?? fromHeader ?? '').toLowerCase();
    if (!UUID.test(countryId)) throw new ForbiddenException();
    // The country must also be one the session is scoped to (locked countries are dropped from ctx).
    if (!ctx.countryIds.includes(countryId)) throw new ForbiddenException();
    if (await perms.can(ctx.userId, countryId, meta.permission)) return true;
    throw new ForbiddenException();
  }
}
