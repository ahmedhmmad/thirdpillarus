import { Controller, Get, Headers, Inject, Param, Post, Req } from '@nestjs/common';
import { uuidSchema } from '@bms/shared';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { NotificationsService } from './notifications.service';

const uuidParam = new ZodPipe(uuidSchema);

@Controller('api/notifications')
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  /** The signed-in user's notices (newest 50) and the unread count. */
  @Get()
  @Authenticated()
  list(@Headers('accept-language') accept: string | undefined, @Req() req: { ctx: RequestCtx }) {
    return this.notifications.list(req.ctx, /^\s*ar/i.test(accept ?? '') ? 'ar' : 'en');
  }

  @Post(':id/read')
  @Authenticated()
  read(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }) {
    return this.notifications.markRead(req.ctx, id);
  }
}
