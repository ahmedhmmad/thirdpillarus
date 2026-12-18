import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PublicDb } from './public-db';

/** Design 12.9: valid views per token and per IP (generous, so many families behind one address are not refused); invalid tokens per IP. */
export const PUBLIC_LIMITS = {
  tokenPerMinute: { window: 60, limit: 60 },
  ipPerMinute: { window: 60, limit: 600 },
  invalidPerHour: { window: 3600, limit: 30 },
} as const;

export type LimitKind = 'ip' | 'token' | 'invalid';

const sha256Hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** Counters in `rate_counters`. A key is the SHA-256 of `ip:<ip>`, `token:<token hash>` or `invalid:<ip>`: never a raw address or token. */
@Injectable()
export class RateLimitService {
  constructor(@Inject(PublicDb) private readonly db: PublicDb) {}

  /** Counts one hit; returns 0 while within the limit, else the seconds until the window ends. */
  hit(kind: LimitKind, subject: string): Promise<number> {
    const cfg = kind === 'ip' ? PUBLIC_LIMITS.ipPerMinute : kind === 'token' ? PUBLIC_LIMITS.tokenPerMinute : PUBLIC_LIMITS.invalidPerHour;
    const prefix = kind === 'ip' ? 'ip' : kind === 'token' ? 'token' : 'invalid';
    return this.db.rateHit(sha256Hex(`${prefix}:${subject}`), cfg.window, cfg.limit);
  }
}
