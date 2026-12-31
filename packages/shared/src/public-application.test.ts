import { describe, expect, it } from 'vitest';
import { PUBLIC_CONSENT_WORDING, PUBLIC_WORDING_VERSION, STAFF_INTAKE_WHATSAPP_WORDING, PublicDraftSchema, PublicSubmitSchema, draftProblems, toIntakeInput, type PublicDraft } from './schemas/public-application';
import { makeValidatedIntakeSchema } from './schemas/families';

const named = (first: string) => (/[؀-ۿ]/.test(first) ? { first, father: 'محمد', grandfather: 'علي', family: 'الخطيب' } : { first, father: 'Ali', grandfather: 'Omar', family: 'Khatib' });
const draft = (over: Partial<PublicDraft> = {}): PublicDraft => ({
  lang: 'ar', familyType: 'single_mother', governorate: 'Gaza City', area: 'Rimal', housing: 'renting', otherParentStatus: 'deceased',
  members: [
    { key: 'a', nameParts: named('فاطمة'), dob: '1990-03-04', gender: 'female', role: 'head' },
    { key: 'b', nameParts: named('Omar'), dob: '2015-05-06', gender: 'male', role: 'child', schooling: 'in_school' },
  ],
  phone: '0599 123 456', privacyAccepted: true, ...over,
});
const parse = (d: PublicDraft) => makeValidatedIntakeSchema('+970').safeParse(toIntakeInput(d));

