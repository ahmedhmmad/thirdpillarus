import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  NestInterceptor,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import type { Kysely } from 'kysely';
import { from, of, switchMap, type Observable } from 'rxjs';
import { DB_TOKEN, type DB } from './db';
import { IDEMPOTENT_KEY } from './permission';
import { withTxOn, type RequestCtx } from './tx';

type Req = {
  method: string;
  originalUrl?: string;
  url: string;
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
  ctx?: RequestCtx;
};
type Res = { statusCode: number; status(n: number): void };

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, stable(x)]),
    );
  }
  return v;
}

/**
 * Replays the stored response for a repeated Idempotency-Key (per user); the same key with
 * a different request (method, path, body) is rejected with 422. Requires req.ctx from auth.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!this.reflector.getAllAndOverride<boolean>(IDEMPOTENT_KEY, [context.getHandler(), context.getClass()])) {
      return next.handle();
    }
    const http = context.switchToHttp();
    const req = http.getRequest<Req>();
    const res = http.getResponse<Res>();
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length === 0 || key.length > 200) {
      throw new HttpException({ error: 'idempotency_key_required' }, 400);
    }
    if (!req.ctx) throw new HttpException({ error: 'unauthenticated' }, 401);
    const ctx = req.ctx;
    const hash = createHash('sha256')
      .update(JSON.stringify([req.method, (req.originalUrl ?? req.url).split('?')[0], stable(req.body ?? null)]))
      .digest('hex');

    return from(
      withTxOn(this.db, ctx, (tx) =>
        tx.selectFrom('idempotency_keys').selectAll().where('user_id', '=', ctx.userId).where('key', '=', key).executeTakeFirst(),
      ),
    ).pipe(
      switchMap((row) => {
        if (row) {
          if (row.request_sha256 !== hash) {
            throw new UnprocessableEntityException({ error: 'idempotency_key_reused' });
          }
          res.status(row.status_code);
          return of(row.response);
        }
        return next.handle().pipe(
          switchMap((body) =>
            from(
              withTxOn(this.db, ctx, (tx) =>
                tx
                  .insertInto('idempotency_keys')
                  .values({
                    user_id: ctx.userId,
                    key,
                    request_sha256: hash,
                    status_code: res.statusCode,
                    response: JSON.stringify(body ?? null),
                  })
                  .onConflict((oc) => oc.doNothing())
                  .execute(),
              ),
            ).pipe(switchMap(() => of(body))),
          ),
        );
      }),
    );
  }
}
