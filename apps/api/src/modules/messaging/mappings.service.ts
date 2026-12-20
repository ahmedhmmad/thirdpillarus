import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { MessagingMappingsInput } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { requireMessagingSettings } from './messaging-access';
import { MessagingError } from './messaging.errors';

export interface SenderView { sid: string; kind: string; address: string | null; state: string; lastSeenAt: Date }
/** Approved serves both channels; a template never submitted to WhatsApp serves SMS. */
const templateSavable = (state: string): boolean => state === 'approved' || state === 'not_submitted';
/** Flagged for a country when one of its channels cannot use it: a never-submitted template cannot go by WhatsApp. */
const templateUsable = (state: string, whatsappSenderSid: string | null): boolean => state === 'approved' || (state === 'not_submitted' && whatsappSenderSid === null);

export interface TemplateView { contentSid: string; name: string; language: string; variables: string[]; body: string | null; whatsappState: string; lastSeenAt: Date }
export interface CountryMappingsView {
  countryId: string;
  code: string;
  whatsappSenderSid: string | null;
  smsSenderSid: string | null;
  mappings: Array<{ purpose: string; language: string; contentSid: string }>;
}
/** One thing an admin must look at: a mapping whose template is not approved, or whose country's sender is not available. */
export interface MappingFlag {
  countryId: string;
  /** Null for a sender flag: a sender belongs to the country, not to one purpose. */
  purpose: string | null;
  language: string | null;
  kind: 'template' | 'whatsapp_sender' | 'sms_sender';
  ref: string;
  state: string;
}
export interface MappingsOverview { senders: SenderView[]; templates: TemplateView[]; countries: CountryMappingsView[]; flags: MappingFlag[] }

