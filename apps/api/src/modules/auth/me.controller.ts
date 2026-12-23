import { Body, Controller, Get, Inject, NotFoundException, Patch, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiPropertyOptional } from '@nestjs/swagger';
import { sql, type Kysely } from 'kysely';
import { UpdateMeSchema, type PermissionName, type Role, type UpdateMeInput } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { Authenticated } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';

export interface MeResponse {
  id: string;
  email: string;
  name_ar: string | null;
  name_en: string;
  locale: 'ar' | 'en';
  isSystemAdmin: boolean;
  countries: Array<{ countryId: string; code: string; roles: Role[]; permissions: PermissionName[] }>;
  /** Locked countries the person may unlock and otherwise cannot open (a System Admin opens them anyway, so none are listed). */
  lockedCountries: string[];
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

const meResponseSchema = {
  type: 'object',
  required: ['id', 'email', 'name_ar', 'name_en', 'locale', 'isSystemAdmin', 'countries', 'lockedCountries'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string' },
    name_ar: { type: 'string', nullable: true },
    name_en: { type: 'string' },
    locale: { type: 'string', enum: ['ar', 'en'] },
    isSystemAdmin: { type: 'boolean' },
    countries: { type: 'array', items: countrySchema },
    lockedCountries: { type: 'array', items: { type: 'string', format: 'uuid' }, description: 'Locked countries the person may unlock; nothing else in them opens' },
  },
} as const;

class UpdateMeDoc {
  @ApiPropertyOptional({ type: String, minLength: 1, maxLength: 200 }) nameEn?: string;
  @ApiPropertyOptional({ type: String, nullable: true, minLength: 1, maxLength: 200 }) nameAr?: string | null;
  @ApiPropertyOptional({ type: String, enum: ['ar', 'en'] }) locale?: 'ar' | 'en';
}

/** The signed-in user's profile and effective permissions per open country; the web shell hides UI from it. */
@Controller('api/me')
export class MeController {
  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ schema: meResponseSchema })
  async me(@Req() req: { ctx: RequestCtx }): Promise<MeResponse> {
    const { userId, countryIds } = req.ctx;
    // users has no RLS for the caller's own row; countries is RLS-scoped to the session's countries.
    const u = await sql<{ id: string; email: string; name_ar: string | null; name_en: string; locale: 'ar' | 'en' }>`
      select id, email::text as email, name_ar, name_en, locale from users where id = ${userId}::uuid`.execute(this.db);
    const user = u.rows[0];
    if (!user) throw new NotFoundException();
    const [summary, codes, unlockable] = await Promise.all([
      this.perms.summary(userId, countryIds),
      countryIds.length
        ? sql<{ id: string; code: string }>`select id, code from countries where id = any(${countryIds}::uuid[])`.execute(this.db)
        : Promise.resolve({ rows: [] as Array<{ id: string; code: string }> }),
      sql<{ ids: string[] }>`select app.unlockable_country_ids(${userId}::uuid) as ids`.execute(this.db),
    ]);
    const code = new Map(codes.rows.map((c) => [c.id, c.code]));
    return {
      ...user,
      isSystemAdmin: await this.perms.isSystemAdmin(userId),
      countries: summary.map((c) => ({ ...c, code: code.get(c.countryId) ?? '' })),
      lockedCountries: unlockable.rows[0]!.ids.filter((id) => !countryIds.includes(id)),
    };
  }

  /** Changes only the caller's own name and language; email and everything else stay as they are. The row audit trigger records it. */
  @Patch()
  @Authenticated()
  @ApiBody({ type: UpdateMeDoc })
  @ApiOkResponse({ schema: meResponseSchema })
  async update(@Body(new ZodPipe(UpdateMeSchema)) body: UpdateMeInput, @Req() req: { ctx: RequestCtx }): Promise<MeResponse> {
    const { userId } = req.ctx;
    const found = await withTx(req.ctx, async (tx) => {
      const cur = await sql<{ name_en: string; name_ar: string | null; locale: 'ar' | 'en' }>`
        select name_en, name_ar, locale from users where id = ${userId}::uuid for update`.execute(tx);
      const row = cur.rows[0];
      if (!row) return false;
      await sql`update users set
        name_en = ${body.nameEn ?? row.name_en},
        name_ar = ${body.nameAr === undefined ? row.name_ar : body.nameAr},
        locale = ${body.locale ?? row.locale}
        where id = ${userId}::uuid`.execute(tx);
      return true;
    });
    if (!found) throw new NotFoundException({ error: 'user_not_found', message: 'Your user record could not be found.' });
    return this.me(req);
  }
}
