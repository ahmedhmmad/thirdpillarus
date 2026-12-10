import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import type { InviteMailer } from '../identity/identity.ports';
import type { RateAlerts } from '../rates/rates.service';
import { NotifyService } from './notify.service';

export const APP_BASE_URL = Symbol('BMS_APP_BASE_URL');

/** Real InviteMailer: queues the `invite` staff email in the caller's transaction (created_by = acting user). */
@Injectable()
export class OutboxInviteMailer implements InviteMailer {
  constructor(
    @Inject(NotifyService) private readonly notify: NotifyService,
    @Inject(APP_BASE_URL) private readonly baseUrl: string,
  ) {}
  sendInvite(tx: Kysely<DB>, invite: { userId: string; email: string; locale: 'ar' | 'en' }): Promise<void> {
    return this.notify.queueStaffEmail(tx, {
      userId: invite.userId, template: 'invite', vars: { link: this.baseUrl }, idempotencyKey: `invite:${invite.userId}`,
    });
  }
}

/** Real RateAlerts: emails the Finance users of the rate's country (or all Finance users for a global rate), as the requesting user. */
@Injectable()
export class FinanceRateAlerts implements RateAlerts {
  constructor(
    @Inject(NotifyService) private readonly notify: NotifyService,
    @Inject(APP_BASE_URL) private readonly baseUrl: string,
  ) {}
  staleRate(ctx: RequestCtx, a: { currency: string; date: string; rateDate: string; countryId?: string }): Promise<void> {
    return withTx(ctx, async (tx) => {
      for (const userId of await this.notify.financeUserIds(tx, a.countryId)) {
        await this.notify.queueStaffEmail(tx, {
          userId, template: 'rate_stale', vars: { link: `${this.baseUrl}/rates`, count: 1 },
          idempotencyKey: `rate_stale:${userId}:${a.currency}:${a.date}`,
        });
      }
    });
  }
}
