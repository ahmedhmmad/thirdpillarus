import { Body, Controller, Get, Inject, Put, Query, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { z } from 'zod';
import { MessageTypeSettingInputSchema, type MessageTypeSettingInput } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { TypeSettingsService, type MessageTypeView } from './type-settings.service';

type Req = { ctx: RequestCtx };
const CountryQuery = z.object({ countryId: z.string().uuid() });

/** The message types panel: on/off, timing and (reminder) repeat per purpose and country. Same permission as the messaging settings. */
@Controller('api/messaging/types')
export class TypesController {
  constructor(@Inject(TypeSettingsService) private readonly types: TypeSettingsService) {}

  @Get()
  @Permission('messaging_settings', 'global')
  list(@Query(new ZodPipe(CountryQuery)) q: { countryId: string }, @Req() req: Req): Promise<MessageTypeView[]> {
    return this.types.list(req.ctx, q.countryId);
  }

  /** Saves one type and returns all of them. Audited `messaging_type_changed`. */
  @Put()
  @Permission('messaging_settings', 'global')
  @ApiBody({ schema: toSchema(MessageTypeSettingInputSchema) })
  save(@Body(new ZodPipe(MessageTypeSettingInputSchema)) body: MessageTypeSettingInput, @Req() req: Req): Promise<MessageTypeView[]> {
    return this.types.save(req.ctx, body);
  }
}
