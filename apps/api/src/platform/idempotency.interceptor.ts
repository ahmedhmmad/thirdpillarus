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
import { from, lastValueFrom, type Observable } from 'rxjs';
import { sql } from 'kysely';
import { DB_TOKEN, type DB } from './db';
import { IDEMPOTENT_KEY, type IdempotentOptions } from './permission';
import { runInRequestTx, type RequestCtx } from './tx';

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

/** The body without the named top-level fields (they never reach the stored hash). */
export function withoutSecrets(body: unknown, fields: string[] = []): unknown {
  if (!fields.length || !body || typeof body !== 'object' || Array.isArray(body)) return body;
  return Object.fromEntries(Object.entries(body as Record<string, unknown>).filter(([k]) => !fields.includes(k)));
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
    const opts = this.reflector.getAllAndOverride<IdempotentOptions | undefined>(IDEMPOTENT_KEY, [context.getHandler(), context.getClass()]);
    if (!opts) return next.handle();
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
      .update(JSON.stringify([req.method, (req.originalUrl ?? req.url).split('?')[0], stable(withoutSecrets(req.body ?? null, opts.secretFields))]))
      .digest('hex');

    return from(
      runInRequestTx(this.db, ctx, async (tx) => {
        // Claim first. A concurrent duplicate blocks on the unique index until we commit or
        // roll back. Rows older than the retention window are re-claimed.
        const claimed = await tx
          .insertInto('idempotency_keys')
          .values({ user_id: ctx.userId, key, request_sha256: hash, status_code: 0, response: null })
          .onConflict((oc) =>
            oc
              .columns(['user_id', 'key'])
              .doUpdateSet({ request_sha256: hash, status_code: 0, response: null, created_at: sql`now()` })
              .where('idempotency_keys.created_at', '<', sql`now() - interval '7 days'`),
          )
          .returning('key')
          .executeTakeFirst();
        if (!claimed) {
          const row = await tx
            .selectFrom('idempotency_keys')
            .selectAll()
            .where('user_id', '=', ctx.userId)
            .where('key', '=', key)
            .executeTakeFirstOrThrow();
          if (row.request_sha256 !== hash) throw new UnprocessableEntityException({ error: 'idempotency_key_reused' });
          res.status(row.status_code);
          return row.response;
        }
        // Handler errors propagate and roll back the claim together with the business write.
        const body = await lastValueFrom(next.handle(), { defaultValue: undefined });
        await tx
          .updateTable('idempotency_keys')
          .set({ status_code: res.statusCode, response: JSON.stringify((opts.redactResponse ? opts.redactResponse(body) : body) ?? null) })
          .where('user_id', '=', ctx.userId)
          .where('key', '=', key)
          .execute();
        return body;
      }),
    );
  }
}
