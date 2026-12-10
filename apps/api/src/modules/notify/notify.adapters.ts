import { Inject, Injectable } from '@nestjs/common';
import { withTx, type RequestCtx } from '../../platform/tx';
import type { InviteMailer } from '../identity/identity.ports';
import type { RateAlerts } from '../rates/rates.service';
import { NotifyService } from './notify.service';

export const APP_BASE_URL = Symbol('BMS_APP_BASE_URL');

/** Outbox writes made outside a request context (the callers' ports carry no ctx). */
const systemCtx = (requestId: string): RequestCtx => ({ userId: '', countryIds: [], requestId });

/** Real InviteMailer: queues the `invite` staff email. */
@Injectable()
export class OutboxInviteMailer implements InviteMailer {
  constructor(
    @Inject(NotifyService) private readonly notify: NotifyService,
    @Inject(APP_BASE_URL) private readonly baseUrl: string,
  ) {}
  sendInvite(invite: { userId: string; email: string; locale: 'ar' | 'en' }): Promise<void> {
    return withTx(systemCtx(`invite:${invite.userId}`), (tx) =>
      this.notify.queueStaffEmail(tx, {
        userId: invite.userId, template: 'invite', vars: { link: this.baseUrl }, idempotencyKey: `invite:${invite.userId}`,
      }),
    );
  }
}

/** Real RateAlerts: emails the Finance users of the rate's country (or all Finance users for a global rate). */
@Injectable()
export class FinanceRateAlerts implements RateAlerts {
  constructor(
    @Inject(NotifyService) private readonly notify: NotifyService,
    @Inject(APP_BASE_URL) private readonly baseUrl: string,
  ) {}
  staleRate(a: { currency: string; date: string; rateDate: string; countryId?: string }): Promise<void> {
    return withTx(systemCtx(`rate_stale:${a.currency}:${a.date}`), async (tx) => {
      for (const userId of await this.notify.financeUserIds(tx, a.countryId)) {
        await this.notify.queueStaffEmail(tx, {
          userId, template: 'rate_stale', vars: { link: `${this.baseUrl}/rates`, count: 1 },
          idempotencyKey: `rate_stale:${userId}:${a.currency}:${a.date}`,
        });
      }
    });
  }
}
