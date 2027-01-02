import { createHash, randomBytes } from 'node:crypto';
import { draftProblems, inCare, INTAKE_CHOICES, INTAKE_QUESTION, type PublicDraft } from '@bms/shared';
import type { startHarness } from '../../../test/harness';

export type H = Awaited<ReturnType<typeof startHarness>>;

export const sha256 = (t: string): string => createHash('sha256').update(t).digest('hex');
/** A well-formed token: tp1. and 43 base64url characters. */
export const newToken = (): string => `tp1.${randomBytes(32).toString('base64url')}`;

export interface Family { hh: string; head: string; token: string }

/** A household with a head and an unrevoked digital ID of the head, written directly (the token is returned so the test can present it). */
export async function family(h: H, country: string, over: { status?: string; nameAr?: string | null; nameEn?: string | null; kind?: 'digital' | 'family'; revoked?: boolean } = {}): Promise<Family> {
  const [hh] = await h.admin<{ id: string }>(
    `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code, approved_at)
     values ($1,$2,'single_mother','staff','ar',$3,'2026-02-14T10:00:00Z') returning id`,
    [country, over.status ?? 'active', `TP-X-${randomBytes(4).toString('hex')}`]);
  const [p] = await h.admin<{ id: string }>(
    `insert into persons (country_id, household_id, role_in_household, name_ar, name_en, id_last4, id_number_enc) values ($1,$2,'head',$3,$4,'77#88','\\x00') returning id`,
    [country, hh!.id, over.nameAr === undefined ? 'فاطمة أبو حسن' : over.nameAr, over.nameEn === undefined ? 'Fatima Abu Hasan' : over.nameEn]);
  const token = newToken();
  const [issuer] = await h.admin<{ id: string }>(`select id from users where is_system limit 1`);
  await h.admin(
    `insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role, revoked_at, revoked_by, revoke_reason)
     values ($1,$2,$3,decode($4,'hex'),$5,$6,'head',$7,$8,$9)`,
    [country, hh!.id, over.kind ?? 'digital', sha256(token), issuer!.id, p!.id, over.revoked ? new Date() : null, over.revoked ? issuer!.id : null, over.revoked ? 'lost' : null]);
  return { hh: hh!.id, head: p!.id, token };
}

/** Many families, written a few at a time (each `h.admin` call opens its own connection). */
export async function families(h: H, country: string, n: number): Promise<Family[]> {
  const out: Family[] = [];
  for (let i = 0; i < n; i += 5) out.push(...(await Promise.all(Array.from({ length: Math.min(5, n - i) }, () => family(h, country)))));
  return out;
}

/** Answers what a test's application leaves out, from the form's own list of problems. What the test gives, or leaves out on purpose (name, date of birth, address), stays. */
export function completeApplication(given: Record<string, unknown>, country = { country: 'GZ', currency: 'ILS', phoneCode: '+970' }): Record<string, unknown> {
  const d = structuredClone(given) as PublicDraft;
  const sample = (id: string): string | string[] => {
    const q = INTAKE_QUESTION.get(id)!;
    if (q.type === 'multi') return [Object.keys(INTAKE_CHOICES[q.choices!]!)[0]!];
    if (q.type === 'choice') return q.choices === 'yesNo' ? 'no' : Object.keys(INTAKE_CHOICES[q.choices!]!)[0]!;
    return { text: 'Test', phone: '0599000000', count: '1', amount: '0', date: '2020-01-01' }[q.type as 'text'];
  };
  const PERSON: Record<string, unknown> = { idNumber: 'lost', maritalStatus: 'single', muslim: 'yes', sayyid: 'no', hasWealth: 'no', schooling: 'too_young', phone: '0599000001', relation: 'other_male_relative' };
  for (let round = 0; round < 6; round += 1) {
    d.answers ??= {};
    d.documents ??= [];
    const kids = (d.members ?? []).filter((m) => m.role === 'child').length;
    for (const { field } of draftProblems(d, country)) {
      const [top, a, b] = field.split('.') as [string, string, string];
      if (field === 'fatherSayyid') d.fatherSayyid = 'no';
      else if (top === 'caretaker') d.caretaker = { ...d.caretaker, [a]: { relationship: 'Aunt', description: 'Neighbours of the family', careSince: '2024-01-15', expectedLength: 'long_term', fatherStatus: 'missing', motherStatus: 'deceased' }[a] };
      else if (field === 'wakalahAccepted') d.wakalahAccepted ??= true;
      else if (top === 'members' && b === 'agreed') d.members![Number(a)]!.agreed ??= true;
      else if (top === 'documents') d.documents.push({ personKey: a, question: b, state: 'missing', reason: 'being_issued' });
      else if (top === 'answers' && a === 'family') (d.answers.family ??= {})[b] = b === 'ownChildren' ? String(kids) : b === 'otherChildren' ? (inCare(d) ? String(kids) : '0') : b === 'adultsInHome' ? String((d.members ?? []).length - kids) : sample(b);
      else if (top === 'answers' && a === 'people') ((d.answers.people ??= {})[b] ??= {})[field.split('.')[3]!] = sample(field.split('.')[3]!);
      else if (top === 'members' && b && b in PERSON) Object.assign(d.members![Number(a)]!, { [b === 'idNumber' ? 'noIdReason' : b]: PERSON[b] });
    }
  }
  return d as unknown as Record<string, unknown>;
}
