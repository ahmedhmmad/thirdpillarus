import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { DeviceActionSchema, DeviceRegisterSchema, uuidSchema, type DeviceActionInput, type DeviceRegisterInput } from '@bms/shared';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { DevicesService, type DeviceView } from './devices.service';
import { FieldClientGuard, FieldMode, type FieldRequest } from './field-client.guard';
import { field } from './field.openapi';

const uuidParam = new ZodPipe(uuidSchema);
const manage = { 403: 'device_scope (needsRole country_manager): the device belongs to a user outside your countries' };

/**
 * Devices. Who may administer a user's devices (a System Admin, or a Country Manager of a country the user holds a role in)
 * is decided by the database (app.can_manage_device_user), so the routes are open to any signed-in user and refuse with `device_scope`.
 */
@Controller('api')
export class DevicesController {
  constructor(@Inject(DevicesService) private readonly devices: DevicesService) {}

  @Post('field/devices') @Authenticated() @FieldMode('register') @UseGuards(FieldClientGuard)
  @field({ implemented: true, body: DeviceRegisterSchema, status: 201, refusals: { 409: 'device_other_user', 426: 'app_update_required' } })
  register(@Body(new ZodPipe(DeviceRegisterSchema)) body: DeviceRegisterInput, @Req() req: { ctx: RequestCtx }): Promise<DeviceView> {
    return this.devices.register(req.ctx, body);
  }

  @Post('field/devices/wiped') @Authenticated() @HttpCode(200) @FieldMode('passthrough') @UseGuards(FieldClientGuard)
  @field({ implemented: true, refusals: { 403: 'device_not_registered' } })
  async wiped(@Req() req: FieldRequest & { ctx: RequestCtx }): Promise<{ ok: true }> {
    await this.devices.markWiped(req.ctx, req.device!.id);
    return { ok: true };
  }

  @Get('users/:id/devices') @Authenticated()
  @field({ implemented: true, refusals: manage })
  list(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }): Promise<{ items: DeviceView[] }> {
    return this.devices.list(req.ctx, id).then((items) => ({ items }));
  }

  @Post('devices/:id/revoke') @Authenticated() @HttpCode(200)
  @field({ implemented: true, body: DeviceActionSchema, refusals: manage })
  revoke(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DeviceActionSchema)) body: DeviceActionInput, @Req() req: { ctx: RequestCtx }): Promise<DeviceView> {
    return this.devices.revoke(req.ctx, id, body.reason);
  }

  @Post('devices/:id/wipe') @Authenticated() @HttpCode(200)
  @field({ implemented: true, body: DeviceActionSchema, refusals: manage })
  wipe(@Param('id', uuidParam) id: string, @Body(new ZodPipe(DeviceActionSchema)) body: DeviceActionInput, @Req() req: { ctx: RequestCtx }): Promise<DeviceView> {
    return this.devices.requestWipe(req.ctx, id, body.reason);
  }
}
