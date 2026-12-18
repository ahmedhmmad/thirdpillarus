import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';

export const PUBLIC_DB = Symbol('BMS_PUBLIC_DB');

/** The card, as app.public_digital_id returns it (a public view: see migration 0061). */
export interface PublicCard {
  household: { refCode: string | null; displayName: string; size: number; country: { code: string; nameAr: string; nameEn: string } };
  holder: { name: string; nameAr?: string; nameEn?: string; role: string };
  members?: Array<{ nameAr?: string; nameEn?: string }>;
  programs?: Array<{ nameAr: string; nameEn: string }>;
  beneficiarySince?: string;
  photoKey?: string;
  nextDistributions: Array<{ name: string; date?: string; start?: string; end?: string; location?: { name: string; address: string } }>;
}

/**
 * The anonymous pool. It connects as `app_public`, a role with no table privilege, and this class is the only code that uses it:
 * it calls two definer functions and nothing else (see db/migrations/0061_public_digital_id.sql).
 */
@Injectable()
export class PublicDb implements OnModuleDestroy {
  constructor(@Inject(PUBLIC_DB) private readonly db: Kysely<DB>) {}

  /** The card for a token hash (hex), or null for an unknown, revoked or wrong-kind token. One lookup either way. */
  async card(tokenHashHex: string): Promise<PublicCard | null> {
    const r = await sql<{ r: PublicCard | null }>`select app.public_digital_id(decode(${tokenHashHex}, 'hex')) as r`.execute(this.db);
    return r.rows[0]?.r ?? null;
  }

  /** Counts one hit on a hashed key; 0 while within the limit, else the seconds to wait. */
  async rateHit(keyHex: string, windowSeconds: number, limit: number): Promise<number> {
    const r = await sql<{ r: number }>`select app.public_rate_hit(${keyHex}, ${windowSeconds}::integer, ${limit}::integer) as r`.execute(this.db);
    return Number(r.rows[0]?.r ?? 0);
  }

  async onModuleDestroy(): Promise<void> {
    await this.db.destroy();
  }
}
