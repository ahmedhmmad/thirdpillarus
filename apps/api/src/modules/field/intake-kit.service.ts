import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  countryForms, resolveForm, STAFF_INTAKE_PRIVACY_VERSION, STAFF_INTAKE_SMS_WORDING, STAFF_INTAKE_WHATSAPP_WORDING, type CurrencyCode, type IntakeKit,
} from '@bms/shared';
import ar from '@bms/shared/src/i18n/ar.json';
import en from '@bms/shared/src/i18n/en.json';
import { withTx, type RequestCtx } from '../../platform/tx';
import { holdsMedical } from '../families/documents.service';
import { IntakeService } from '../families/intake.service';
import { wordingInUse } from '../zakat/wakalah-wording.service';

const both = (w: { en: string; ar: string }) => ({ textEn: w.en, textAr: w.ar });

/** The registration form of a country with every text the phone shows, so what was shown and the version recorded cannot disagree. */
@Injectable()
export class IntakeKitService {
  constructor(@Inject(IntakeService) private readonly intake: IntakeService) {}

  /** Also notes that this phone got it, which later proves where its registrations belong. A locked country says so and notes nothing. */
  async kit(ctx: RequestCtx, countryId: string, deviceId: string): Promise<IntakeKit> {
    const form = await this.intake.publishedForm(ctx, countryId);
    return withTx(ctx, async (tx): Promise<IntakeKit> => {
      const issued = (await sql<{ at: Date | null }>`select app.issue_intake_kit(${countryId}::uuid, ${deviceId}::uuid) as at`.execute(tx)).rows[0]!.at;
      if (!issued) return { wipe: 'lockdown' };
      const country = (await sql<{ code: string; phone_code: string; currency: CurrencyCode; settings: Record<string, unknown> }>`
        select code, phone_code, trim(currency) as currency, settings from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]!;
      const { staffIntakeOpen, gazaArrival, displacedHousing } = countryForms(country.code, country.settings);
      const wording = await wordingInUse(tx);
      const documentTypes = (await sql<{ id: string; nameEn: string; nameAr: string; fields: string[] }>`
        select t.id, t.name_en as "nameEn", t.name_ar as "nameAr",
               coalesce((select array_agg(f.field order by f.field) from upload_field_defaults f where f.document_type_id = t.id), '{}') as fields
        from document_types t where t.active and t.area = 'general' order by t.name_en, t.id`.execute(tx)).rows;
      return {
        wipe: null,
        issuedAt: issued.toISOString(),
        countryId, countryCode: country.code, phoneCode: country.phone_code, currency: country.currency,
        holdsMedical: holdsMedical(ctx, countryId),
        staffIntakeOpen, gazaArrival, displacedHousing,
        form: { version: form.version, questions: resolveForm(form.overrides, 'staff') },
        wakalah: { label: wording.label!, textEn: wording.textEn, textAr: wording.textAr, approvedAt: wording.approvedAt },
        privacyNotice: { version: STAFF_INTAKE_PRIVACY_VERSION, textEn: en.intake.consent.privacyText, textAr: ar.intake.consent.privacyText },
        messaging: { version: STAFF_INTAKE_WHATSAPP_WORDING.version, whatsapp: both(STAFF_INTAKE_WHATSAPP_WORDING), sms: both(STAFF_INTAKE_SMS_WORDING) },
        documentTypes,
      };
    });
  }
}
