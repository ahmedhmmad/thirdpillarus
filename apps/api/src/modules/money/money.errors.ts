import { ConflictException, HttpException, UnprocessableEntityException } from '@nestjs/common';
import { pgCode } from '../../platform/errors';

/** 422 with a stable error code, e.g. `no_wakalah`, `no_rate`, and the structured fields the web needs for its text. */
export class MoneyCheckError extends UnprocessableEntityException {
  constructor(readonly code: string, message: string, fields: Record<string, unknown> = {}) {
    super({ error: code, ...fields, message });
  }
}

/** Every refusal of a held-zakat decision (`review.money.err`), its status and the fields that come beside `error` and `message`. */
export const HELD_ERRORS = {
  held_review_state: { status: 409, fields: ['state'] },
  held_duplicate_open: { status: 409, fields: [] },
  held_not_eligible: { status: 409, fields: [] },
  held_no_wakalah: { status: 409, fields: [] },
  held_same_approver: { status: 403, fields: [] },
  insufficient_balance: { status: 409, fields: [] },
  account_closed: { status: 409, fields: [] },
} as const satisfies Record<string, { status: number; fields: readonly string[] }>;

export class HeldReviewError extends HttpException {
  constructor(readonly code: keyof typeof HELD_ERRORS, message: string, fields: Record<string, unknown> = {}) {
    super({ error: code, ...fields, message }, HELD_ERRORS[code].status);
  }
}

/** 409: held zakat that waiting handovers already gave to the family cannot be spent again or paid out. */
export class HeldHandoversWaiting extends ConflictException {
  constructor(readonly count: number) {
    super({
      error: 'held_handovers_waiting', params: { count },
      message: `${count} handover(s) paid from this person's held zakat still wait for a decision, and their money is still in the balance, so nothing was posted. `
        + 'A Country Manager decides them in Needs review, and Finance posts the approved ones. Then try again.',
    });
  }
}

/**
 * Maps the ledger's database refusals (db/migrations/0031_ledger.sql) to API errors:
 *   23514 on ledger_accounts_balance_nonneg -> 409 insufficient_balance
 *   BR409 'account_closed: ...'             -> 409 account_closed
 * Anything else (including 23514 'journal_unbalanced: ...', a programming error) is rethrown unchanged.
 */
export function mapLedgerError(e: unknown): unknown {
  const code = pgCode(e);
  if (code === '23514' && (e as { constraint?: string }).constraint === 'ledger_accounts_balance_nonneg') {
    return new ConflictException({ error: 'insufficient_balance', message: 'the held balance is too small for this posting' });
  }
  if (code === 'BR409' && /^account_closed:/.test((e as Error).message)) {
    return new ConflictException({ error: 'account_closed', message: 'this held account was closed' });
  }
  return e;
}
