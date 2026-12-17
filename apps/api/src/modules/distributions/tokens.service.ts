import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DistributionError } from './distributions.errors';

export const TOKEN_PREFIX = 'tp1.';
const ACTIVE_HOUSEHOLD = new Set(['active', 'active_imported']);

export interface IssuedFamily { tokenId: string; token: string; ref: string; issuedAt: string }
export interface IssuedItem { recipientId: string; householdId: string; token: string }
export interface TokenLookup { id: string; countryId: string; householdId: string; kind: string; distributionId: string | null; revokedAt: string | null }

/** Family cards and distribution tokens. Only the SHA-256 is stored; the plaintext is returned once and never logged. */
@Injectable()
export class TokensService {
  /** 32 random bytes, base64url, prefix tp1. */
  private mint(): string {
    return TOKEN_PREFIX + randomBytes(32).toString('base64url');
  }

  hash(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  async lookup(tx: Kysely<DB>, token: string): Promise<TokenLookup | null> {
    const r = (await sql<{ id: string; country_id: string; household_id: string; kind: string; distribution_id: string | null; revoked_at: Date | null }>`
      select id, country_id, household_id, kind, distribution_id, revoked_at from digital_ids
      where token_hash = decode(${this.hash(token)}, 'hex')`.execute(tx)).rows[0];
    return r
      ? { id: r.id, countryId: r.country_id, householdId: r.household_id, kind: r.kind, distributionId: r.distribution_id, revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null }
      : null;
  }

  private async household(tx: Kysely<DB>, countryId: string, id: string): Promise<{ ref: string; status: string }> {
    const h = (await sql<{ ref: string | null; status: string }>`
      select ref_code as ref, status from households where id = ${id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
    if (!h) {
      throw new NotFoundException({ error: 'household_not_found', message: 'This household is not in this country. Check the link or search for the household again.' });
    }
    return { ref: h.ref ?? id, status: h.status };
  }

  private async insert(tx: Kysely<DB>, countryId: string, householdId: string, kind: 'family' | 'distribution', distributionId: string | null, token: string): Promise<{ id: string; issuedAt: string }> {
    const r = (await sql<{ id: string; issued_at: Date }>`
      insert into digital_ids (country_id, household_id, kind, distribution_id, token_hash)
      values (${countryId}::uuid, ${householdId}::uuid, ${kind}, ${distributionId}::uuid, decode(${this.hash(token)}, 'hex'))
      returning id, issued_at`.execute(tx)).rows[0]!;
    return { id: r.id, issuedAt: r.issued_at.toISOString() };
  }

  async issueFamily(ctx: RequestCtx, countryId: string, householdId: string): Promise<IssuedFamily> {
    return withTx(ctx, async (tx) => {
      const h = await this.household(tx, countryId, householdId);
      if (!ACTIVE_HOUSEHOLD.has(h.status)) {
        throw new DistributionError('household_inactive', `The household ${h.ref} is not active, so it cannot have a card. Activate the record first.`, { householdRef: h.ref });
      }
      // only the older family card; a distribution token of the household stays valid
      await sql`update digital_ids set revoked_at = now(), revoked_by = ${ctx.userId}::uuid, revoke_reason = 'reissued'
        where household_id = ${householdId}::uuid and kind = 'family' and revoked_at is null`.execute(tx);
      const token = this.mint();
      const row = await this.insert(tx, countryId, householdId, 'family', null, token);
      return { tokenId: row.id, token, ref: h.ref, issuedAt: row.issuedAt };
    });
  }

  /** "Lost ID": revokes the live family card; a household without a live card changes nothing (no error). */
  async revokeFamily(ctx: RequestCtx, countryId: string, householdId: string, reason: string): Promise<void> {
    await withTx(ctx, async (tx) => {
      await this.household(tx, countryId, householdId);
      const done = await sql`update digital_ids set revoked_at = now(), revoked_by = ${ctx.userId}::uuid, revoke_reason = ${reason}
        where household_id = ${householdId}::uuid and kind = 'family' and revoked_at is null`.execute(tx);
      if (!done.numAffectedRows) {
        throw new NotFoundException({ error: 'family_token_not_found', message: 'This household has no active family card to revoke. If the card was lost, issue a new one instead.' });
      }
    });
  }

  async issueForDistribution(ctx: RequestCtx, countryId: string, distributionId: string, recipientIds?: string[]): Promise<{ items: IssuedItem[]; warnOfflinePhones: boolean }> {
    return withTx(ctx, async (tx) => {
      const d = (await sql<{ status: string; ref: string }>`
        select status, ref_code as ref from distributions where id = ${distributionId}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
      if (!d) throw new NotFoundException({ error: 'distribution_not_found', message: 'This distribution is not in this country. Reload the list and open it again.' });
      if (d.status === 'cancelled') {
        throw new DistributionError('distribution_cancelled', 'This distribution was cancelled, so it cannot be changed. Create a new distribution instead.');
      }
      if (d.status === 'closed') {
        throw new DistributionError('token_reissue_closed', `The distribution ${d.ref} is closed, so no new tokens can be issued. Ask a Country Manager to reopen it first.`, { distributionRef: d.ref });
      }
      const ids = recipientIds ? [...new Set(recipientIds)] : null;
      const rows = (await sql<{ id: string; household_id: string }>`
        select id, household_id from distribution_recipients
        where distribution_id = ${distributionId}::uuid and status <> 'removed'
          ${ids ? sql`and id = any (${ids}::uuid[])` : sql``}
        order by added_at, id`.execute(tx)).rows;
      if (ids && rows.length !== ids.length) {
        throw new NotFoundException({ error: 'recipient_not_found', message: 'A recipient in the request is not on this distribution. Reload the list; they may have been removed.' });
      }
      // one token per household: a person distribution may list several children of one household
      const byHousehold = new Map<string, string>();
      for (const r of rows) if (!byHousehold.has(r.household_id)) byHousehold.set(r.household_id, r.id);
      const hh = [...byHousehold.keys()];
      if (hh.length > 0) {
        await sql`update digital_ids set revoked_at = now(), revoked_by = ${ctx.userId}::uuid, revoke_reason = 'reissued'
          where distribution_id = ${distributionId}::uuid and kind = 'distribution' and revoked_at is null
            and household_id = any (${hh}::uuid[])`.execute(tx);
      }
      const items: IssuedItem[] = [];
      for (const [householdId, recipientId] of byHousehold) {
        const token = this.mint();
        await this.insert(tx, countryId, householdId, 'distribution', distributionId, token);
        items.push({ recipientId, householdId, token });
      }
      // a phone that finished downloading the distribution holds the old token hashes: it must go online (or download again) to see these
      const downloaded = (await sql<{ ok: boolean }>`select app.distribution_has_offline_package(${distributionId}::uuid) as ok`.execute(tx)).rows[0]!.ok;
      return { items, warnOfflinePhones: downloaded };
    });
  }
}
