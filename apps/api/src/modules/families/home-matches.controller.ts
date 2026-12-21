import { Controller, Get, Headers, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { uuidSchema } from '@bms/shared';
import { z } from 'zod';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { HOME_MATCH_ACTIONS, HomeMatchesService, type HomeMatchAction } from './home-matches.service';

const uuidParam = new ZodPipe(uuidSchema);
const actionParam = new ZodPipe(z.enum(HOME_MATCH_ACTIONS));

/** Possible same home: country staff with `beneficiaries`, own country only (x-country-id; a pair of another country answers 404). */
@Controller('api')
export class HomeMatchesController {
  constructor(@Inject(HomeMatchesService) private readonly homes: HomeMatchesService) {}

  /** The pairs to review (open first, then decisions of the last 30 days, which can be undone) and the three totals. */
  @Get('home-matches')
  @Permission('beneficiaries', 'country')
  list(@Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.homes.list(req.ctx, countryId.toLowerCase());
  }

  /** link: one home (household_links same_home); visit: assigned to the newer family's case worker; dismiss: not the same home; undo: back to open. */
  @Post('home-matches/:id/:action')
  @Permission('beneficiaries', 'country')
  @ApiParam({ name: 'action', enum: HOME_MATCH_ACTIONS })
  act(@Param('id', uuidParam) id: string, @Param('action', actionParam) action: HomeMatchAction, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.homes.act(req.ctx, countryId.toLowerCase(), id, action);
  }
}
