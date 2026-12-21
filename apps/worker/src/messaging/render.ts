import { sql, type Kysely } from 'kysely';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

/** The only variables a family message may carry (design 5.2): no reason, amount, zakat status or ID number can reach Twilio. */
export const ALLOWED_VARIABLES = ['firstName', 'refCode', 'link', 'orgShortName'] as const;
/** What an outbox row may store (migration 0065): the link is only ever a reference (`linkRef`), resolved by the worker when it sends. */
export const STORED_VARIABLES = ['firstName', 'refCode', 'linkRef', 'orgShortName'] as const;
export type AllowedVariable = (typeof ALLOWED_VARIABLES)[number];
/** A distribution reminder also says when and where (Task 5). Its row stores these internal fields (migration 0076): checked, never sent. */
export const REMINDER_VARIABLES = ['date', 'place'] as const;
export const REMINDER_STORED = ['distributionId', 'recipientId', 'scheduleVersion', 'reminderDate', 'distributionDate', 'locationId'] as const;
export type ReminderVariable = (typeof REMINDER_VARIABLES)[number];

/** The distribution date written out in the row's language, with Latin digits ("20 December 2026", "20 ديسمبر 2026"). */
export function reminderDate(iso: string, language: 'ar' | 'en'): string {
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
}

export const ORG_SHORT_NAME: Record<'ar' | 'en', string> = { ar: 'الركيزة الثالثة', en: 'Third Pillar' };

/** What a test message shows in place of a family's own values. */
export const TEST_VARIABLES = { firstName: 'Test', refCode: 'TEST-0001', link: 'https://example.org/test' } as const;

export type VariablesResult = { ok: true; variables: Record<AllowedVariable, string> & Partial<Record<ReminderVariable, string>> } | { ok: false; variable: string };

/**
 * The values sent to Twilio: exactly the four allowed names. `stored` is the outbox row's own variables (only `linkRef` is ever stored: never a link);
 * a name outside the allowlist is refused here even though the database refuses it at insert too. A value that is not known
 * (a person with no name on file, a message with no link) is sent empty rather than left out, so the template always fills.
 */
export function buildVariables(
  stored: Record<string, unknown>,
  known: { firstName: string | null; refCode: string | null },
  language: 'ar' | 'en',
  /** The link the worker resolved from `linkRef` (empty when the message has none). */
  link = '',
  /** A distribution reminder's date and place: given only for that purpose, which may also store its internal fields. */
  reminder?: Record<ReminderVariable, string>,
): VariablesResult {
  const storable: readonly string[] = reminder ? [...STORED_VARIABLES, ...REMINDER_STORED] : STORED_VARIABLES;
  const outside = Object.keys(stored).find((k) => !storable.includes(k));
  if (outside) return { ok: false, variable: outside };
  return {
    ok: true,
    variables: {
      firstName: known.firstName ?? '',
      refCode: known.refCode ?? '',
      link,
      orgShortName: ORG_SHORT_NAME[language],
      ...(reminder ? { date: reminder.date, place: reminder.place } : {}),
    },
  };
}

export type TemplateChoice =
  | { ok: true; contentSid: string; from: string }
  | { ok: false; reason: 'no_mapping' | 'template_not_approved' };

/**
 * Chooses the Twilio template (the country's mapping for this purpose and language) and the sender (the country's WhatsApp or SMS
 * sender). A missing mapping or sender is `no_mapping`; a WhatsApp template Meta has not approved (or an SMS template Twilio no
 * longer has) is `template_not_approved`. A messaging service is addressed by its SID, any other sender by its address.
 */
export async function chooseTemplate(db: AnyDb, t: { countryId: string; purpose: string; language: 'ar' | 'en'; channel: 'whatsapp' | 'sms' }): Promise<TemplateChoice> {
  const r = (await sql<{ content_sid: string; whatsapp_state: string; sender_sid: string | null; sender_kind: string | null; sender_address: string | null; sender_state: string | null }>`
    select m.content_sid, t.whatsapp_state,
           s.sid as sender_sid, s.kind as sender_kind, s.address as sender_address, s.state as sender_state
    from messaging_mappings m
    join twilio_templates t on t.content_sid = m.content_sid
    left join messaging_country_senders cs on cs.country_id = m.country_id
    left join twilio_senders s on s.sid = case when ${t.channel} = 'whatsapp' then cs.whatsapp_sender_sid else cs.sms_sender_sid end
    where m.country_id = ${t.countryId}::uuid and m.purpose = ${t.purpose} and m.language = ${t.language}`.execute(db)).rows[0];
  if (!r) return { ok: false, reason: 'no_mapping' };
  const usable = t.channel === 'whatsapp' ? r.whatsapp_state === 'approved' : r.whatsapp_state !== 'missing';
  if (!usable) return { ok: false, reason: 'template_not_approved' };
  const from = r.sender_kind === 'messaging_service' ? r.sender_sid : r.sender_address;
  if (!from || r.sender_state !== 'available') return { ok: false, reason: 'no_mapping' };
  return { ok: true, contentSid: r.content_sid, from };
}

/**
 * The sender of a staff free-text reply: the country's sender for the channel, as templates use (inside the 24-hour window WhatsApp takes
 * a free text from it with no template). No sender, or one that is not available, is `no_mapping`.
 */
export async function chooseSender(db: AnyDb, t: { countryId: string; channel: 'whatsapp' | 'sms' }): Promise<{ ok: true; from: string } | { ok: false; reason: 'no_mapping' }> {
  const r = (await sql<{ sid: string; kind: string; address: string | null; state: string }>`
    select s.sid, s.kind, s.address, s.state from messaging_country_senders cs
    join twilio_senders s on s.sid = case when ${t.channel} = 'whatsapp' then cs.whatsapp_sender_sid else cs.sms_sender_sid end
    where cs.country_id = ${t.countryId}::uuid`.execute(db)).rows[0];
  const from = r?.kind === 'messaging_service' ? r.sid : r?.address;
  if (!from || r?.state !== 'available') return { ok: false, reason: 'no_mapping' };
  return { ok: true, from };
}
