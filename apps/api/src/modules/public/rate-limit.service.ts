import { Inject, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { PublicDb } from './public-db';

export const PUBLIC_RATE_KEY = Symbol('BMS_PUBLIC_RATE_KEY');

/** Design 12.9: valid views per token and per IP (generous, so many families behind one address are not refused); invalid tokens per IP. */
export const PUBLIC_LIMITS = {
  tokenPerMinute: { window: 60, limit: 60 },
  ipPerMinute: { window: 60, limit: 600 },
  invalidPerHour: { window: 3600, limit: 30 },
} as const;

export type LimitKind = 'ip' | 'token' | 'invalid';

/** The counter key of a subject: HMAC-SHA256 with the server's key, hex. Without the key a stored key reveals nothing, whatever the address space. */
export const counterKey = (secret: string, kind: LimitKind, subject: string): string => createHmac('sha256', secret).update(`${kind}:${subject}`, 'utf8').digest('hex');

/** Counters in `rate_counters`. A key is the keyed HMAC of `ip:<ip>`, `token:<token hash>` or `invalid:<ip>`: never a raw address or token. */
@Injectable()
export class RateLimitService {
  constructor(@Inject(PublicDb) private readonly db: PublicDb, @Inject(PUBLIC_RATE_KEY) private readonly secret: string) {}

  /** Counts one hit; returns 0 while within the limit, else the seconds until the window ends. */
  hit(kind: LimitKind, subject: string): Promise<number> {
    const cfg = kind === 'ip' ? PUBLIC_LIMITS.ipPerMinute : kind === 'token' ? PUBLIC_LIMITS.tokenPerMinute : PUBLIC_LIMITS.invalidPerHour;
    return this.db.rateHit(counterKey(this.secret, kind, subject), cfg.window, cfg.limit);
  }
}