describe('public application draft', () => {
  it('a finished draft becomes an intake the staff schema accepts, with the wakalah deferred and consent only where ticked', () => {
    const r = parse(draft({ whatsapp: true }));
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.units[0]!.members[0]).toMatchObject({ nameAr: 'فاطمة محمد علي الخطيب', roleInHousehold: 'head', phone: '+970599123456', muslim: 'unsure', sayyid: 'unsure' });
    expect(r.data.units[0]!.members[1]).toMatchObject({ nameEn: 'Omar Ali Omar Khatib', roleInHousehold: 'child' });
    expect(r.data.children).toEqual([{ personKey: 'b', schooling: 'in_school' }]);
    expect(r.data.fatherDetails?.status?.status).toBe('deceased');
    expect(r.data.consent).toMatchObject({ wakalahAcknowledged: false, wakalahDeferred: true, privacyAcknowledged: true, privacyNoticeVersion: PUBLIC_WORDING_VERSION });
    const [head, kid] = r.data.consent.perPerson;
    expect(head!.messaging).toEqual({ whatsapp: true, sms: false, email: false, wordingVersion: PUBLIC_WORDING_VERSION });
    expect(kid!.messaging).toEqual({ whatsapp: false, sms: false, email: false });
  });

  it('unticked boxes carry no wording version (nothing is recorded for them)', () => {
    const r = parse(draft());
    expect(r.success && r.data.consent.perPerson[0]!.messaging).toEqual({ whatsapp: false, sms: false, email: false });
  });

  it('a two-parent family marks the head and spouse married, and the staff rules still apply', () => {
    const two = draft({
      familyType: 'two_parents', otherParentStatus: undefined,
      members: [
        { key: 'a', nameParts: named('Ali'), dob: '1985-01-01', gender: 'male', role: 'head' },
        { key: 'w', nameParts: named('Layla'), dob: '1988-01-01', gender: 'female', role: 'spouse' },
        { key: 'c', nameParts: named('Kid'), dob: '2016-01-01', gender: 'male', role: 'child' },
      ],
    });
    expect(parse(two).success).toBe(true);
    expect(parse({ ...two, members: two.members!.filter((m) => m.role !== 'spouse') }).success).toBe(false);
  });

  it('the staff rules refuse what a family can get wrong: a male single mother, no children, a bad date', () => {
    expect(parse(draft({ members: [{ key: 'a', nameParts: named('X'), dob: '1990-01-01', gender: 'male', role: 'head' }, { key: 'b', nameParts: named('Y'), dob: '2015-01-01', gender: 'male', role: 'child' }] })).success).toBe(false);
    expect(parse(draft({ members: [{ key: 'a', nameParts: named('X'), dob: '1990-01-01', gender: 'female', role: 'head' }] })).success).toBe(false);
    expect(parse(draft({ members: [{ key: 'a', nameParts: named('X'), dob: '1990-02-31', gender: 'female', role: 'head' }, { key: 'b', nameParts: named('Y'), dob: '2015-01-01', gender: 'male', role: 'child' }] })).success).toBe(false);
  });

  it('without the public flag the wakalah acknowledgement is still required (staff intake is unchanged)', () => {
    const shaped = toIntakeInput(draft()) as { consent: Record<string, unknown> };
    shaped.consent.wakalahDeferred = false;
    expect(makeValidatedIntakeSchema('+970').safeParse(shaped).success).toBe(false);
    delete shaped.consent.wakalahDeferred;
    expect(makeValidatedIntakeSchema('+970').safeParse(shaped).success).toBe(false);
  });

  it('draftProblems names every missing answer by the page’s field name', () => {
    expect(draftProblems(draft())).toEqual([]);
    expect(draftProblems({ lang: 'en', members: [{ key: 'a', role: 'head' }] })).toEqual(
      ['familyType', 'governorate', 'area', 'housing', 'members.0.nameParts.first', 'members.0.nameParts.father', 'members.0.nameParts.grandfather', 'members.0.nameParts.family', 'members.0.dob', 'members.0.gender', 'phone', 'privacyAccepted'],
    );
    expect(draftProblems(draft({ otherParentStatus: 'other' }))).toEqual(['otherParentExplanation']);
  });

  it('a saved draft is strict and bounded: unknown fields, too many people and over-long text are refused', () => {
    expect(PublicDraftSchema.safeParse(draft()).success).toBe(true);
    expect(PublicDraftSchema.safeParse({ ...draft(), role: 'admin' }).success).toBe(false);
    expect(PublicDraftSchema.safeParse({ ...draft(), members: Array.from({ length: 21 }, (_, i) => ({ key: `k${i}` })) }).success).toBe(false);
    expect(PublicDraftSchema.safeParse({ ...draft(), details: 'x'.repeat(501) }).success).toBe(false);
    expect(PublicDraftSchema.safeParse({ ...draft(), members: [{ key: 'a', extra: 1 }] }).success).toBe(false);
    expect(PublicDraftSchema.safeParse({}).success).toBe(true);
  });

  it('a submit needs a UUID key and a token', () => {
    expect(PublicSubmitSchema.safeParse({ submitKey: '3f1c1a52-6a5e-4d4b-9f5f-0d4a5d7c1b11', turnstileToken: 't' }).success).toBe(true);
    expect(PublicSubmitSchema.safeParse({ submitKey: 'x', turnstileToken: 't' }).success).toBe(false);
    expect(PublicSubmitSchema.safeParse({ submitKey: '3f1c1a52-6a5e-4d4b-9f5f-0d4a5d7c1b11' }).success).toBe(false);
  });

  it('the consent wording has an Arabic and an English text for every box, and a version', () => {
    expect(PUBLIC_CONSENT_WORDING.version).toBe('2026-12-v1');
    for (const k of ['privacy', 'whatsapp', 'sms', 'email', 'declineNote'] as const) {
      expect(PUBLIC_CONSENT_WORDING[k].en.length).toBeGreaterThan(10);
      expect(PUBLIC_CONSENT_WORDING[k].ar).toMatch(/[؀-ۿ]/);
    }
  });
});

describe('fixed consent wording (owner-approved, 2026-12-v1)', () => {
  it('the WhatsApp texts are the approved ones, verbatim', () => {
    expect(PUBLIC_CONSENT_WORDING.whatsapp.en).toBe('I agree to receive WhatsApp messages from Third Pillar regarding my registration, application status, digital family ID, assistance notifications, distribution appointments, and related beneficiary services. I may withdraw my consent at any time without affecting my eligibility for assistance.');
    expect(STAFF_INTAKE_WHATSAPP_WORDING.en).toBe('I confirm that this beneficiary has agreed to receive WhatsApp communications from Third Pillar regarding registration, application status, digital family ID, assistance notifications, and distribution reminders.');
  });
  it('SMS and email mirror the structure with their own channel', () => {
    expect(PUBLIC_CONSENT_WORDING.sms.en).toBe(PUBLIC_CONSENT_WORDING.whatsapp.en.replace('WhatsApp messages', 'SMS messages'));
    expect(PUBLIC_CONSENT_WORDING.email.en).toBe(PUBLIC_CONSENT_WORDING.whatsapp.en.replace('WhatsApp messages', 'emails'));
  });
});
