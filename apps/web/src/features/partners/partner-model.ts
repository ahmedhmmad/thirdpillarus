import { PARTNER_DOC_TYPES, PARTNER_TYPES } from '@bms/shared';

/** The partner form, as typed (all strings). `type` and `country` are '' until chosen. */
export interface PartnerForm {
  name: string; type: string; registrationId: string; country: string; address: string; mediaUrl: string;
  contactName: string; contactEmail: string; contactPhone: string;
}

export const EMPTY_PARTNER: PartnerForm = { name: '', type: '', registrationId: '', country: '', address: '', mediaUrl: '', contactName: '', contactEmail: '', contactPhone: '' };

/** The fields an active partner needs, by the API's names (the same list as `partner_incomplete` returns). */
export const ACTIVE_FIELDS = ['name', 'type', 'country', 'address', 'contactName', 'contactEmail', 'contactPhone'] as const;
export type ActiveField = (typeof ACTIVE_FIELDS)[number];

/** The Partners mockup's media folder check: an https Google Drive (or Docs) link. */
export function isDriveUrl(s: string): boolean {
  let u: URL;
  try {
    u = new URL(s.trim());
  } catch {
    return false;
  }
  return u.protocol === 'https:' && (u.hostname === 'drive.google.com' || u.hostname === 'docs.google.com');
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Whether the form can be saved as an active partner, and which fields are still missing (or, for the email, not an email). */
export function partnerReady(form: PartnerForm): { ok: boolean; missing: ActiveField[] } {
  const missing = ACTIVE_FIELDS.filter((f) => !form[f].trim() || (f === 'contactEmail' && !EMAIL.test(form[f].trim())));
  return { ok: missing.length === 0, missing };
}

/** A draft needs only a name and a type. */
export const draftReady = (form: PartnerForm): boolean => Boolean(form.name.trim() && PARTNER_TYPES.includes(form.type as never));

/** The optional fields an update clears by sending null. */
export const CLEARABLE = ['registrationId', 'mediaUrl'] as const;

/** The body of a create or update: trimmed; an empty optional field is left out, or on an update (`existing`) sent as null to clear it. */
export function partnerBody(form: PartnerForm, status: 'draft' | 'active', existing = false): Record<string, string | null> {
  const body: Record<string, string | null> = { status };
  for (const [k, v] of Object.entries(form)) {
    if (v.trim()) body[k] = v.trim();
    else if (existing && (CLEARABLE as readonly string[]).includes(k)) body[k] = null;
  }
  return body;
}

/** The mockup's one or two initials for a partner without a logo: the first letters of its first two words, skipping "of", "the" and "Al". */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => w && !/^(of|the|al-?)$/i.test(w));
  return words.slice(0, 2).map((w) => Array.from(w)[0]!.toUpperCase()).join('') || '?';
}

/** Uploads accepted by the documents API (the same list and size limit as person documents). */
export const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** MOUs use the MOU document type; every other partner document uses the partner legal type (their upload-field defaults). */
export const docTypeField = (docType: string): 'partner_mou' | 'partner_legal' => (docType === 'mou' ? 'partner_mou' : 'partner_legal');

export { PARTNER_DOC_TYPES, PARTNER_TYPES };
