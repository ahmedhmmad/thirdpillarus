import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import {
  INVITATION_PURPOSES, INVITATION_WORDING_VERSION, MAX_BULK_INVITATIONS, normalizePhone, type InvitationConsentLevel, type InvitationInput, type InvitationRowProblem,
  type InvitationStatus, type Page, type PageQuery, type ResendInvitationInput,
} from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { ID_NUMBERS, type IdNumbers } from '../../platform/id-number';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { TOKEN_PREFIX } from '../distributions/tokens.service';
import { PermissionsService } from '../identity/permissions.service';
import { MESSAGING_BASE_URL } from '../messaging/hooks.service';
import { OutboxService } from '../messaging/outbox.service';
import { InvitationError, type InvitationErrorCode } from './invitations.errors';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** An invitation still waiting for the family: not finished, not closed. */
const LIVE = ['queued', 'sent', 'delivered', 'failed', 'opened', 'started'] as const;

interface CountryRow { id: string; phoneCode: string; applicationsOpen: boolean; familyEmailAllowed: boolean; expiryDays: number }

interface Prepared {
  name: string; phone: string | null; email: string | null; language: 'ar' | 'en'; level: InvitationConsentLevel; channel: 'whatsapp' | 'sms' | 'email';
}

export interface InvitationRow {
  id: string; name: string; phone: string | null; email: string | null; language: 'ar' | 'en'; status: InvitationStatus;
  createdAt: string; expiresAt: string; sentBy: { id: string; name: string } | null; channels: string[]; consentLevel: InvitationConsentLevel | null;
  openedCount: number; lastStep: number | null; cancelReason: string | null; replaced: boolean;
  householdId: string | null; householdRef: string | null;
  /** What became of the message: shown as the detail line of a failed or waiting invitation. */
  message: { status: string; suppressReason: string | null; holdReason: string | null } | null;
  canAct: boolean;
}

export interface RowCheck { row: number; problem: InvitationRowProblem | null; existing?: { byName: string; at: string } }

const mint = (): string => TOKEN_PREFIX + randomBytes(32).toString('base64url');
const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');
const utcText = (d: Date): string => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const PROBLEM_CODE: Record<Exclude<InvitationRowProblem, 'duplicate_row' | 'invitation_exists'>, InvitationErrorCode> = {
  missing_name: 'invitation_missing_name', needs_contact: 'invitation_needs_contact', bad_phone: 'invitation_bad_phone', bad_email: 'invitation_bad_email',
  email_not_allowed: 'invitation_email_not_allowed', already_registered: 'invitation_already_registered', number_stopped: 'invitation_number_stopped',
};
const PROBLEM_TEXT: Record<string, string> = {
  missing_name: 'The invitation needs the person’s name.',
  needs_contact: 'The invitation needs a phone number or an email address.',
  bad_phone: 'The phone number does not look right. Check the digits and the country code.',
  bad_email: 'The email address does not look right.',
  email_not_allowed: 'This country does not allow invitations by email only. Enter a phone number.',
  already_registered: 'This phone number already belongs to a registered family. Search for them in All beneficiaries instead.',
  number_stopped: 'This number replied STOP, so the office cannot message it. Only the family can lift that, by replying START to the message line. Meanwhile invite them by another channel, or ask for another number.',
};

/**
 * Invitations (design 5.4): staff invite a family by WhatsApp or SMS; the link opens the public form with the name and number filled in.
 * The consent the staff member attests to is stored on the invitation and copied to the person when the application arrives (12.7).
 * The token is shown once in the message and kept sealed: only the SHA-256 identifies a link, and "Copy link" opens the sealed copy.
 */
