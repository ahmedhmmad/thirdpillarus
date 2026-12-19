import { Body, Controller, ForbiddenException, Header, Headers, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../../platform/permission';
import { HooksService } from './hooks.service';

type HookRequest = { originalUrl: string };

/**
 * Twilio's callbacks. Not part of the API the web uses (hidden from the OpenAPI document). CloudFront passes `/hooks/*` to the origin
 * with the origin secret, so the origin guard applies as it does everywhere; the Twilio signature then stands for the login.
 * A body that fails the check is answered 403 and nothing is written.
 */
@ApiExcludeController()
@Controller('hooks/twilio')
export class HooksController {
  constructor(@Inject(HooksService) private readonly hooks: HooksService) {}

  private async authenticate(req: HookRequest, body: Record<string, unknown>, signature: string | undefined): Promise<void> {
    if (!(await this.hooks.verify(req.originalUrl, body ?? {}, signature))) {
      console.warn(JSON.stringify({ metric: 'twilio_bad_signature' }));
      throw new ForbiddenException();
    }
  }

  /** `?o=<outbox id>` is set by us when the message is created, so the callback names its row by itself. */
  @Post('status')
  @Public()
  @HttpCode(204)
  async status(@Req() req: HookRequest, @Query('o') o: string | undefined, @Headers('x-twilio-signature') signature: string | undefined, @Body() body: Record<string, unknown>): Promise<void> {
    await this.authenticate(req, body, signature);
    const outcome = await this.hooks.applyStatus(typeof o === 'string' ? o : undefined, body);
    console.log(JSON.stringify({ metric: 'twilio_status_callback', outcome }));
  }

  /** A reply from a family. STOP and START change consent; anything else is kept for staff. The answer is an empty TwiML document: no automatic reply. */
  @Post('inbound')
  @Header('Content-Type', 'text/xml')
  @Public()
  @HttpCode(200)
  async inbound(@Req() req: HookRequest, @Headers('x-twilio-signature') signature: string | undefined, @Body() body: Record<string, unknown>): Promise<string> {
    await this.authenticate(req, body, signature);
    const r = await this.hooks.applyInbound(body);
    console.log(JSON.stringify({ metric: 'twilio_inbound', ...(r === 'ignored' ? { kind: 'ignored' } : r) }));
    return '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
  }
}
