export type Lang = 'ar' | 'en';

export const FAMILY_TYPES = ['single_mother', 'single_father', 'two_parents', 'no_children', 'elderly'] as const;
export const ROLES = ['head', 'spouse', 'child', 'other_adult'] as const;
export const HOUSING = ['renting', 'sharing', 'homeless', 'hospital', 'owned', 'damaged', 'displaced', 'other'] as const;
export const PARENT_STATUS = ['deceased', 'missing', 'detention', 'separated_here', 'separated_elsewhere', 'unable', 'remarried', 'abandoned', 'unknown', 'other'] as const;
export const SCHOOLING = ['in_school', 'not_in_school', 'too_young', 'university'] as const;

export type FamilyType = (typeof FAMILY_TYPES)[number];
export type Role = (typeof ROLES)[number];

/** The parts of a name, as @bms/shared has them (this page does not load it). */
export const NAME_PARTS = ['first', 'father', 'grandfather', 'family'] as const;
export type NamePart = (typeof NAME_PARTS)[number];
export const MAX_NAME_PART = 60;

export interface Member {
  key: string;
  /** The name in one piece (an invitation's, or an older draft's): `withHead` moves it into the first box. */
  name?: string;
  nameParts?: Partial<Record<NamePart, string>>;
  dob?: string;
  gender?: 'male' | 'female';
  role?: Role;
  schooling?: (typeof SCHOOLING)[number];
  /** Write-only and in memory only: the server seals it, and the page keeps the last four from then on. */
  idNumber?: string;
  idLast4?: string;
}

/** The answers, as the server stores them (packages/shared public-application.ts has the same shape). */
export interface Draft {
  lang?: Lang;
  step?: number;
  familyType?: FamilyType;
  governorate?: string;
  area?: string;
  details?: string;
  housing?: (typeof HOUSING)[number];
  wouldRent?: boolean;
  otherParentStatus?: (typeof PARENT_STATUS)[number];
  otherParentExplanation?: string;
  members?: Member[];
  phone?: string;
  email?: string;
  privacyAccepted?: boolean;
  whatsapp?: boolean;
  sms?: boolean;
  emailOptIn?: boolean;
  /** The published form version the page shows (sent with each save; the server keeps the one the draft started with). */
  formVersion?: number;
}

export interface Bilingual { ar: string; en: string }

export interface ApplyConfig {
  country: { code: string; nameAr: string; nameEn: string; phoneCode: string };
  languages: Lang[];
  applicationsOpen: boolean;
  pausedMessage: Bilingual | null;
  /** The country's helpline (settings.helpline), or null when none is set. */
  helpline?: string | null;
  turnstileSiteKey: string | null;
  familyEmailAllowed: boolean;
  consent: { version: string; privacy: Bilingual; whatsapp: Bilingual; sms: Bilingual; email: Bilingual; declineNote: Bilingual };
  csrfToken: string;
}

/** A form version's settings by question id (the same shape as FormOverrides in @bms/shared, which this page does not load). */
export type FormOverrides = Record<string, { labelEn?: string; labelAr?: string; required?: boolean }>;