/** Per-country senders and purpose x language templates. Written only here, by an admin: the sync never touches them. */
@Injectable()
export class MappingsService {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}

  async overview(actor: RequestCtx): Promise<MappingsOverview> {
    await requireMessagingSettings(this.db, actor);
    return withTx(actor, (tx) => this.read(tx, actor.countryIds));
  }

  async save(actor: RequestCtx, input: MessagingMappingsInput): Promise<MappingsOverview> {
    await requireMessagingSettings(this.db, actor);
    if (!actor.countryIds.includes(input.countryId)) throw new MessagingError('mapping_country_unknown', 'That country is not among the countries you are working in.');
    return withTx(actor, async (tx) => {
      const [before, senders, templates] = await Promise.all([
        sql<{ purpose: string; language: string; content_sid: string }>`select purpose, language, content_sid from messaging_mappings where country_id = ${input.countryId}`.execute(tx),
        sql<{ sid: string; kind: string; state: string }>`select sid, kind, state from twilio_senders`.execute(tx),
        sql<{ content_sid: string; whatsapp_state: string }>`select content_sid, whatsapp_state from twilio_templates`.execute(tx),
      ]);
      const cur = (await sql<{ whatsapp_sender_sid: string | null; sms_sender_sid: string | null }>`select whatsapp_sender_sid, sms_sender_sid from messaging_country_senders where country_id = ${input.countryId}`.execute(tx)).rows[0];

      // Only what the admin changes is checked: a mapping already in place stays (flagged) when the template is later rejected,
      // so one bad template does not block every other edit of the country.
      const senderOf = new Map(senders.rows.map((s) => [s.sid, s]));
      const slots = [
        { sid: input.whatsappSenderSid, was: cur?.whatsapp_sender_sid ?? null, kinds: ['whatsapp', 'messaging_service'] },
        { sid: input.smsSenderSid, was: cur?.sms_sender_sid ?? null, kinds: ['sms_number', 'sms_alpha', 'messaging_service'] },
      ];
      for (const { sid, was, kinds } of slots) {
        if (sid === null || sid === was) continue;
        const s = senderOf.get(sid);
        const state = !s ? 'unknown' : s.state !== 'available' ? s.state : !kinds.includes(s.kind) ? 'the wrong kind of sender' : 'available';
        if (state !== 'available') throw new MessagingError('mapping_sender_unusable', `The sender ${sid} cannot be used: ${state}.`, { sender: sid, state });
      }
      const was = new Map(before.rows.map((m) => [`${m.purpose}/${m.language}`, m.content_sid]));
      const stateOf = new Map(templates.rows.map((t) => [t.content_sid, t.whatsapp_state]));
      for (const m of input.mappings) {
        if (was.get(`${m.purpose}/${m.language}`) === m.contentSid) continue;
        const state = stateOf.get(m.contentSid) ?? 'unknown';
        if (!templateSavable(state)) throw new MessagingError('mapping_template_unusable', `The template for ${m.purpose} (${m.language}) is ${state}.`, { purpose: m.purpose, language: m.language, state });
      }

      await sql`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values (${input.countryId}, ${input.whatsappSenderSid}, ${input.smsSenderSid})
        on conflict (country_id) do update set whatsapp_sender_sid = excluded.whatsapp_sender_sid, sms_sender_sid = excluded.sms_sender_sid`.execute(tx);
      // A country with no sender yet takes the ones just chosen (one Twilio number: choose it once). A country's own choice is never overwritten.
      for (const countryId of actor.countryIds) {
        if (countryId === input.countryId) continue;
        await sql`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values (${countryId}::uuid, ${input.whatsappSenderSid}, ${input.smsSenderSid})
          on conflict (country_id) do nothing`.execute(tx);
      }
      // Templates are chosen once for every country (design 5.1: per purpose x language); only the senders are per country.
      for (const countryId of actor.countryIds) {
        await sql`delete from messaging_mappings where country_id = ${countryId}::uuid`.execute(tx);
        for (const m of input.mappings) {
          await sql`insert into messaging_mappings (country_id, purpose, language, content_sid) values (${countryId}::uuid, ${m.purpose}, ${m.language}, ${m.contentSid})`.execute(tx);
        }
      }
      await sql`select app.audit_business('messaging_mappings_saved', null, ${JSON.stringify({
        countryId: input.countryId, whatsappSenderSid: input.whatsappSenderSid, smsSenderSid: input.smsSenderSid, mappings: input.mappings.length,
      })}::jsonb)`.execute(tx);
      return this.read(tx, actor.countryIds);
    });
  }

  private async read(tx: Kysely<DB>, countryIds: string[]): Promise<MappingsOverview> {
    const [senders, templates, countries, maps, cs] = await Promise.all([
      sql<{ sid: string; kind: string; address: string | null; state: string; last_seen_at: Date }>`select sid, kind, address, state, last_seen_at from twilio_senders order by kind, address nulls last, sid`.execute(tx),
      sql<{ content_sid: string; name: string; language: string; variables: string[]; body: string | null; whatsapp_state: string; last_seen_at: Date }>`select content_sid, name, language, variables, body, whatsapp_state, last_seen_at from twilio_templates order by name, language`.execute(tx),
      sql<{ id: string; code: string }>`select id, code from countries where id = any(${countryIds}::uuid[]) order by code`.execute(tx),
      sql<{ country_id: string; purpose: string; language: string; content_sid: string }>`select country_id, purpose, language, content_sid from messaging_mappings order by purpose, language`.execute(tx),
      sql<{ country_id: string; whatsapp_sender_sid: string | null; sms_sender_sid: string | null }>`select country_id, whatsapp_sender_sid, sms_sender_sid from messaging_country_senders`.execute(tx),
    ]);
    const tState = new Map(templates.rows.map((t) => [t.content_sid, t.whatsapp_state]));
    const sState = new Map(senders.rows.map((s) => [s.sid, s.state]));
    const views: CountryMappingsView[] = countries.rows.map((c) => {
      const s = cs.rows.find((r) => r.country_id === c.id);
      return {
        countryId: c.id, code: c.code, whatsappSenderSid: s?.whatsapp_sender_sid ?? null, smsSenderSid: s?.sms_sender_sid ?? null,
        mappings: maps.rows.filter((m) => m.country_id === c.id).map((m) => ({ purpose: m.purpose, language: m.language, contentSid: m.content_sid })),
      };
    });
    const flags: MappingFlag[] = [];
    for (const c of views) {
      // A mapped sender that is not available is flagged once per country, even when the country has no purpose mappings yet.
      for (const [kind, sid] of [['whatsapp_sender', c.whatsappSenderSid], ['sms_sender', c.smsSenderSid]] as const) {
        const st = sid ? sState.get(sid) ?? 'missing' : 'available';
        if (sid && st !== 'available') flags.push({ countryId: c.countryId, purpose: null, language: null, kind, ref: sid, state: st });
      }
      for (const m of c.mappings) {
        const t = tState.get(m.contentSid) ?? 'missing';
        if (!templateUsable(t, c.whatsappSenderSid)) flags.push({ countryId: c.countryId, purpose: m.purpose, language: m.language, kind: 'template', ref: m.contentSid, state: t });
      }
    }
    return {
      senders: senders.rows.map((s) => ({ sid: s.sid, kind: s.kind, address: s.address, state: s.state, lastSeenAt: s.last_seen_at })),
      templates: templates.rows.map((t) => ({ contentSid: t.content_sid, name: t.name, language: t.language, variables: t.variables, body: t.body, whatsappState: t.whatsapp_state, lastSeenAt: t.last_seen_at })),
      countries: views,
      flags,
    };
  }
}
