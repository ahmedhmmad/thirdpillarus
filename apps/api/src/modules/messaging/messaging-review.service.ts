import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CountryReachSettingsSchema } from '@bms/shared';
import { withTx, type RequestCtx } from '../../platform/tx';
import { PermissionsService } from '../identity/permissions.service';

export const MESSAGING_REVIEW_KINDS = ['template_not_approved', 'sender_missing', 'awaiting_investigation', 'consent_exception', 'budget_warning'] as const;
export type MessagingReviewKind = (typeof MESSAGING_REVIEW_KINDS)[number];
/** Where the action leads. The web maps it to a route, and shows it as text (who can act) when `actionAllowed` is false. */
export type MessagingReviewAction = 'open_messaging_settings' | 'open_messages' | 'open_consent_followup' | 'open_country_settings';

export interface MessagingReviewItem {
  kind: MessagingReviewKind;
  /** Stable within a kind and country (a mapping, a sender slot, a message id, an exception kind, the month). */
  key: string;
  action: MessagingReviewAction;
  /** Whether the caller holds the permission the action needs; when not, the web says who can act. */
  actionAllowed: boolean;
  /** Plain values the web puts into its text; never a phone number, an email or a name. */
  params: Record<string, string | number | boolean | null>;
}

const MAX_MESSAGES = 50;

/**
 * Needs review items for messaging (design 12.5), built from the current state rather than stored: a mapping whose template is not approved,
 * a country sender that is missing or unavailable, messages whose outcome is unknown (households and invitations), open consent follow-up
 * items, and a country that reached its budget warning. They leave the list by themselves when the cause is fixed. `message_problem`
 * (a message that could not go out for one household) is a stored review item and stays in the main queue.
 */
@Injectable()
export class MessagingReviewService {
  constructor(@Inject(PermissionsService) private readonly perms: PermissionsService) {}

  async list(ctx: RequestCtx, countryId: string): Promise<{ items: MessagingReviewItem[]; moreMessages: boolean }> {
    const [canSettings, canCountry, canConsent] = await Promise.all([
      this.perms.can(ctx.userId, countryId, 'messaging_settings'),
      this.perms.can(ctx.userId, countryId, 'country_settings'),
      this.perms.can(ctx.userId, countryId, 'approve_overrides').then(async (a) => a || this.perms.can(ctx.userId, countryId, 'consent_migration')),
    ]);
    return withTx(ctx, async (tx) => {
      const items: MessagingReviewItem[] = [];

      const templates = await sql<{ purpose: string; language: string; content_sid: string; state: string }>`
        select m.purpose, m.language, m.content_sid, coalesce(t.whatsapp_state, 'missing') as state
        from messaging_mappings m left join twilio_templates t on t.content_sid = m.content_sid
        where m.country_id = ${countryId}::uuid and coalesce(t.whatsapp_state, 'missing') <> 'approved'
        order by m.purpose, m.language`.execute(tx);
      for (const t of templates.rows) {
        items.push({ kind: 'template_not_approved', key: `${t.purpose}/${t.language}`, action: 'open_messaging_settings', actionAllowed: canSettings, params: { purpose: t.purpose, language: t.language, state: t.state } });
      }

      const country = (await sql<{ settings: Record<string, unknown>; locked: boolean }>`select settings, locked_at is not null as locked from countries where id = ${countryId}::uuid`.execute(tx)).rows[0];
      const reach = CountryReachSettingsSchema.safeParse(country?.settings ?? {});
      const settings = reach.success ? reach.data : CountryReachSettingsSchema.parse({});

      const senders = (await sql<{ whatsapp_sender_sid: string | null; sms_sender_sid: string | null }>`
        select whatsapp_sender_sid, sms_sender_sid from messaging_country_senders where country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      const states = new Map((await sql<{ sid: string; state: string }>`select sid, state from twilio_senders`.execute(tx)).rows.map((s) => [s.sid, s.state]));
      for (const [channel, sid] of [['whatsapp', senders?.whatsapp_sender_sid ?? null], ['sms', senders?.sms_sender_sid ?? null]] as const) {
        const state = sid ? states.get(sid) ?? 'missing' : null;
        if (sid && state !== 'available') items.push({ kind: 'sender_missing', key: channel, action: 'open_messaging_settings', actionAllowed: canSettings, params: { channel, sender: sid, state } });
      }
      // Sending switched on (the global switch off, the country neither paused nor locked) with no sender for any channel: nothing can go out.
      const globalPaused = (await sql<{ global_paused: boolean }>`select global_paused from messaging_config where id = 1`.execute(tx)).rows[0]?.global_paused !== false;
      if (!globalPaused && !settings.messagingPaused && !country?.locked && !senders?.whatsapp_sender_sid && !senders?.sms_sender_sid) {
        items.push({ kind: 'sender_missing', key: 'none', action: 'open_messaging_settings', actionAllowed: canSettings, params: { channel: 'none', sender: null, state: 'not_set' } });
      }

      const stuck = await sql<{ id: string; channel: string; purpose: string | null; recipient: string; last_error: string | null; total: string }>`
        select o.id, o.channel, o.purpose, case when o.invitation_id is not null then 'invitation' else 'household' end as recipient, o.last_error,
               count(*) over ()::text as total
        from outbox_messages o
        where o.country_id = ${countryId}::uuid and o.status = 'awaiting_investigation'
        order by o.created_at, o.id limit ${MAX_MESSAGES}`.execute(tx);
      for (const m of stuck.rows) {
        items.push({ kind: 'awaiting_investigation', key: m.id, action: 'open_messages', actionAllowed: true, params: { channel: m.channel, purpose: m.purpose, recipient: m.recipient, reason: m.last_error } });
      }

      if (canConsent) {
        const ex = await sql<{ kind: string; n: number }>`
          select kind, count(*)::int as n from consent_exceptions where country_id = ${countryId}::uuid and status = 'open' group by kind order by kind`.execute(tx);
        for (const e of ex.rows) items.push({ kind: 'consent_exception', key: e.kind, action: 'open_consent_followup', actionAllowed: true, params: { exceptionKind: e.kind, count: e.n } });
      }

      if (settings.monthlyBudgetUsd !== null && settings.monthlyBudgetUsd > 0) {
        const used = (await sql<{ micros: string; month: string }>`
          select coalesce(sum(spent_micros + reserved_micros), 0)::text as micros, to_char(date_trunc('month', now() at time zone 'utc'), 'YYYY-MM') as month
          from messaging_budget_months where country_id = ${countryId}::uuid and month = date_trunc('month', now() at time zone 'utc')::date`.execute(tx)).rows[0]!;
        const usedUsd = Number(used.micros) / 1_000_000;
        const percent = Math.floor((usedUsd * 100) / settings.monthlyBudgetUsd);
        if (percent >= settings.warnPercent) {
          items.push({
            kind: 'budget_warning', key: used.month, action: 'open_country_settings', actionAllowed: canCountry,
            params: { usedUsd: Math.round(usedUsd * 100) / 100, budgetUsd: settings.monthlyBudgetUsd, percent, exhausted: usedUsd >= settings.monthlyBudgetUsd },
          });
        }
      }
      return { items, moreMessages: Number(stuck.rows[0]?.total ?? 0) > MAX_MESSAGES };
    });
  }
}
