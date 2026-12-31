import { Inject, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { PublicDb } from './public-db';

export const PUBLIC_RATE_KEY = Symbol('BMS_PUBLIC_RATE_KEY');

/** Design 12.9: valid views per token and per IP (generous, so many families behind one address are not refused); invalid tokens per IP. */
export const PUBLIC_LIMITS = {
  tokenPerMinute: { window: 60, limit: 60 },
  ipPerMinute: { window: 60, limit: 600 },
  invalidPerHour: { window: 3600, limit: 30 },
  /** The application form (design 12.9): generous per address (a shared connection hosts many families), tight per draft. */
  applyIpPerMinute: { window: 60, limit: 600 },
  newDraftsPerHour: { window: 3600, limit: 300 },
  draftSavesPerMinute: { window: 60, limit: 60 },
  submitsPerHour: { window: 3600, limit: 200 },
  /** Files of an application that was sent (requests and confirmations), per application. */
  uploadsPerHour: { window: 3600, limit: 600 },
  humanCheckFailuresPerHour: { window: 3600, limit: 30 },
  /** Signed-in staff intake (the published form read and the submit), per user: never the public form's per-address limit. */
  staffIntakePerMinute: { window: 60, limit: 120 },
} as const;

export type LimitKind = 'ip' | 'token' | 'invalid' | 'apply_ip' | 'new_draft' | 'draft' | 'submit' | 'upload' | 'human_fail' | 'staff_intake';

/** The counter key of a subject: HMAC-SHA256 with the server's key, hex. Without the key a stored key reveals nothing, whatever the address space. */
export const counterKey = (secret: string, kind: LimitKind, subject: string): string => createHmac('sha256', secret).update(`${kind}:${subject}`, 'utf8').digest('hex');

const CONFIG: Record<LimitKind, { window: number; limit: number }> = {
  ip: PUBLIC_LIMITS.ipPerMinute,
  token: PUBLIC_LIMITS.tokenPerMinute,
  invalid: PUBLIC_LIMITS.invalidPerHour,
  apply_ip: PUBLIC_LIMITS.applyIpPerMinute,
  new_draft: PUBLIC_LIMITS.newDraftsPerHour,
  draft: PUBLIC_LIMITS.draftSavesPerMinute,
  submit: PUBLIC_LIMITS.submitsPerHour,
  upload: PUBLIC_LIMITS.uploadsPerHour,
  human_fail: PUBLIC_LIMITS.humanCheckFailuresPerHour,
  staff_intake: PUBLIC_LIMITS.staffIntakePerMinute,
};

/** Counters in `rate_counters`. A key is the keyed HMAC of `ip:<ip>`, `token:<token hash>` or `invalid:<ip>`: never a raw address or token. */
@Injectable()
export class RateLimitService {
  constructor(@Inject(PublicDb) private readonly db: PublicDb, @Inject(PUBLIC_RATE_KEY) private readonly secret: string) {}

  /** Counts one hit; returns 0 while within the limit, else the seconds until the window ends. */
  hit(kind: LimitKind, subject: string): Promise<number> {
    const cfg = CONFIG[kind];
    return this.db.rateHit(counterKey(this.secret, kind, subject), cfg.window, cfg.limit);
  }
}
