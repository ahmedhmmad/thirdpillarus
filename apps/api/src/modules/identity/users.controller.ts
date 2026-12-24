import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import {
  CreateUserSchema, DeactivateSchema, GrantRoleSchema, GrantSystemAdminSchema, InviteUserSchema, OverrideSchema, PERMISSIONS, RevokeRoleSchema, ROLES, UserAccessSchema, uuidSchema,
  type CreateUserInput, type DeactivateInput, type GrantRoleInput, type GrantSystemAdminInput, type InviteUserInput, type OverrideInput, type Page, type PageQuery,
  type RevokeRoleInput, type Role, type UserAccessInput,
} from '@bms/shared';
import { z } from 'zod';
import { pageQueryPipe } from '../../platform/pagination';
import { Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { UsersService, type UserRow } from './users.service';

const uuidParam = new ZodPipe(uuidSchema.toLowerCase()); // compared with the caller's own id, which the database writes in lower case
const roleParam = new ZodPipe(z.enum(ROLES));

const CONFIRM = { type: Boolean, required: false, description: 'Needed when the person would newly combine intake, log assistance and approve, or distributions and approve (409 duties_confirmation_required otherwise); logged' } as const;

class InviteDoc {
  @ApiProperty({ type: String, format: 'email' }) email!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiPropertyOptional({ type: String }) nameAr?: string;
  @ApiPropertyOptional({ type: String, enum: ['ar', 'en'], default: 'ar' }) locale?: string;
}
class RoleGrantDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: String, enum: [...ROLES] }) role!: string;
}
class CreateUserDoc extends InviteDoc {
  @ApiProperty({ type: [RoleGrantDoc], description: 'May be empty only when systemAdmin is true' }) roles!: RoleGrantDoc[];
  @ApiPropertyOptional({ type: Boolean, default: false, description: 'System Admin in every country' }) systemAdmin?: boolean;
  @ApiProperty(CONFIRM) confirmDuties?: boolean;
  @ApiProperty({
    type: String, format: 'password', writeOnly: true,
    description: 'Temporary password (Cognito pool policy: 12+ characters, upper and lower case, digit, symbol). Never stored or returned; 422 weak_password otherwise.',
  }) temporaryPassword!: string;
}
class CountryAccessDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: [String], enum: [...ROLES] }) roles!: string[];
  @ApiProperty({ type: [String], enum: [...PERMISSIONS], description: 'Everything the person holds there; an edit permission brings its view one' }) permissions!: string[];
}
class UserAccessDoc {
  @ApiProperty({ type: [CountryAccessDoc], description: 'Replaces what the person had; a country left out loses its roles' }) access!: CountryAccessDoc[];
  @ApiProperty({ type: [CountryAccessDoc], required: false, description: 'What the form showed when it was opened; 409 access_changed when the person has changed since' }) opened?: CountryAccessDoc[];
  @ApiProperty(CONFIRM) confirmDuties?: boolean;
  @ApiProperty({ type: String, required: false, description: 'Optional; recorded in the business audit log' }) reason?: string;
}
class GrantRoleDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: String, enum: [...ROLES] }) role!: string;
  @ApiProperty(CONFIRM) confirmDuties?: boolean;
  @ApiProperty({ type: String, required: false, description: 'Optional; recorded in the business audit log' }) reason?: string;
}
class SystemAdminDoc {
  @ApiProperty(CONFIRM) confirmDuties?: boolean;
  @ApiProperty({ type: String, required: false, description: 'Optional; recorded in the business audit log' }) reason?: string;
}
class ReasonDoc {
  @ApiProperty({ type: String, required: false, description: 'Optional; recorded in the business audit log' }) reason?: string;
}
class DeactivateDoc extends ReasonDoc {
  @ApiProperty({ type: Boolean, required: false, description: 'Deactivate although they are still the case worker of families (409 holds_families says how many)' }) confirmFamilies?: boolean;
}
class OverrideDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: String, enum: [...PERMISSIONS] }) permission!: string;
  @ApiProperty({ type: String, enum: ['grant', 'revoke'] }) effect!: string;
  @ApiProperty(CONFIRM) confirmDuties?: boolean;
  @ApiProperty({ type: String, required: false }) reason?: string;
}

