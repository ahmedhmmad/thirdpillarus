import type { IntakeAnswers } from '@bms/shared';
import type { HouseholdErasure, WakalahText } from '@bms/shared';

export interface HeadName { nameAr: string | null; nameEn: string | null }

export interface CaseWorker { id: string; nameEn: string; nameAr: string | null }

export interface HouseholdRow {
  id: string;
  countryId: string;
  refCode: string | null;
  head: HeadName | null;
  familyType: string | null;
  dependents: number;
  programs: Array<{ id: string; status: string }>;
  zakat: string | null;
  status: string;
  approvedAt: string | null;
  /** The day of the approval in the family's country. */
  approvedOn: string | null;
  /** Aid received this calendar year, "150.00" in USD; null when the caller may not see money. */
  receivedYtdUsd: string | null;
  lastAssistanceOn: string | null;
  /** Who follows the family up; null = nobody. */
  caseWorker: CaseWorker | null;
}

export interface Determination { status: string; reason: string | null; validFrom: string; validTo: string | null; expired: boolean }

export interface Member {
  id: string;
  roleInHousehold: string;
  nameAr: string | null;
  nameEn: string | null;
  dob: string | null;
  gender: string | null;
  maritalStatus: string | null;
  idLast4: string | null;
  deceased: boolean;
  relationToHead: string | null;
  schooling: string | null;
  /** Answers of the registration form, by question id. */
  answers?: IntakeAnswers;
  /** The address the applicant gave for the approval email. */
  email?: string | null;
  phones: string[];
  determination: Determination | null;
  wakalahScopes: string[];
  /** Automatic tags (the API sends them to everyone who opens the profile). */
  tags?: MemberTag[];
}

export interface MemberTag { key: string; nameEn: string; nameAr: string }

export interface DocumentRow {
  id: string;
  personId: string;
  documentType: { id: string; nameAr: string; nameEn: string; area: 'general' | 'medical' | 'assistance' };
  status: string;
  missingReason: string | null;
  contentType: string | null;
  size: number | null;
  uploadedAt: string | null;
}

export interface MedicalNeed {
  id: string;
  personId: string;
  conditions: string[];
  diagnosis: string | null;
  treatment: string | null;
  urgency: string | null;
  mobility: string | null;
  evacuated: boolean;
  /** YYYY-MM-DD, or null: an evacuated person with no date shows "Evacuation date missing". */
  evacuatedOn?: string | null;
  monthlyCost: { minor: string; currency: string } | null;
  details?: { doctor?: string; medication?: string } | null;
}

export interface Household {
  address?: Record<string, unknown> | null;
  housing?: { type?: string; answers?: IntakeAnswers } | null;
  /** Parents, guardians and what is known of them. */
  relations?: Array<{ id: string; personId: string; relatedPersonId: string | null; relation: string; status: string | null; details: { answers?: IntakeAnswers; explanation?: string } | null }>;
  id: string;
  refCode: string | null;
  status: string;
  familyType: string | null;
  intakeSource: string;
  approvedAt: string | null;
  createdAt: string;
  /** Who follows the family up; null = nobody. `active` false: the person's account is closed. */
  caseWorker: (CaseWorker & { active: boolean }) | null;
  /** A second collection at a distribution was recorded for this family (cleared by the Country Manager's decision). */
  collectedTwice?: boolean;
  /** True only for an enrolment that began after the family's first tag history row. */
  tagsChangedSinceEnrolment?: boolean;
  /** The deletion of the family's personal data that waits or was done. */
  erasure?: HouseholdErasure | null;
  members: Member[];
  links: Array<{ id: string; direction: string; householdId: string; refCode: string | null; head: HeadName | null; reason: string }>;
  notes: Array<{ id: string; personId: string | null; body: string; createdAt: string }>;
  documents: DocumentRow[];
  /** Present only when the caller holds `medical`. */
  medicalNeeds?: MedicalNeed[];
}

export interface WakalahRow {
  id: string;
  personId: string;
  onBehalfOfMinor: boolean;
  scopes: string[];
  otherProject: string | null;
  wordingVersion: string;
  consentMethod: string;
  validFrom: string;
  validUntil: string | null;
  revokedAt: string | null;
  signedByName: HeadName;
  signedAsGuardian: boolean;
  acceptedText: { textEn: WakalahText; textAr: WakalahText } | null;
  newerWording: string | null;
  /** The signature or thumbprint taken on a phone; null when none was. */
  evidence: 'waiting' | 'received' | null;
}
/** One picture behind a wakalah. */
export interface WakalahEvidenceFile { kind: 'consent_signature' | 'consent_thumbprint'; status: 'waiting' | 'received'; url: string | null }

export const nameOf = (p: { nameAr: string | null; nameEn: string | null } | null | undefined, lang: string): string =>
  (lang === 'ar' ? p?.nameAr || p?.nameEn : p?.nameEn || p?.nameAr) ?? '';

/** GET /api/households/:id/reach: the profile's messaging, consent and digital ID blocks. No token or link is ever in it. */
export type ReachChannel = 'whatsapp' | 'sms' | 'email';
export interface ReachContact { kind: 'phone' | 'email'; key: string; masked: string }
export interface ReachPerson { id: string; nameAr: string | null; nameEn: string | null; role: string; deceased: boolean; contacts: ReachContact[] }
export interface ReachConsent { personId: string; contactKey: string; channel: ReachChannel; purpose: string; status: 'granted' | 'withdrawn'; source: string; recordedAt: string }
/** One row of the household thread: a message sent (`out`, never with its text) or a reply from the family (`in`, with its text). */
export interface ThreadItem {
  id: string; direction: 'out' | 'in'; at: string; personId: string | null; channel: ReachChannel; purpose: string | null; status: string | null;
  suppressReason: string | null; digitalIdId: string | null; sentAt: string | null; body: string | null;
  /** A staff free-text reply (no purpose; its text is not shown). */
  freeText: boolean;
  /** The name of an email staff sent by hand (no purpose). */
  emailTemplate?: string | null;
  /** A reply's attachments: a kept one opens through GET /api/inbound-media/:id/url; a refused one was not kept. */
  media?: Array<{ id: string; contentType: string } | { refused: 'type' | 'size'; contentType: string }>;
}
export interface ThreadPage { items: ThreadItem[]; nextCursor: string | null }
export interface ReachDigitalId {
  id: string; holderPersonId: string | null; holderRole: string | null; issuedAt: string; revokedAt: string | null; revokeReason: string | null;
  lastMessage: { status: string; suppressReason: string | null; channel: ReachChannel; createdAt: string } | null;
}
export interface HouseholdReach {
  /** The language messages to this family are in. */
  language: 'ar' | 'en';
  familyEmailAllowed: boolean;
  spouseCards: boolean;
  digitalIdOnApproval: boolean;
  persons: ReachPerson[];
  consent: ReachConsent[];
  digitalIds: ReachDigitalId[];
  thread: ThreadPage;
  /** Quiet hours in the country now: a staff reply still goes at once, with a warning above Send. */
  quietHoursNow: boolean;
}
