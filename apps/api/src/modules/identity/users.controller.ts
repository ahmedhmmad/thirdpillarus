import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiProperty, ApiPropertyOptional, ApiQuery } from '@nestjs/swagger';
import {
  DeactivateSchema, GrantRoleSchema, InviteUserSchema, OverrideSchema, PERMISSIONS, RevokeRoleSchema, ROLES, uuidSchema,
  type DeactivateInput, type GrantRoleInput, type InviteUserInput, type OverrideInput, type Page, type PageQuery,
  type RevokeRoleInput, type Role,
} from '@bms/shared';
import { z } from 'zod';
import { pageQueryPipe } from '../../platform/pagination';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { UsersService, type UserRow } from './users.service';

const uuidParam = new ZodPipe(uuidSchema);
const roleParam = new ZodPipe(z.enum(ROLES));

class InviteDoc {
  @ApiProperty({ type: String, format: 'email' }) email!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiPropertyOptional({ type: String }) nameAr?: string;
  @ApiPropertyOptional({ type: String, enum: ['ar', 'en'], default: 'ar' }) locale?: string;
}
class GrantRoleDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: String, enum: [...ROLES] }) role!: string;
  @ApiProperty({ type: String, description: 'Recorded in the business audit log' }) reason!: string;
}
class ReasonDoc {
  @ApiProperty({ type: String, description: 'Recorded in the business audit log' }) reason!: string;
}
class OverrideDoc {
  @ApiProperty({ type: String, format: 'uuid' }) countryId!: string;
  @ApiProperty({ type: String, enum: [...PERMISSIONS] }) permission!: string;
  @ApiProperty({ type: String, enum: ['grant', 'revoke'] }) effect!: string;
  @ApiProperty({ type: String }) reason!: string;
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

  @Post(':id/roles')
  @Permission('users', 'global')
  @ApiBody({ type: GrantRoleDoc })
  grant(@Param('id', uuidParam) id: string, @Body(new ZodPipe(GrantRoleSchema)) body: GrantRoleInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.grantRole(req.ctx, id, body);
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

  @Post(':id/deactivate')
  @Permission('users', 'global')
  @ApiBody({ type: ReasonDoc })
  deactivate(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DeactivateSchema)) body: DeactivateInput, @Req() req: { ctx: RequestCtx }) {
    return this.users.deactivate(req.ctx, id, body);
  }
}