@Controller('api/users')
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Get()
  @Permission('users', 'global')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(pageQueryPipe) q: PageQuery & { cursor?: string }, @Req() req: { ctx: RequestCtx }): Promise<Page<UserRow>> {
    return this.users.list(req.ctx, q);
  }

  @Post()
  @Permission('users', 'global')
  @ApiBody({ type: InviteDoc })
  invite(@Body(new ZodPipe(InviteUserSchema)) body: InviteUserInput, @Req() req: { ctx: RequestCtx }): Promise<UserRow> {
    return this.users.invite(req.ctx, body);
  }

  /** Direct creation with a temporary password and role grants; sends no email. Invite (POST /api/users) is the other way. */
  @Post('create')
  @Permission('users', 'global')
  @Idempotent({ secretFields: ['temporaryPassword'] })
  @ApiBody({ type: CreateUserDoc })
  create(@Body(new ZodPipe(CreateUserSchema)) body: CreateUserInput, @Req() req: { ctx: RequestCtx }): Promise<UserRow> {
    return this.users.create(req.ctx, body);
  }

  /** The Edit user form: the person's roles and permissions in every country, replaced as a whole. Not your own. */
  @Put(':id/access')
  @Permission('users', 'global')
  @ApiBody({ type: UserAccessDoc })
  @ApiOkResponse({ schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean', enum: [true] } } } })
  @ApiResponse({ status: 403, description: 'own_permissions: another System Admin must change your permissions' })
  @ApiResponse({ status: 409, description: 'permission_not_givable, duties_confirmation_required or admin_floor' })
  setAccess(@Param('id', uuidParam) id: string, @Body(new ZodPipe(UserAccessSchema)) body: UserAccessInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.setAccess(req.ctx, id, body);
  }

  @Post(':id/roles')
  @Permission('users', 'global')
  @ApiBody({ type: GrantRoleDoc })
  grant(@Param('id', uuidParam) id: string, @Body(new ZodPipe(GrantRoleSchema)) body: GrantRoleInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.grantRole(req.ctx, id, body);
  }

  @Post(':id/system-admin')
  @HttpCode(200)
  @Permission('users', 'global')
  @ApiBody({ type: SystemAdminDoc })
  @ApiOkResponse({
    schema: { type: 'object', required: ['ok', 'added'], properties: { ok: { type: 'boolean', enum: [true] }, added: { type: 'integer', minimum: 0 } } },
  })
  grantSystemAdmin(@Param('id', uuidParam) id: string, @Body(new ZodPipe(GrantSystemAdminSchema)) body: GrantSystemAdminInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.grantSystemAdmin(req.ctx, id, body);
  }

  @Delete(':id/roles/:countryId/:role')
  @Permission('users', 'global')
  @ApiBody({ type: ReasonDoc })
  revoke(
    @Param('id', uuidParam) id: string,
    @Param('countryId', uuidParam) countryId: string,
    @Param('role', roleParam) role: Role,
    @Body(new ZodPipe(RevokeRoleSchema)) body: RevokeRoleInput,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.users.revokeRole(req.ctx, id, countryId, role, body);
  }

  @Post(':id/overrides')
  @Permission('users', 'global')
  @ApiBody({ type: OverrideDoc })
  override(@Param('id', uuidParam) id: string, @Body(new ZodPipe(OverrideSchema)) body: OverrideInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.setOverride(req.ctx, id, body);
  }

  @Post(':id/mfa-reset')
  @HttpCode(200)
  @Permission('users', 'global')
  @ApiBody({ type: ReasonDoc })
  @ApiOkResponse({ schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean', enum: [true] } } } })
  mfaReset(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DeactivateSchema)) body: DeactivateInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.resetMfa(req.ctx, id, body);
  }

  @Get(':id/sign-in-status')
  @Permission('users', 'global')
  @ApiOkResponse({
    schema: { type: 'object', required: ['applicable', 'firstSignInPending'], properties: { applicable: { type: 'boolean' }, firstSignInPending: { type: 'boolean' } } },
  })
  signInStatus(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }) {
    return this.users.signInStatus(req.ctx, id);
  }

  /** Cognito sends a new temporary password by email (never seen here). Only while the person has not signed in yet. */
  @Post(':id/resend-invite')
  @HttpCode(200)
  @Permission('users', 'global')
  @Idempotent()
  @ApiBody({ type: ReasonDoc })
  @ApiOkResponse({ schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean', enum: [true] } } } })
  resendInvite(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DeactivateSchema)) body: DeactivateInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.resendInvite(req.ctx, id, body);
  }

  /** Cognito emails a code; the person sets a new password at next sign-in and their sessions end. Not your own account. */
  @Post(':id/reset-password')
  @HttpCode(200)
  @Permission('users', 'global')
  @Idempotent()
  @ApiBody({ type: ReasonDoc })
  @ApiOkResponse({ schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean', enum: [true] } } } })
  resetPassword(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DeactivateSchema)) body: DeactivateInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.resetPassword(req.ctx, id, body);
  }

  @Post(':id/deactivate')
  @Permission('users', 'global')
  @ApiBody({ type: DeactivateDoc })
  @ApiResponse({ status: 409, description: 'admin_floor, or holds_families (count, countries: [{countryId, families}]) without confirmFamilies' })
  deactivate(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DeactivateSchema)) body: DeactivateInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.deactivate(req.ctx, id, body);
  }
}
