import { MAX_NAME_PART, NAME_PARTS, type Draft, type FormOverrides, type Member, type Role } from './types';
import type { StringKey } from './strings';

/** Errors by field path (`members.1.dob`, `phone`), each a string key the page words in the current language. */
export type Errors = Record<string, StringKey>;

/** Arabic-Indic and Persian digits to Latin, so every check below sees one kind of digit. */
export function latinDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export const idCanonical = (s: string): string => latinDigits(s).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
export const idValid = (s: string): boolean => /^[0-9A-Z]{5,32}$/.test(idCanonical(s));

/** A real calendar date in the past, not before 1900. */
export function dobValid(s: string | undefined, today = new Date()): boolean {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  return s >= '1900-01-01' && d.getTime() <= today.getTime();
}

export const phoneDigits = (s: string): string => latinDigits(s).replace(/[\s\-.()+]/g, '');
export const phoneValid = (s: string | undefined): boolean => /^\d{7,15}$/.test(phoneDigits(s ?? ''));

let counter = 0;
/** A key unique within the form (they only link members to answers on the server). */
export const newKey = (): string => `m${Date.now().toString(36)}${(counter += 1).toString(36)}`;
export const newMember = (role: Role): Member => ({ key: newKey(), role });

/** A name in one piece goes into the first box, for the family to divide: guessing the parts would get names like عبد الرحمن wrong. */
function withParts(m: Member): Member {
  if (m.name === undefined) return m;
  const { name, ...rest } = m;
  return rest.nameParts ? rest : { ...rest, nameParts: { first: name } };
}
export const memberName = (m: Member): string => NAME_PARTS.map((p) => m.nameParts?.[p]?.trim() ?? '').filter(Boolean).join(' ');

/** The first person is always the head: the form starts with them. */
export function withHead(d: Draft): Draft {
  const members = (d.members ?? []).map(withParts);
  if (members.some((m) => m.role === 'head')) return d.members ? { ...d, members } : d;
  return { ...d, members: [{ key: newKey(), role: 'head' }, ...members] };
}

const isSingleParent = (d: Draft): boolean => d.familyType === 'single_mother' || d.familyType === 'single_father';

/** What a family type fixes about the head, so the question is not asked twice. */
export const headGenderFor = (t: Draft['familyType']): 'male' | 'female' | undefined =>
  t === 'single_mother' ? 'female' : t === 'single_father' ? 'male' : t === 'two_parents' ? 'male' : undefined;

/**
 * Whether a question the admin may change is required in this form version (the same answer as resolveForm(overrides, 'public'), without
 * loading the shared catalog into this small page). Only the questions an admin can change are asked here; the locked ones stay required.
 */
export const requiredIn = (overrides: FormOverrides, id: 'area' | 'housing' | 'details' | 'member.schooling' | 'member.idNumber' | 'email', today: boolean): boolean =>
  overrides[id]?.required ?? today;

/** A question's label: the version's own wording when it has one, otherwise today's. */
export const labelIn = (overrides: FormOverrides, id: string, lang: 'ar' | 'en', today: string): string =>
  overrides[id]?.[lang === 'ar' ? 'labelAr' : 'labelEn']?.trim() || today;

export function validateStep(step: number, d: Draft, phoneRequired = true, overrides: FormOverrides = {}): Errors {
  const req = (id: Parameters<typeof requiredIn>[1], today: boolean): boolean => requiredIn(overrides, id, today);
  const e: Errors = {};
  if (step === 0) {
    if (!d.familyType) e.familyType = 'required';
    if (!d.governorate?.trim()) e.governorate = 'required';
    if (req('area', true) && !d.area?.trim()) e.area = 'required';
    if (req('details', false) && !d.details?.trim()) e.details = 'required';
    if (req('housing', true) && !d.housing) e.housing = 'required';
    if (isSingleParent(d) && !d.otherParentStatus) e.otherParentStatus = 'required';
    if (d.otherParentStatus === 'other' && !d.otherParentExplanation?.trim()) e.otherParentExplanation = 'required';
  }
  if (step === 1) {
    const members = d.members ?? [];
    if (!members.some((m) => m.role === 'head')) e.members = 'onePerson';
    members.forEach((m, i) => {
      for (const p of NAME_PARTS) {
        const v = m.nameParts?.[p]?.trim() ?? '';
        if (!v) e[`members.${i}.nameParts.${p}`] = 'required';
        else if (v.length > MAX_NAME_PART) e[`members.${i}.nameParts.${p}`] = 'nameLong';
      }
      if (!m.dob) e[`members.${i}.dob`] = 'required';
      else if (!dobValid(m.dob)) e[`members.${i}.dob`] = 'dobInvalid';
      if (!m.gender) e[`members.${i}.gender`] = 'required';
      if (m.role === 'child' && req('member.schooling', false) && !m.schooling) e[`members.${i}.schooling`] = 'required';
      if (m.idNumber?.trim() && !idValid(m.idNumber)) e[`members.${i}.idNumber`] = 'idInvalid';
      else if (m.role !== 'child' && req('member.idNumber', false) && !m.idLast4 && !m.idNumber?.trim()) e[`members.${i}.idNumber`] = 'required';
    });
    // the server's `childrenNotYounger`: a son or daughter of a parent is younger than the head
    const head = members.find((m) => m.role === 'head')?.dob;
    if (head && (isSingleParent(d) || d.familyType === 'two_parents')) {
      members.forEach((m, i) => { if (m.role === 'child' && m.dob && m.dob <= head) e[`members.${i}.dob`] ??= 'childNotYounger'; });
    }
    const kids = members.filter((m) => m.role === 'child').length;
    if (d.familyType && !e.members) {
      if ((d.familyType === 'no_children' || d.familyType === 'elderly') && kids > 0) e.members = 'noChildren';
      else if (d.familyType === 'elderly' && members.length !== 1) e.members = 'onlyOne';
      else if (d.familyType !== 'no_children' && d.familyType !== 'elderly' && kids === 0) e.members = 'needChild';
      else if (d.familyType === 'two_parents' && !members.some((m) => m.role === 'spouse')) e.members = 'needSpouse';
    }
  }
  if (step === 2) {
    if (phoneRequired && !d.phone?.trim()) e.phone = 'required';
    else if (d.phone?.trim() && !phoneValid(d.phone)) e.phone = 'phoneInvalid';
    if (req('email', false) && !d.email?.trim()) e.email = 'required';
    if (d.privacyAccepted !== true) e.privacyAccepted = 'mustAccept';
  }
  return e;
}

/** Every step from the first one that has a problem: the review step sends the family back to it. */
export function firstProblemStep(d: Draft, overrides: FormOverrides = {}): { step: number; errors: Errors } | null {
  for (const step of [0, 1, 2]) {
    const errors = validateStep(step, d, true, overrides);
    if (Object.keys(errors).length > 0) return { step, errors };
  }
  return null;
}

/** The step a server field name (`members.1.dob`, `housing`, `phone`) belongs to. */
export function stepOfField(field: string): number {
  if (field.startsWith('members')) return 1;
  if (field === 'phone' || field === 'email' || field === 'privacyAccepted') return 2;
  return 0;
}

/** The last four characters of an ID number, for showing after it has been sent to the server. */
export const last4 = (s: string): string => idCanonical(s).slice(-4);
