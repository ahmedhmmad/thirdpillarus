import { ArgumentsHost, Catch, ConflictException, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { MoneyParseError } from '@bms/shared';
import { ZodError } from 'zod';

/**
 * Consistent mapping: schema failures (ZodError) and MoneyParseError are both 422
 * with { error: 'validation_failed', issues }. Other HttpExceptions pass through.
 * SQLSTATE BR410 (0118) is any write to a family whose data was deleted: 409 household_erased, whichever route it came through.
 */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('AppExceptionFilter');

  catch(err: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<{ status(n: number): { json(b: unknown): void } }>();
    if (err instanceof ZodError) {
      res.status(422).json({ error: 'validation_failed', issues: err.issues });
    } else if (err instanceof MoneyParseError) {
      res.status(422).json({ error: 'validation_failed', issues: [{ code: 'money_parse', message: err.message }] });
    } else if (err instanceof HttpException) {
      const body = err.getResponse();
      res.status(err.getStatus()).json(typeof body === 'string' ? { error: body } : body);
    } else if (pgCode(err) === 'BR410') {
      const e = householdErased();
      res.status(e.getStatus()).json(e.getResponse());
    } else {
      this.log.error(err);
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: 'internal_error' });
    }
  }
}

/** Postgres SQLSTATE of a driver error (e.g. 23505 unique_violation, 23503 foreign_key_violation). */
export const pgCode = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;

/** Any write to a family whose personal data was deleted (app.refuse_erased, 0118). */
export const householdErased = () =>
  new ConflictException({ error: 'household_erased', message: 'The personal data of this family was deleted, so nothing can be added or changed. If the family applies again, register it as a new family.' });
