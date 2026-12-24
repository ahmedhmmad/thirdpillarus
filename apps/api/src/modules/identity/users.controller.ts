import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import {
  CreateUserSchema, DeactivateSchema, GrantRoleSchema, GrantSystemAdminSchema, InviteUserSchema, OverrideSchema, PERMISSIONS, ReactivateSchema, RevokeRoleSchema, ROLES, UserAccessSchema, uuidSchema,
  type CreateUserInput, type DeactivateInput, type GrantRoleInput, type GrantSystemAdminInput, type InviteUserInput, type OverrideInput, type Page, type PageQuery,
  type ReactivateInput, type RevokeRoleInput, type Role, type UserAccessInput,
} from '@bms/shared';
import { z } from 'zod';
import { pageQueryPipe } from '../../platform/pagination';
import { AnyPermission, Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { UsersService, type UserRow } from './users.service';

const uuidParam = new ZodPipe(uuidSchema.toLowerCase()); // compared with the caller's own id, which the database writes in lower case
const roleParam = new ZodPipe(z.enum(ROLES));

const CONFIRM = { type: Boolean, required: false, description: 'Needed when the person would newly combine intake, log assistance and approve, or distributions and approve (409 duties_confirmation_required otherwise); logged' } as const;

class PersonDoc {
  @ApiProperty({ type: String, format: 'email' }) email!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiPropertyOptional({ type: String }) nameAr?: string;
  @ApiPropertyOptional({ type: String, enum: ['ar', 'en'], default: 'ar' }) locale?: string;
}
class RoleGrantDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: String, enum: [...ROLES] }) role!: string;
}
class InviteDoc extends PersonDoc {
  @ApiProperty({ type: [RoleGrantDoc], required: false, description: 'Given together with the invitation. Someone who only registers staff must send at least one (422 staff_role_required)' }) roles?: RoleGrantDoc[];
  @ApiProperty(CONFIRM) confirmDuties?: boolean;
}
class CreateUserDoc extends PersonDoc {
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
class ReactivateDoc extends ReasonDoc {
  @ApiProperty({ type: [CountryAccessDoc], description: 'The access the admin was shown and the person gets back; 409 access_changed when it is no longer that' }) opened!: CountryAccessDoc[];
}
class OverrideDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: String, enum: [...PERMISSIONS] }) permission!: string;
  @ApiProperty({ type: String, enum: ['grant', 'revoke'] }) effect!: string;
  @ApiProperty(CONFIRM) confirmDuties?: boolean;
  @ApiProperty({ type: String, required: false }) reason?: string;
}

/**
 * The routes of the Users screen. Those marked STAFF are also open to a Country Manager given `staff_accounts`, who is held to staff
 * roles, their own unlocked countries, taking away and deactivating (UsersService, and the triggers of 0110). The rest need `users`.
 */
const STAFF = ['users', 'staff_accounts'] as const;
const REACH = 'staff_out_of_reach (reason: other_role, other_country or self) for someone who only registers staff';

@Controller('api/users')
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  /** Someone who only registers staff gets the people they manage, and nobody else. */
  @Get()
  @AnyPermission([...STAFF], 'global')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(pageQueryPipe) q: PageQuery & { cursor?: string }, @Req() req: { ctx: RequestCtx }): Promise<Page<UserRow>> {
    return this.users.list(req.ctx, q);
  }

  @Post()
  @AnyPermission([...STAFF], 'global')
  @ApiBody({ type: InviteDoc })
  @ApiResponse({ status: 403, description: 'staff_role_not_allowed or staff_country_not_allowed for someone who only registers staff' })
  @ApiResponse({ status: 409, description: 'The email is taken (user_exists for someone who only registers staff), or duties_confirmation_required' })
  @ApiResponse({ status: 422, description: 'staff_role_required: someone who only registers staff must give a country and a role' })
  invite(@Body(new ZodPipe(InviteUserSchema)) body: InviteUserInput, @Req() req: { ctx: RequestCtx }): Promise<UserRow> {
    return this.users.invite(req.ctx, body);
  }

  /**
   * Direct creation with a temporary password and role grants; sends no email. Needs `users`: a holder of `staff_accounts` passes the guard
   * only to be told to invite instead (POST /api/users).
   */
  @Post('create')
  @AnyPermission([...STAFF], 'global')
  @Idempotent({ secretFields: ['temporaryPassword'] })
  @ApiBody({ type: CreateUserDoc })
  @ApiResponse({ status: 403, description: 'staff_invite_only: someone who only registers staff invites by email instead' })
  @ApiResponse({ status: 409, description: 'The email is taken, or duties_confirmation_required' })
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
  @AnyPermission([...STAFF], 'global')
  @ApiBody({ type: OverrideDoc })
  @ApiResponse({ status: 403, description: `own_permissions; staff_cannot_grant, staff_country_not_allowed or ${REACH}` })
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
  @AnyPermission([...STAFF], 'global')
  @ApiResponse({ status: 403, description: REACH })
  @ApiOkResponse({
    schema: { type: 'object', required: ['applicable', 'firstSignInPending'], properties: { applicable: { type: 'boolean' }, firstSignInPending: { type: 'boolean' } } },
  })
  signInStatus(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }) {
    return this.users.signInStatus(req.ctx, id);
  }

  /** Cognito sends a new temporary password by email (never seen here). Only while the person has not signed in yet. */
  @Post(':id/resend-invite')
  @HttpCode(200)
  @AnyPermission([...STAFF], 'global')
  @ApiResponse({ status: 403, description: REACH })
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
  @AnyPermission([...STAFF], 'global')
  @ApiResponse({ status: 403, description: REACH })
  @ApiBody({ type: DeactivateDoc })
  @ApiResponse({ status: 409, description: 'admin_floor, or holds_families (count, countries: [{countryId, families}]) without confirmFamilies' })
  deactivate(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DeactivateSchema)) body: DeactivateInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.deactivate(req.ctx, id, body);
  }

  /** Opens a deactivated account again with the access it still has. Sessions stay ended and blocked phones stay blocked. Not your own. */
  @Post(':id/reactivate')
  @HttpCode(200)
  @Permission('users', 'global')
  @ApiBody({ type: ReactivateDoc })
  @ApiOkResponse({ schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean', enum: [true] } } } })
  @ApiResponse({ status: 403, description: 'permission_denied (System Admin only) or own_permissions' })
  @ApiResponse({ status: 404, description: 'user_not_found' })
  @ApiResponse({ status: 409, description: 'access_changed: the access changed after `opened` was read' })
  reactivate(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ReactivateSchema)) body: ReactivateInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.reactivate(req.ctx, id, body);
  }
}
