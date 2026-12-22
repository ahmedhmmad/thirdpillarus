import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import type { Page, PageQuery } from '@bms/shared';
import { pageQueryPipe } from '../../platform/pagination';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { PermissionsService } from '../identity/permissions.service';
import { AuditService, type AuditEntry } from './audit.service';

/**
 * Scope decision: `audit` is a country permission (country managers and system admins hold it).
 * System admins read the whole log, including rows that belong to no country (users, programs).
 * Everyone else reads only rows attributable to the open countries where they hold `audit`.
 * Values are masked by the reader's permissions (see maskEntry).
 */
@Controller('api/audit')
export class AuditController {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get()
  @Permission('audit', 'global')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  async list(@Query(pageQueryPipe) q: PageQuery & { cursor?: string }, @Req() req: { ctx: RequestCtx }): Promise<Page<AuditEntry>> {
    const { userId, countryIds } = req.ctx;
    const open = new Set(countryIds);
    const [admin, auditIn, usersIn, settingsIn] = await Promise.all([
      this.perms.isSystemAdmin(userId),
      this.perms.countriesWith(userId, 'audit'),
      this.perms.countriesWith(userId, 'users'),
      this.perms.countriesWith(userId, 'country_settings'),
    ]);
    return this.audit.list(
      req.ctx,
      {
        // a System Admin whose Audit log was unticked in one country reads the others, like anyone else
        all: admin && countryIds.every((c) => auditIn.includes(c)),
        countryIds: auditIn.filter((c) => open.has(c)),
        canSeeUsers: usersIn.some((c) => open.has(c)),
        settingsCountryIds: new Set(settingsIn.filter((c) => open.has(c))),
      },
      q,
    );
  }
}
