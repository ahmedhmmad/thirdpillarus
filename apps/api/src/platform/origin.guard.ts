import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { SSMClient, GetParameterHistoryCommand } from '@aws-sdk/client-ssm';

/** Returns the current value first, then the previous one (to allow rotation). */
export interface SecretSource {
  get(name: string): Promise<string[]>;
}
export const SECRET_SOURCE = Symbol('BMS_SECRET_SOURCE');

export class SsmSecretSource implements SecretSource {
  constructor(private readonly client = new SSMClient({})) {}
  async get(name: string): Promise<string[]> {
    const out = await this.client.send(new GetParameterHistoryCommand({ Name: name, WithDecryption: true }));
    const sorted = [...(out.Parameters ?? [])].sort(
      (a, b) => (b.LastModifiedDate?.getTime() ?? 0) - (a.LastModifiedDate?.getTime() ?? 0),
    );
    return sorted.slice(0, 2).flatMap((p) => (p.Value ? [p.Value] : []));
  }
}

export const ORIGIN_SECRET_PARAM = '/bms/origin-secret';
const TTL_MS = 5 * 60_000;
const LOOPBACK = new Set(['127.0.0.1', '::ffff:127.0.0.1', '::1']);

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

@Injectable()
export class OriginGuard implements CanActivate {
  private cache: { values: string[]; at: number } | undefined;

  constructor(@Inject(SECRET_SOURCE) private readonly secrets: SecretSource) {}

  private async values(): Promise<string[]> {
    if (!this.cache || Date.now() - this.cache.at > TTL_MS) {
      this.cache = { values: await this.secrets.get(ORIGIN_SECRET_PARAM), at: Date.now() };
    }
    return this.cache.values;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      path?: string;
      url: string;
      headers: Record<string, string | string[] | undefined>;
      socket: { remoteAddress?: string };
      originVerified?: boolean;
    }>();
    // Only the real socket peer counts; X-Forwarded-For is attacker-controlled.
    const path = (req.path ?? req.url).split('?')[0];
    if (path === '/health' && LOOPBACK.has(req.socket.remoteAddress ?? '')) return true;

    const header = req.headers['x-origin-secret'];
    const presented = typeof header === 'string' ? header : '';
    if (presented) {
      let values: string[] = [];
      try {
        values = await this.values();
      } catch {
        // Fail closed if the secret store is unreachable.
        throw new ForbiddenException();
      }
      // Evaluate every candidate so timing does not reveal which one matched.
      let ok = false;
      for (const v of values) ok = safeEq(presented, v) || ok;
      if (ok) {
        // Later code (the public pages' client IP) trusts CloudFront's headers only on a request that got this far.
        req.originVerified = true;
        return true;
      }
    }
    throw new ForbiddenException();
  }
}
