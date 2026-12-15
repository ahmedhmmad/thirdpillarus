export interface HeadName { nameAr: string | null; nameEn: string | null }

export interface HouseholdRow {
  id: string;
  refCode: string | null;
  head: HeadName | null;
  familyType: string | null;
  dependents: number;
  programs: Array<{ id: string; status: string }>;
  zakat: string | null;
  status: string;
  approvedAt: string | null;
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
  phones: string[];
  determination: Determination | null;
  wakalahScopes: string[];
}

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
  monthlyCost: { minor: string; currency: string } | null;
}

export interface Household {
  id: string;
  refCode: string | null;
  status: string;
  familyType: string | null;
  intakeSource: string;
  approvedAt: string | null;
  createdAt: string;
  /** A second collection at a distribution was recorded for this family (cleared by the Country Manager's decision). */
  collectedTwice?: boolean;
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
  consentMethod: string;
  validFrom: string;
  validUntil: string | null;
  revokedAt: string | null;
}

export const nameOf = (p: { nameAr: string | null; nameEn: string | null } | null | undefined, lang: string): string =>
  (lang === 'ar' ? p?.nameAr || p?.nameEn : p?.nameEn || p?.nameAr) ?? '';
