import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { MoneyParseError } from '@bms/shared';
import { ZodError } from 'zod';

/**
 * Consistent mapping: schema failures (ZodError) and MoneyParseError are both 422
 * with { error: 'validation_failed', issues }. Other HttpExceptions pass through.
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
    } else {
      this.log.error(err);
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: 'internal_error' });
    }
  }
}

/** Postgres SQLSTATE of a driver error (e.g. 23505 unique_violation, 23503 foreign_key_violation). */
export const pgCode = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;