@Injectable()
export class InvitationsService {
  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(ID_NUMBERS) private readonly ids: IdNumbers,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(MESSAGING_BASE_URL) private readonly baseUrl: string,
  ) {}

  // ---- shared steps

  private async country(tx: Kysely<DB>, countryId: string): Promise<CountryRow> {
    const c = (await sql<{ id: string; phone_code: string; settings: Record<string, unknown> }>`select id, phone_code, settings from countries where id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!c) throw new InvitationError('invitation_not_found', 'This country was not found.');
    const days = Number(c.settings.invitationExpiryDays);
    return {
      id: c.id, phoneCode: c.phone_code, applicationsOpen: c.settings.applicationsOpen === true, familyEmailAllowed: c.settings.familyEmailAllowed === true,
      expiryDays: Number.isInteger(days) && days >= 1 && days <= 365 ? days : 30,
    };
  }

  /** The row as the staff typed it, or why it cannot be sent. */
  private prepare(row: Pick<InvitationInput, 'name' | 'phone' | 'email' | 'language' | 'consentLevel' | 'channel'>, c: CountryRow): Prepared | { problem: Exclude<InvitationRowProblem, 'duplicate_row' | 'invitation_exists' | 'already_registered'> } {
    const name = row.name.trim().replace(/\s+/g, ' ');
    if (!name) return { problem: 'missing_name' };
    const rawPhone = row.phone?.trim() ?? '';
    const rawEmail = row.email?.trim() ?? '';
    if (!rawPhone && !rawEmail) return { problem: 'needs_contact' };
    let phone: string | null = null;
    if (rawPhone) {
      phone = normalizePhone(rawPhone, c.phoneCode);
      if (!phone) return { problem: 'bad_phone' };
    }
    let email: string | null = null;
    if (rawEmail) {
      if (!EMAIL.test(rawEmail) || rawEmail.length > 320) return { problem: 'bad_email' };
      if (c.familyEmailAllowed) email = rawEmail.toLowerCase();
      else if (!phone) return { problem: 'email_not_allowed' };
    }
    return { name, phone, email, language: row.language, level: row.consentLevel, channel: phone ? row.channel ?? 'whatsapp' : 'email' };
  }

  /** The live invitation to the same phone or email, if any: who sent it and when. */
  private async liveClash(tx: Kysely<DB>, countryId: string, phone: string | null, email: string | null, exceptId?: string): Promise<{ byName: string; at: string } | null> {
    const r = (await sql<{ name: string | null; created_at: Date }>`
      select coalesce(u.name_en, u.name_ar) as name, i.created_at
      from invitations i
      left join users u on u.id = i.sent_by
      left join phone_numbers n on n.id = i.phone_number_id
      where i.country_id = ${countryId}::uuid and i.status = any (${sql.val([...LIVE])}::text[]) and i.expires_at > now()
        and (${exceptId ?? null}::uuid is null or i.id <> ${exceptId ?? null}::uuid)
        and ((${phone}::text is not null and n.e164 = ${phone}) or (${email}::text is not null and i.email = ${email}::citext))
      order by i.created_at desc limit 1`.execute(tx)).rows[0];
    return r ? { byName: r.name ?? '—', at: utcText(r.created_at) } : null;
  }

  /** The channel an invitation to this phone goes out on (a phone-and-email row is sent on WhatsApp unless chosen otherwise). */
  private phoneChannel(p: Prepared): 'whatsapp' | 'sms' {
    return p.channel === 'sms' ? 'sms' : 'whatsapp';
  }

  /** Has the family replied STOP on this number and channel, with no START since? A STOP is never overridden by an invitation (design 12.6, 12.7). */
  private async numberStopped(tx: Kysely<DB>, phone: string, channel: 'whatsapp' | 'sms'): Promise<boolean> {
    const r = await sql<{ s: boolean | null }>`select app.messaging_number_stopped((select id from phone_numbers where e164 = ${phone}), ${channel}) as s`.execute(tx);
    return r.rows[0]?.s === true;
  }

  private stoppedError(): InvitationError {
    return new InvitationError('invitation_number_stopped', PROBLEM_TEXT.number_stopped!);
  }

  private async registered(tx: Kysely<DB>, countryId: string, phones: string[]): Promise<Set<string>> {
    if (phones.length === 0) return new Set();
    const r = await sql<{ e164: string }>`
      select distinct n.e164 from phone_numbers n
      join person_contacts c on c.phone_number_id = n.id
      join persons p on p.id = c.person_id
      where n.e164 = any (${sql.val(phones)}::text[]) and p.country_id = ${countryId}::uuid`.execute(tx);
    return new Set(r.rows.map((x) => x.e164));
  }

  private consentChannels(p: Prepared, c: CountryRow): string[] {
    const out: string[] = [];
    if (p.phone) out.push(p.channel === 'email' ? 'whatsapp' : p.channel);
    if (p.email && c.familyEmailAllowed) out.push('email');
    return out;
  }

  /** Writes the invitation, its consent and its message in the caller's transaction. */
  private async insert(
    tx: Kysely<DB>, c: CountryRow, p: Prepared,
    opts: { consent?: { purposes: string[]; channels: string[]; source: string; wording: string; by: string | null; at: Date } } = {},
  ): Promise<{ id: string; token: string }> {
    const id = randomUUID();
    const token = mint();
    const sealed = await this.ids.sealSecret(token, `token:invitation:${id}`);
    let phoneId: string | null = null;
    if (p.phone) {
      await sql`insert into phone_numbers (e164) values (${p.phone}) on conflict (e164) do nothing`.execute(tx);
      phoneId = (await sql<{ id: string }>`select id from phone_numbers where e164 = ${p.phone}`.execute(tx)).rows[0]!.id;
    }
    await sql`
      insert into invitations (id, country_id, name, phone_number_id, email, language, token_hash, token_ciphertext, expires_at)
      values (${id}::uuid, ${c.id}::uuid, ${p.name}, ${phoneId}::uuid, ${p.email}::citext, ${p.language}, decode(${hashOf(token)}, 'hex'), ${sealed},
              now() + (${c.expiryDays}::int * interval '1 day'))`.execute(tx);
    const k = opts.consent ?? {
      purposes: [...INVITATION_PURPOSES[p.level]], channels: this.consentChannels(p, c), source: p.level === 'full' ? 'invitation_full' : 'invitation_only',
      wording: INVITATION_WORDING_VERSION, by: null, at: new Date(),
    };
    await sql`
      insert into invitation_consents (invitation_id, purposes, channels, source, wording_version, recorded_by, recorded_at)
      values (${id}::uuid, ${sql.val(k.purposes)}::text[], ${sql.val(k.channels)}::text[], ${k.source}, ${k.wording},
              coalesce(${k.by}::uuid, app.setting_uuid('app.user_id')), ${k.at}::timestamptz)`.execute(tx);
    const email = p.email ? await this.outbox.queueInvitationEmail(tx, { invitationId: id, idempotencyKey: `invitation:${id}:email` }) : null;
    // with no phone and no email to send, the phone row says why nothing went out
    if (p.phone || !email) await this.outbox.queueInvitationMessage(tx, { invitationId: id, idempotencyKey: `invitation:${id}` });
    return { id, token };
  }

  private linkOf(token: string): string {
    return `${this.baseUrl.replace(/\/+$/, '')}/apply/i#${token}`;
  }

  private async statusOf(tx: Kysely<DB>, id: string): Promise<InvitationStatus> {
    return (await sql<{ status: InvitationStatus }>`select status from invitations where id = ${id}::uuid`.execute(tx)).rows[0]!.status;
  }

  /** Intake Only (no `beneficiaries` in the country) sees and acts on their own invitations only. */
  private async ownOnly(ctx: RequestCtx, countryId: string): Promise<boolean> {
    const wide = await new PermissionsService(this.db).countriesWith(ctx.userId, 'beneficiaries');
    return !wide.includes(countryId);
  }

  private async refusal(tx: Kysely<DB>, c: CountryRow, p: Prepared, exceptId?: string): Promise<InvitationError | null> {
    if (p.phone && (await this.registered(tx, c.id, [p.phone])).has(p.phone)) return new InvitationError('invitation_already_registered', PROBLEM_TEXT.already_registered!);
    if (p.phone && (await this.numberStopped(tx, p.phone, this.phoneChannel(p)))) return this.stoppedError();
    const clash = await this.liveClash(tx, c.id, p.phone, p.email, exceptId);
    if (clash) return new InvitationError('invitation_exists', `An invitation to this person is still open: sent by ${clash.byName} at ${clash.at}. Resend it instead of inviting again.`, clash);
    return null;
  }

  // ---- create

  /** One invitation. Refused when applications are off, the row is not usable, the number is registered, or a live invitation to it exists. */
  async create(ctx: RequestCtx, countryId: string, input: InvitationInput): Promise<{ id: string; status: InvitationStatus }> {
    return withTx(ctx, async (tx) => {
      const c = await this.country(tx, countryId);
      if (!c.applicationsOpen) throw new InvitationError('applications_off', 'Applications are switched off for this country, so invitations cannot be sent. A System Admin can switch them on in the country settings.');
      const p = this.prepare(input, c);
      if ('problem' in p) throw new InvitationError(PROBLEM_CODE[p.problem], PROBLEM_TEXT[p.problem]!);
      const refused = await this.refusal(tx, c, p);
      if (refused) throw refused;
      const { id } = await this.insert(tx, c, p);
      return { id, status: await this.statusOf(tx, id) };
    });
  }

  /** What would happen to each row of a batch, without writing anything (the page's validation column). */
  async check(ctx: RequestCtx, countryId: string, rows: InvitationInput[]): Promise<RowCheck[]> {
    return withTx(ctx, (tx) => this.checkRows(tx, countryId, rows).then((r) => r.checks));
  }

  private async checkRows(tx: Kysely<DB>, countryId: string, rows: InvitationInput[]): Promise<{ checks: RowCheck[]; ready: Array<{ at: number; p: Prepared }>; c: CountryRow }> {
    const c = await this.country(tx, countryId);
    const prepared = rows.map((r) => this.prepare(r, c));
    const registered = await this.registered(tx, countryId, prepared.flatMap((p) => ('problem' in p || !p.phone ? [] : [p.phone])));
    const seen = new Set<string>();
    const checks: RowCheck[] = [];
    const ready: Array<{ at: number; p: Prepared }> = [];
    for (const [i, p] of prepared.entries()) {
      const row = i + 1;
      if ('problem' in p) { checks.push({ row, problem: p.problem }); continue; }
      const keys = [p.phone ? `p:${p.phone}` : '', p.email ? `e:${p.email}` : ''].filter(Boolean);
      if (keys.some((k) => seen.has(k))) { checks.push({ row, problem: 'duplicate_row' }); continue; }
      if (p.phone && registered.has(p.phone)) { checks.push({ row, problem: 'already_registered' }); continue; }
      if (p.phone && (await this.numberStopped(tx, p.phone, this.phoneChannel(p)))) { checks.push({ row, problem: 'number_stopped' }); continue; }
      const clash = await this.liveClash(tx, countryId, p.phone, p.email);
      if (clash) { checks.push({ row, problem: 'invitation_exists', existing: clash }); continue; }
      for (const k of keys) seen.add(k);
      checks.push({ row, problem: null });
      ready.push({ at: i, p });
    }
    return { checks, ready, c };
  }

  /**
   * Up to 200 rows. Every usable row becomes an invitation and a queued message (the sending engine applies the hourly cap, the budget and any
   * pause, so a large batch goes out over time); the others come back refused with their reason. Nothing is half-written: one transaction.
   */
  async bulk(ctx: RequestCtx, countryId: string, rows: InvitationInput[], batchId: string): Promise<{ accepted: number; refused: Array<{ row: number; reason: InvitationRowProblem }>; batchId: string }> {
    if (rows.length > MAX_BULK_INVITATIONS) {
      throw new InvitationError('too_many_rows', `A batch holds at most ${MAX_BULK_INVITATIONS} invitations, and this one has ${rows.length}. Split it into smaller lists.`, { max: MAX_BULK_INVITATIONS });
    }
    return withTx(ctx, async (tx) => {
      const probe = await this.country(tx, countryId);
      if (!probe.applicationsOpen) throw new InvitationError('applications_off', 'Applications are switched off for this country, so invitations cannot be sent. A System Admin can switch them on in the country settings.');
      const { checks, ready, c } = await this.checkRows(tx, countryId, rows);
      for (const r of ready) await this.insert(tx, c, r.p);
      const refused = checks.filter((x) => x.problem !== null).map((x) => ({ row: x.row, reason: x.problem! }));
      await sql`select app.audit_business('invitations_bulk', null, ${JSON.stringify({ batchId, countryId, accepted: ready.length, refused: refused.length })}::jsonb)`.execute(tx);
      return { accepted: ready.length, refused, batchId };
    });
  }

  // ---- list

  async list(ctx: RequestCtx, countryId: string, f: { status?: InvitationStatus; q?: string }, q: PageQuery): Promise<Page<InvitationRow>> {
    const own = await this.ownOnly(ctx, countryId);
    const after = decodeKeyCursor(q.cursor, 1);
    const conds: RawBuilder<unknown>[] = [sql`i.country_id = ${countryId}::uuid`];
    if (own) conds.push(sql`i.sent_by = ${ctx.userId}::uuid`);
    if (f.status) conds.push(sql`${EFFECTIVE} = ${f.status}`);
    const term = f.q?.trim();
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      conds.push(sql`(i.name ilike ${like} or n.e164 like ${like} or i.email::text ilike ${like})`);
    }
    if (after) conds.push(sql`(i.created_at, i.id) < (${after.values[0]}::timestamptz, ${after.id}::uuid)`);
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`${SELECT} where ${sql.join(conds, sql` and `)} order by i.created_at desc, i.id desc limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toKeyPage(rows, q, (r) => [r.created_key]);
      return { items: page.items.map(toRow), nextCursor: page.nextCursor };
    });
  }

  /** How many invitations are in each status (the filter pills). */
  async counts(ctx: RequestCtx, countryId: string): Promise<Record<string, number>> {
    const own = await this.ownOnly(ctx, countryId);
    return withTx(ctx, async (tx) => {
      const r = await sql<{ status: string; n: string }>`
        select ${EFFECTIVE} as status, count(*)::text as n from invitations i
        where i.country_id = ${countryId}::uuid ${own ? sql`and i.sent_by = ${ctx.userId}::uuid` : sql``} group by 1`.execute(tx);
      return Object.fromEntries(r.rows.map((x) => [x.status, Number(x.n)]));
    });
  }

  private async load(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, id: string): Promise<Raw & { token_ciphertext: Buffer | null; draft_id: string | null; phone_number_id: string | null }> {
    const own = await this.ownOnly(ctx, countryId);
    const r = (await sql<Raw & { token_ciphertext: Buffer | null; draft_id: string | null; phone_number_id: string | null }>`
      ${SELECT_FOR_ACTION} where i.id = ${id}::uuid and i.country_id = ${countryId}::uuid ${own ? sql`and i.sent_by = ${ctx.userId}::uuid` : sql``} for update of i`.execute(tx)).rows[0];
    if (!r) throw new InvitationError('invitation_not_found', 'This invitation was not found in this country. Reload the list.');
    return r;
  }

  // ---- actions

  /**
   * A new link with a fresh expiry; the old link stops at once ("replaced") and stays in the history. The family's draft carries over to the
   * new link when the phone and the email are unchanged; a new contact point starts clean and records the consent again, now.
   */
  async resend(ctx: RequestCtx, countryId: string, id: string, changes: ResendInvitationInput = {}): Promise<{ id: string; status: InvitationStatus }> {
    return withTx(ctx, async (tx) => {
      const old = await this.load(tx, ctx, countryId, id);
      if (old.status === 'submitted') throw new InvitationError('invitation_submitted', 'This family already sent an application, so there is nothing to resend.');
      if (old.status === 'cancelled') throw new InvitationError('invitation_cancelled', 'This invitation was cancelled. Invite the person again instead.');
      const c = await this.country(tx, countryId);
      if (!c.applicationsOpen) throw new InvitationError('applications_off', 'Applications are switched off for this country, so invitations cannot be sent. A System Admin can switch them on in the country settings.');

      const oldPhone = old.e164 ?? '';
      const p = this.prepare({
        name: old.name, language: old.language, channel: old.channel_hint ?? undefined, consentLevel: old.source === 'invitation_only' ? 'invitation_only' : 'full',
        phone: changes.phone !== undefined ? changes.phone : oldPhone, email: changes.email !== undefined ? changes.email : old.email ?? '',
      }, c);
      if ('problem' in p) throw new InvitationError(PROBLEM_CODE[p.problem], PROBLEM_TEXT[p.problem]!);
      const changed = p.phone !== (old.e164 ?? null) || p.email !== (old.email?.toLowerCase() ?? null);
      if (changed && p.phone && p.phone !== old.e164 && (await this.registered(tx, c.id, [p.phone])).has(p.phone)) {
        throw new InvitationError('invitation_already_registered', PROBLEM_TEXT.already_registered!);
      }
      if (p.phone && (await this.numberStopped(tx, p.phone, this.phoneChannel(p)))) throw this.stoppedError();
      const clash = await this.liveClash(tx, c.id, p.phone, p.email, id);
      if (clash) throw new InvitationError('invitation_exists', `An invitation to this person is still open: sent by ${clash.byName} at ${clash.at}. Resend that one instead.`, clash);

      let consent: { purposes: string[]; channels: string[]; source: string; wording: string; by: string | null; at: Date } | undefined;
      if (changed) {
        p.level = changes.consentLevel ?? p.level;
      } else {
        const k = (await sql<{ purposes: string[]; channels: string[]; source: string; wording_version: string; recorded_by: string | null; recorded_at: Date }>`
          select purposes, channels, source, wording_version, recorded_by, recorded_at from invitation_consents where invitation_id = ${id}::uuid`.execute(tx)).rows[0];
        if (k) consent = { purposes: k.purposes, channels: k.channels, source: k.source, wording: k.wording_version, by: k.recorded_by, at: k.recorded_at };
      }
      const fresh = await this.insert(tx, c, p, consent ? { consent } : {});
      const carry = !changed && old.draft_id !== null;
      await sql`update invitations set status = 'cancelled', cancel_reason = 'replaced', replaced_by = ${fresh.id}::uuid ${carry ? sql`, draft_id = null` : sql``}
        where id = ${id}::uuid`.execute(tx);
      if (carry) await sql`update invitations set draft_id = ${old.draft_id}::uuid where id = ${fresh.id}::uuid`.execute(tx);
      return { id: fresh.id, status: await this.statusOf(tx, fresh.id) };
    });
  }

  async cancel(ctx: RequestCtx, countryId: string, id: string, reason: string): Promise<void> {
    await withTx(ctx, async (tx) => {
      const inv = await this.load(tx, ctx, countryId, id);
      if (inv.status === 'submitted') throw new InvitationError('invitation_submitted', 'This family already sent an application, so the invitation cannot be cancelled.');
      if (inv.status === 'cancelled') throw new InvitationError('invitation_cancelled', 'This invitation was already cancelled.');
      await sql`update invitations set status = 'cancelled', cancel_reason = ${reason.trim()} where id = ${id}::uuid`.execute(tx);
    });
  }

  /** The link, while it is valid: the sealed token is opened in the API only, and every reveal is audited. */
  async copyLink(ctx: RequestCtx, countryId: string, id: string): Promise<{ link: string; expiresAt: string }> {
    return withTx(ctx, async (tx) => {
      const inv = await this.load(tx, ctx, countryId, id);
      const closed = !(LIVE as readonly string[]).includes(inv.status) || inv.expires_at.getTime() <= Date.now();
      if (closed || !inv.token_ciphertext) throw new InvitationError('invitation_link_closed', 'This link is no longer valid (expired, cancelled or already used). Send a new link instead.');
      const token = await this.ids.open(inv.token_ciphertext, `token:invitation:${id}`);
      await sql`select app.audit_business('invitation_reveal', null, ${JSON.stringify({ invitationId: id, countryId })}::jsonb)`.execute(tx);
      return { link: this.linkOf(token), expiresAt: inv.expires_at.toISOString() };
    });
  }
}

// ---- reads

/** `expired` once the date has passed, before the worker's sweep gets to the row. */
const EFFECTIVE = sql`(case when i.status = any (array['queued', 'sent', 'delivered', 'failed', 'opened', 'started']) and i.expires_at <= now() then 'expired' else i.status end)`;

interface Raw {
  id: string; name: string; e164: string | null; email: string | null; language: 'ar' | 'en'; status: InvitationStatus; created_at: Date; expires_at: Date;
  sent_by: string | null; sent_by_name: string | null; channels: string[] | null; source: string | null; opened_count: number; last_step: number | null;
  cancel_reason: string | null; replaced_by: string | null; household_id: string | null; ref_code: string | null;
  msg_status: string | null; suppress_reason: string | null; hold_reason: string | null; created_key: string;
  /** Channel the invitation was sent on (first phone channel of its consent), for a resend. */
  channel_hint: 'whatsapp' | 'sms' | null;
}

const COLUMNS = sql`i.id, i.name, n.e164, i.email::text as email, i.language, ${EFFECTIVE} as status, i.created_at, i.expires_at, i.sent_by,
  coalesce(u.name_en, u.name_ar) as sent_by_name, c.channels, c.source, i.opened_count, i.last_step, i.cancel_reason, i.replaced_by,
  i.household_ids[1] as household_id, h.ref_code, o.status as msg_status, o.suppress_reason, o.hold_reason,
  (select ch from unnest(c.channels) ch where ch in ('whatsapp', 'sms') limit 1) as channel_hint,
  to_char(i.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_key`;
const FROM = sql`from invitations i
  left join phone_numbers n on n.id = i.phone_number_id
  left join users u on u.id = i.sent_by
  left join invitation_consents c on c.invitation_id = i.id
  left join households h on h.id = i.household_ids[1] and h.country_id = i.country_id
  left join lateral (select m.status, m.suppress_reason, m.hold_reason from outbox_messages m where m.invitation_id = i.id order by m.created_at desc, m.id desc limit 1) o on true`;
const SELECT = sql`select ${COLUMNS} ${FROM}`;
const SELECT_FOR_ACTION = sql`select ${COLUMNS}, i.token_ciphertext, i.draft_id, i.phone_number_id ${FROM}`;

function toRow(r: Raw): InvitationRow {
  return {
    id: r.id, name: r.name, phone: r.e164, email: r.email, language: r.language, status: r.status, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(),
    sentBy: r.sent_by ? { id: r.sent_by, name: r.sent_by_name ?? '' } : null, channels: r.channels ?? [],
    consentLevel: r.source === 'invitation_full' ? 'full' : r.source === 'invitation_only' ? 'invitation_only' : null,
    openedCount: r.opened_count, lastStep: r.last_step, cancelReason: r.cancel_reason, replaced: r.replaced_by !== null,
    householdId: r.household_id, householdRef: r.ref_code,
    message: r.msg_status ? { status: r.msg_status, suppressReason: r.suppress_reason, holdReason: r.hold_reason } : null,
    canAct: !['submitted', 'cancelled'].includes(r.status),
  };
}
