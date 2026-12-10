import { Controller, Get, Inject, NotFoundException, Req } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { sql, type Kysely } from 'kysely';
import type { PermissionName, Role } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { PermissionsService } from '../identity/permissions.service';

export interface MeResponse {
  id: string;
  email: string;
  name_ar: string | null;
  name_en: string;
  locale: 'ar' | 'en';
  isSystemAdmin: boolean;
  countries: Array<{ countryId: string; code: string; roles: Role[]; permissions: PermissionName[] }>;
}

const countrySchema = {
  type: 'object',
  required: ['countryId', 'code', 'roles', 'permissions'],
  properties: {
    countryId: { type: 'string', format: 'uuid' },
    code: { type: 'string' },
    roles: { type: 'array', items: { type: 'string' } },
    permissions: { type: 'array', items: { type: 'string' } },
  },
} as const;

/** The signed-in user's profile and effective permissions per open country; the web shell hides UI from it. */
@Controller('api/me')
export class MeController {
  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({
    schema: {
      type: 'object',
      required: ['id', 'email', 'name_ar', 'name_en', 'locale', 'isSystemAdmin', 'countries'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        email: { type: 'string' },
        name_ar: { type: 'string', nullable: true },
        name_en: { type: 'string' },
        locale: { type: 'string', enum: ['ar', 'en'] },
        isSystemAdmin: { type: 'boolean' },
        countries: { type: 'array', items: countrySchema },
      },
    },
  })
  async me(@Req() req: { ctx: RequestCtx }): Promise<MeResponse> {
    const { userId, countryIds } = req.ctx;
    // users has no RLS for the caller's own row; countries is RLS-scoped to the session's countries.
    const u = await sql<{ id: string; email: string; name_ar: string | null; name_en: string; locale: 'ar' | 'en' }>`
      select id, email::text as email, name_ar, name_en, locale from users where id = ${userId}::uuid`.execute(this.db);
    const user = u.rows[0];
    if (!user) throw new NotFoundException();
    const [summary, codes] = await Promise.all([
      this.perms.summary(userId, countryIds),
      countryIds.length
        ? sql<{ id: string; code: string }>`select id, code from countries where id = any(${countryIds}::uuid[])`.execute(this.db)
        : Promise.resolve({ rows: [] as Array<{ id: string; code: string }> }),
    ]);
    const code = new Map(codes.rows.map((c) => [c.id, c.code]));
    return {
      ...user,
      isSystemAdmin: await this.perms.isSystemAdmin(userId),
      countries: summary.map((c) => ({ ...c, code: code.get(c.countryId) ?? '' })),
    };
  }
}
