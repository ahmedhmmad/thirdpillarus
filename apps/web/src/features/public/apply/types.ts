import type { PublicDraft, PublicMember } from '@bms/shared/src/schemas/public-application';
import type { FormOverrides } from '@bms/shared/src/forms/catalog';

export type Lang = 'ar' | 'en';
/** The answers, as the server stores them. */
export type Draft = PublicDraft;
export type Member = PublicMember;
export type Role = NonNullable<Member['role']>;
export type { FormOverrides };

export interface Bilingual { ar: string; en: string }

export interface ApplyConfig {
  country: { code: string; nameAr: string; nameEn: string; phoneCode: string; currency: string };
  languages: Lang[];
  /** The country's settings (an older server leaves them out): the language the page opens in, and two switches of the form. */
  formLanguage?: Lang;
  gazaArrival?: boolean;
  displacedHousing?: boolean;
  applicationsOpen: boolean;
  pausedMessage: Bilingual | null;
  /** The country's helpline (settings.helpline), or null when none is set. */
  helpline?: string | null;
  turnstileSiteKey: string | null;
  familyEmailAllowed: boolean;
  consent: { version: string; privacy: Bilingual; whatsapp: Bilingual; sms: Bilingual; email: Bilingual; declineNote: Bilingual };
  /** The wakalah wording in use, with its version: the submit names the one the family read. */
  wakalah: Bilingual & { version: string };
  csrfToken: string;
}
