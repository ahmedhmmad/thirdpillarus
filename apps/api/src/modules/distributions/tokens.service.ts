import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { HolderRole } from '@bms/shared';
import { ID_NUMBERS, type IdNumbers } from '../../platform/id-number';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DistributionError } from './distributions.errors';

export const TOKEN_PREFIX = 'tp1.';
const ACTIVE_HOUSEHOLD = new Set(['active', 'active_imported']);

export interface CardHolder { personId: string; name: string; role: HolderRole }
export interface IssuedFamily { tokenId: string; token: string; ref: string; issuedAt: string; holder: CardHolder | null }
export interface IssuedDigital { id: string; token: string }
export interface IssuedItem { recipientId: string; householdId: string; token: string }
export interface TokenLookup {
  id: string; countryId: string; householdId: string; kind: string; distributionId: string | null; revokedAt: string | null;
  /** The card's holder; null for a distribution token, and for an old family card of a household with no head. */
  holder: CardHolder | null;
}

/** Who may hold a card: an adult of the household, alive. Spouses need the country setting. */
const HOLDER_ROLE_OF: Readonly<Record<string, HolderRole>> = { head: 'head', spouse: 'spouse' };

/** Family cards, digital IDs and distribution tokens. Only the SHA-256 is stored (a digital ID also keeps a KMS-sealed copy); a plaintext is returned once and never logged. */
@Injectable()
export class TokensService {
  constructor(@Inject(ID_NUMBERS) private readonly ids: IdNumbers) {}

  /** 32 random bytes, base64url, prefix tp1. */
  private mint(): string {
    return TOKEN_PREFIX + randomBytes(32).toString('base64url');
  }

