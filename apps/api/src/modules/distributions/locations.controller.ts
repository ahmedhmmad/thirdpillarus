import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { LocationPatchSchema, LocationSchema, PageQuerySchema, uuidSchema, type LocationInput, type LocationPatchInput, type Page } from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { LocationsService, type LocationRow } from './locations.service';

/** The host check is the service's (it answers map_url_invalid with the allowed hosts), so the schemas here only check the type. */
const loose = z.string().trim().max(2000);
const CreateBody = LocationSchema.extend({ mapUrl: loose });
const PatchBody = LocationPatchSchema.innerType().extend({ mapUrl: loose.optional() }).strict()
  .refine((o) => Object.keys(o).length > 0, 'nothing to change');
const ListQuery = PageQuerySchema.extend({
  q: z.string().trim().min(1).max(200).optional(),
  active: z.enum(['true', 'false']).optional().transform((v) => (v === undefined ? undefined : v === 'true')),
});

/** The country is the x-country-id header, checked by the permission guard; a location of another country answers 404. */
@Controller('api/locations')
export class LocationsController {
  constructor(@Inject(LocationsService) private readonly locations: LocationsService) {}

  @Get()
  @AnyPermission(['locations', 'distributions', 'programs'], 'country') // programs: a schedule needs a location
  @ApiQuery({ name: 'q', required: false, description: 'Words of the name or address' })
  @ApiQuery({ name: 'active', required: false, enum: ['true', 'false'] })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<Page<LocationRow>> {
    return this.locations.list(req.ctx, countryId.toLowerCase(), q);
  }

  @Post()
  @Permission('locations', 'country')
  @ApiBody({ schema: { type: 'object', required: ['name', 'address', 'mapUrl'], properties: { name: { type: 'string' }, address: { type: 'string' }, directions: { type: 'string' }, mapUrl: { type: 'string', description: 'https link from Google Maps' } } } })
  create(@Body(new ZodPipe(CreateBody)) body: LocationInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<LocationRow> {
    return this.locations.create(req.ctx, countryId.toLowerCase(), body);
  }

  @Patch(':id')
  @Permission('locations', 'country')
  @ApiBody({ schema: { type: 'object', properties: { name: { type: 'string' }, address: { type: 'string' }, directions: { type: 'string' }, mapUrl: { type: 'string' }, active: { type: 'boolean' } } } })
  patch(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Body(new ZodPipe(PatchBody)) body: LocationPatchInput,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ): Promise<LocationRow> {
    return this.locations.patch(req.ctx, countryId.toLowerCase(), id, body);
  }
}
