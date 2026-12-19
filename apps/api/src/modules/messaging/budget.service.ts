import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { reserve, settle, type BudgetOptions } from '@bms/messaging';
import type { DB } from '../../platform/db';

/**
 * Message budgets in micro-dollars (1 = $0.000001), per country and globally, per month (design 5.3). The SQL lives in `@bms/messaging`
 * because the worker reserves just before it sends; this is the API's handle on the same code. Settling writes the outbox row's
 * `reconciled_at`, which only the worker role may do, so the API reserves (and reads) but does not settle in production.
 */
@Injectable()
export class BudgetService {
  /** One conditional UPDATE per scope: of any number of concurrent reservations, only those that fit the limit succeed. */
  reserve(tx: Kysely<DB>, countryId: string, micros: number, opts?: BudgetOptions): Promise<boolean> {
    return reserve(tx, countryId, micros, opts);
  }

  settle(tx: Kysely<DB>, outboxId: string, actualMicros: number | null, opts?: BudgetOptions): Promise<boolean> {
    return settle(tx, outboxId, actualMicros, opts);
  }
}