  hash(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  async lookup(tx: Kysely<DB>, token: string): Promise<TokenLookup | null> {
    return this.lookupHash(tx, this.hash(token));
  }

  async lookupHash(tx: Kysely<DB>, tokenHash: string): Promise<TokenLookup | null> {
    const r = (await sql<{ id: string; country_id: string; household_id: string; kind: string; distribution_id: string | null; revoked_at: Date | null; holder_person_id: string | null; holder_role: HolderRole | null; holder_name: string | null }>`
      select i.id, i.country_id, i.household_id, i.kind, i.distribution_id, i.revoked_at, i.holder_person_id, i.holder_role,
             coalesce(p.name_ar, p.name_en, '') as holder_name
      from digital_ids i left join persons p on p.id = i.holder_person_id and p.country_id = i.country_id
      where i.token_hash = decode(${tokenHash}, 'hex')`.execute(tx)).rows[0];
    return r
      ? {
        id: r.id, countryId: r.country_id, householdId: r.household_id, kind: r.kind, distributionId: r.distribution_id,
        revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
        holder: r.holder_person_id && r.holder_role ? { personId: r.holder_person_id, name: r.holder_name ?? '', role: r.holder_role } : null,
      }
      : null;
  }

  private async household(tx: Kysely<DB>, countryId: string | null, id: string): Promise<{ ref: string; status: string; countryId: string }> {
    const h = (await sql<{ ref: string | null; status: string; country_id: string }>`
      select ref_code as ref, status, country_id from households where id = ${id}::uuid ${countryId ? sql`and country_id = ${countryId}::uuid` : sql``} for update`.execute(tx)).rows[0];
    if (!h) {
      throw new NotFoundException({ error: 'household_not_found', message: 'This household is not in this country. Check the link or search for the household again.' });
    }
    return { ref: h.ref ?? id, status: h.status, countryId: h.country_id };
  }

  private async requireActive(tx: Kysely<DB>, householdId: string): Promise<{ ref: string; countryId: string }> {
    const h = await this.household(tx, null, householdId);
    if (!ACTIVE_HOUSEHOLD.has(h.status)) {
      // A family that was never approved has no reference yet: it is named by its head, never by an internal id.
      const name = h.ref !== householdId ? h.ref : (await sql<{ name: string | null }>`select coalesce(name_ar, name_en) as name from persons
        where household_id = ${householdId}::uuid and role_in_household = 'head' order by id::text limit 1`.execute(tx)).rows[0]?.name ?? '';
      throw new DistributionError('household_inactive', `The family ${name} is not active, so it cannot have a card or receive aid. A new family becomes active when a Country Manager or System Admin who did not register it approves its application in Needs review.`, { householdRef: name });
    }
    return h;
  }

  private async spouseCardsOn(tx: Kysely<DB>, countryId: string): Promise<boolean> {
    const r = (await sql<{ on: boolean }>`select coalesce((settings->>'spouseCards')::boolean, false) as on from countries where id = ${countryId}::uuid`.execute(tx)).rows[0];
    return r?.on === true;
  }

  /**
   * The holder of a new card. With no person named: the head chosen as migration 0054 chose it for old cards (lowest id as text,
   * so a reissue retires the backfilled card) (null when the household has none, as old family cards
   * allowed). A named person must be a living head or spouse of the household; a spouse card needs the country setting.
   */
  private async holderOf(tx: Kysely<DB>, countryId: string, householdId: string, ref: string, personId: string | undefined): Promise<CardHolder | null> {
    if (personId === undefined) {
      const p = (await sql<{ id: string; name: string }>`select id, coalesce(name_ar, name_en, '') as name from persons
        where household_id = ${householdId}::uuid and country_id = ${countryId}::uuid and role_in_household = 'head' order by id::text limit 1`.execute(tx)).rows[0];
      return p ? { personId: p.id, name: p.name, role: 'head' } : null;
    }
    const p = (await sql<{ id: string; name: string; role: string; deceased: boolean }>`select id, coalesce(name_ar, name_en, '') as name, role_in_household as role, deceased from persons
      where id = ${personId}::uuid and household_id = ${householdId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    const role = p ? HOLDER_ROLE_OF[p.role] : undefined;
    if (!p || p.deceased || !role) {
      throw new DistributionError('holder_invalid', `The card holder must be the living head of household or spouse of the household ${ref}. Pick one of them.`, { householdRef: ref });
    }
    if (role === 'spouse' && !(await this.spouseCardsOn(tx, countryId))) {
      throw new DistributionError('spouse_cards_off', 'Spouse cards are switched off for this country, so only the head of household can hold a card. A System Admin can switch them on in the country settings.');
    }
    return { personId: p.id, name: p.name, role };
  }

  private async insert(tx: Kysely<DB>, a: {
    id?: string; countryId: string; householdId: string; kind: 'family' | 'distribution' | 'digital'; distributionId: string | null; token: string; holder: CardHolder | null; ciphertext?: Buffer | null;
  }): Promise<{ id: string; issuedAt: string }> {
    const r = (await sql<{ id: string; issued_at: Date }>`
      insert into digital_ids (id, country_id, household_id, kind, distribution_id, token_hash, holder_person_id, holder_role, token_ciphertext)
      values (${a.id ?? randomUUID()}::uuid, ${a.countryId}::uuid, ${a.householdId}::uuid, ${a.kind}, ${a.distributionId}::uuid, decode(${this.hash(a.token)}, 'hex'),
              ${a.holder?.personId ?? null}::uuid, ${a.holder?.role ?? null}, ${a.ciphertext ?? null})
      returning id, issued_at`.execute(tx)).rows[0]!;
    return { id: r.id, issuedAt: r.issued_at.toISOString() };
  }

  /** The holder's older live card of this kind is replaced; another holder's card, and a distribution token, stay valid. */
  private async retire(tx: Kysely<DB>, householdId: string, kind: 'family' | 'digital', holder: CardHolder | null): Promise<void> {
    await sql`update digital_ids set revoked_at = now(), revoked_by = app.setting_uuid('app.user_id'), revoke_reason = 'reissued'
      where household_id = ${householdId}::uuid and kind = ${kind} and revoked_at is null and holder_person_id is not distinct from ${holder?.personId ?? null}::uuid`.execute(tx);
  }

  /** One printed family card for one holder (the head when none is named). The older card of the same holder is revoked. */
  async issueFamily(tx: Kysely<DB>, householdId: string, holderPersonId?: string): Promise<IssuedFamily> {
    const h = await this.requireActive(tx, householdId);
    const holder = await this.holderOf(tx, h.countryId, householdId, h.ref, holderPersonId);
    await this.retire(tx, householdId, 'family', holder);
    const token = this.mint();
    const row = await this.insert(tx, { countryId: h.countryId, householdId, kind: 'family', distributionId: null, token, holder });
    return { tokenId: row.id, token, ref: h.ref, issuedAt: row.issuedAt, holder };
  }

  /** The head's card, and with the country setting `spouseCards` one more for each living spouse. */
  async issueFamilyCards(tx: Kysely<DB>, householdId: string): Promise<IssuedFamily[]> {
    const cards = [await this.issueFamily(tx, householdId)];
    const h = await this.household(tx, null, householdId);
    if (await this.spouseCardsOn(tx, h.countryId)) {
      const spouses = (await sql<{ id: string }>`select id from persons where household_id = ${householdId}::uuid and country_id = ${h.countryId}::uuid
        and role_in_household = 'spouse' and not deceased order by created_at, id`.execute(tx)).rows;
      for (const s of spouses) cards.push(await this.issueFamily(tx, householdId, s.id));
    }
    return cards;
  }

  /** The digital ID of one holder: the token is returned once now, and a sealed copy is kept so a resend can compose the same link. */
  async issueDigital(tx: Kysely<DB>, householdId: string, holderPersonId: string): Promise<IssuedDigital> {
    const h = await this.requireActive(tx, householdId);
    const holder = await this.holderOf(tx, h.countryId, householdId, h.ref, holderPersonId);
    await this.retire(tx, householdId, 'digital', holder);
    const token = this.mint();
    const id = randomUUID();
    const ciphertext = await this.ids.sealSecret(token, `token:digital:${id}`);
    await this.insert(tx, { id, countryId: h.countryId, householdId, kind: 'digital', distributionId: null, token, holder, ciphertext });
    return { id, token };
  }

  private async revokeKind(tx: Kysely<DB>, kinds: string[], householdId: string, holderPersonId: string | undefined, reason: string): Promise<number> {
    const done = await sql`update digital_ids set revoked_at = now(), revoked_by = app.setting_uuid('app.user_id'), revoke_reason = ${reason}
      where household_id = ${householdId}::uuid and kind = any (${kinds}::text[]) and revoked_at is null
        ${holderPersonId === undefined ? sql`` : sql`and holder_person_id = ${holderPersonId}::uuid`}`.execute(tx);
    return Number(done.numAffectedRows ?? 0);
  }

  /** Revokes the live digital ID of one holder, or of every holder when none is named. Returns how many were revoked (none is not an error). */
  revokeDigital(tx: Kysely<DB>, householdId: string, holderPersonId: string | undefined, reason: string): Promise<number> {
    return this.revokeKind(tx, ['digital'], householdId, holderPersonId, reason);
  }

  /** "Lost ID": revokes the live family card of one holder, or of every holder when none is named. Returns how many were revoked. */
  revokeFamily(tx: Kysely<DB>, householdId: string, holderPersonId: string | undefined, reason: string): Promise<number> {
    return this.revokeKind(tx, ['family'], householdId, holderPersonId, reason);
  }

  /**
   * The plaintext of a live digital ID, for a resend or "Copy link" only. Audited in the same transaction; never for a revoked token.
   * `scope` is the caller's authority: the ID must belong to this household and the household's country must be one the staff member
   * works in; anything else answers "not found", the same as a missing ID (it does not say the ID exists elsewhere).
   */
  async revealDigital(tx: Kysely<DB>, id: string, scope: { householdId: string; countryIds: readonly string[] }): Promise<string> {
    const r = (await sql<{ country_id: string; household_id: string; revoked_at: Date | null; token_ciphertext: Buffer | null }>`
      select country_id, household_id, revoked_at, token_ciphertext from digital_ids where id = ${id}::uuid and kind = 'digital'`.execute(tx)).rows[0];
    if (!r || !r.token_ciphertext || r.household_id !== scope.householdId || !scope.countryIds.includes(r.country_id)) {
      throw new NotFoundException({ error: 'digital_id_not_found', message: 'This digital ID was not found, or has no stored link. Issue a new digital ID instead.' });
    }
    if (r.revoked_at) {
      throw new DistributionError('token_revoked', 'This digital ID was revoked, so its link cannot be shown or sent. Issue a new digital ID instead.');
    }
    const token = await this.ids.open(r.token_ciphertext, `token:digital:${id}`);
    await sql`select app.audit_business('digital_id_reveal', null, ${JSON.stringify({ digitalIdId: id, householdId: r.household_id, countryId: r.country_id })}::jsonb)`.execute(tx);
    return token;
  }

  /** HTTP entry: the household must be in the request's country. With a holder named, one card; otherwise the head's and, when the setting is on, each spouse's. */
  async issueForHousehold(ctx: RequestCtx, countryId: string, householdId: string, holderPersonId?: string): Promise<IssuedFamily & { cards: IssuedFamily[] }> {
    return withTx(ctx, async (tx) => {
      await this.household(tx, countryId, householdId);
      const cards = holderPersonId === undefined ? await this.issueFamilyCards(tx, householdId) : [await this.issueFamily(tx, householdId, holderPersonId)];
      return { ...cards[0]!, cards };
    });
  }

  async revokeForHousehold(ctx: RequestCtx, countryId: string, householdId: string, holderPersonId: string | undefined, reason: string): Promise<void> {
    await withTx(ctx, async (tx) => {
      await this.household(tx, countryId, householdId);
      if ((await this.revokeFamily(tx, householdId, holderPersonId, reason)) === 0) {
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
        await this.insert(tx, { countryId, householdId, kind: 'distribution', distributionId, token, holder: null });
        items.push({ recipientId, householdId, token });
      }
      // a phone that finished downloading the distribution holds the old token hashes: it must go online (or download again) to see these
      const downloaded = (await sql<{ ok: boolean }>`select app.distribution_has_offline_package(${distributionId}::uuid) as ok`.execute(tx)).rows[0]!.ok;
      return { items, warnOfflinePhones: downloaded };
    });
  }
}
