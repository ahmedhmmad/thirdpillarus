import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { pgCode } from '../../platform/errors';

/** 422 with a stable error code, e.g. `no_wakalah`, `no_rate`, and the structured fields the web needs for its text. */
export class MoneyCheckError extends UnprocessableEntityException {
  constructor(readonly code: string, message: string, fields: Record<string, unknown> = {}) {
    super({ error: code, ...fields, message });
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
