import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  CountryReachSettingsSchema, familyEmailOn, MESSAGE_PURPOSES, purposeDefaultEnabled, purposeDefaultTiming, purposeTimings,
  type MessagePurpose, type MessageTypeSetting, type MessageTypeSettingInput, type ReminderRepeat, type TypeTiming,
} from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { requireMessagingSettings } from './messaging-access';
import { MessagingError } from './messaging.errors';

export type MessageTypeView = MessageTypeSetting & { templateMapped: boolean; byEmail: boolean };

/** The message types panel (call 1): one row per purpose and country, the code defaults for a purpose the country never saved. */
@Injectable()
export class TypeSettingsService {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}

  async list(actor: RequestCtx, countryId: string): Promise<MessageTypeView[]> {
    await this.check(actor, countryId);
    return withTx(actor, (tx) => this.read(tx, countryId));
  }

  async save(actor: RequestCtx, input: MessageTypeSettingInput): Promise<MessageTypeView[]> {
    await this.check(actor, input.countryId);
    const allowed = purposeTimings(input.purpose);
    if (!allowed.includes(input.timing)) throw new MessagingError('timing_not_allowed', `${input.purpose} can be sent: ${allowed.join(', ')}.`, { allowed });
    if (input.repeat !== undefined && input.purpose !== 'distribution_reminder') throw new MessagingError('repeat_not_allowed', 'Only the distribution reminder can repeat.');
    return withTx(actor, async (tx) => {
      if (input.enabled && !(await this.mapped(tx, input.countryId)).has(input.purpose) && !(await this.emails(tx, input.countryId))(input.purpose)) {
        throw new MessagingError('template_not_mapped', `Map a template for ${input.purpose}, or allow email to families and approve its wording in the country settings, before switching it on.`, { purpose: input.purpose });
      }
      const repeat = input.repeat ?? 'none';
      await sql`insert into messaging_type_settings (country_id, purpose, enabled, timing, repeat)
        values (${input.countryId}::uuid, ${input.purpose}, ${input.enabled}, ${input.timing}, ${repeat})
        on conflict (country_id, purpose) do update set enabled = excluded.enabled, timing = excluded.timing, repeat = excluded.repeat`.execute(tx);
      await sql`select app.audit_business('messaging_type_changed', null, ${JSON.stringify({
        countryId: input.countryId, purpose: input.purpose, enabled: input.enabled, timing: input.timing, repeat,
      })}::jsonb)`.execute(tx);
      return this.read(tx, input.countryId);
    });
  }

  private async check(actor: RequestCtx, countryId: string): Promise<void> {
    await requireMessagingSettings(this.db, actor);
    if (!actor.countryIds.includes(countryId)) throw new MessagingError('mapping_country_unknown', 'That country is not among the countries you are working in.');
  }

  /** "Mapped": the country has a template for the purpose in any language. */
  private async mapped(tx: Kysely<DB>, countryId: string): Promise<Set<string>> {
    const rows = (await sql<{ purpose: string }>`select distinct purpose from messaging_mappings where country_id = ${countryId}::uuid`.execute(tx)).rows;
    return new Set(rows.map((r) => r.purpose));
  }

  /** The types this country sends by email, which needs no template. The document request waits for its upload page. */
  private async emails(tx: Kysely<DB>, countryId: string): Promise<(purpose: MessagePurpose) => boolean> {
    const c = (await sql<{ settings: unknown }>`select settings from countries where id = ${countryId}::uuid`.execute(tx)).rows[0];
    const s = CountryReachSettingsSchema.safeParse(c?.settings ?? {});
    return (purpose) => s.success && purpose !== 'additional_document' && familyEmailOn(s.data, purpose);
  }

  private async read(tx: Kysely<DB>, countryId: string): Promise<MessageTypeView[]> {
    const saved = (await sql<{ purpose: MessagePurpose; enabled: boolean; timing: TypeTiming; repeat: ReminderRepeat }>`
      select purpose, enabled, timing, repeat from messaging_type_settings where country_id = ${countryId}::uuid`.execute(tx)).rows;
    const mapped = await this.mapped(tx, countryId);
    const emails = await this.emails(tx, countryId);
    return MESSAGE_PURPOSES.map((purpose) => {
      const s = saved.find((r) => r.purpose === purpose);
      const base = { purpose, enabled: s?.enabled ?? purposeDefaultEnabled(purpose), timing: s?.timing ?? purposeDefaultTiming(purpose) };
      return { ...base, ...(purpose === 'distribution_reminder' ? { repeat: s?.repeat ?? 'none' } : {}), templateMapped: mapped.has(purpose), byEmail: emails(purpose) };
    });
  }
}
