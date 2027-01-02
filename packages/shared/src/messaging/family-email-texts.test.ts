import { describe, expect, it } from 'vitest';
import { MESSAGE_PURPOSES } from '../schemas/messaging';
import { renderFamilyEmail } from './family-email';
import { emailFields, emailTextProblem, emailTextsSchema, fillEmailText, ORIGINAL_EMAIL_TEXTS } from './family-email-texts';

describe('the texts of the family emails', () => {
  it.each(MESSAGE_PURPOSES)('%s: the original has every field, in both languages, and passes its own rules', (purpose) => {
    for (const lang of ['en', 'ar'] as const) expect(Object.keys(ORIGINAL_EMAIL_TEXTS[purpose][lang]).sort()).toEqual(emailFields(purpose).sort());
    expect(emailTextsSchema(purpose).safeParse(ORIGINAL_EMAIL_TEXTS[purpose])).toMatchObject({ success: true });
  });

  it('fills in details, leaves bracketed words out with their detail, and never reads a value as a template', () => {
    expect(fillEmailText('Write[ or call {phone}].', { phone: '123' })).toBe('Write or call 123.');
    expect(fillEmailText('Write[ or call {phone}].', { phone: '' })).toBe('Write.');
    expect(fillEmailText('In {country}', { country: '[{phone}] $&', phone: '1' })).toBe('In [{phone}] $&');
  });

  it('says what is wrong with a field', () => {
    const problem = (text: string, field = 'end') => emailTextProblem('invitation', field, text);
    expect(problem('Write to us[ or call {phone}].')).toBeNull();
    expect(problem('  ')).toEqual({ kind: 'required', mark: '' });
    expect(problem('x'.repeat(201), 'subject')).toEqual({ kind: 'long', mark: '200' });
    expect(problem('one\ntwo', 'subject')).toEqual({ kind: 'line', mark: '' });
    expect(problem('Dear {name}')).toEqual({ kind: 'unknown', mark: '{name}' });
    for (const open of ['call {phone', 'a } b', '{}']) expect(problem(open)?.kind).toBe('unknown');
    expect(problem('Call {phone}')).toEqual({ kind: 'brackets', mark: '{phone}' });
    for (const b of ['[no detail]', 'call [{phone}', '[a [{phone}]]']) expect(problem(b)?.kind).toBe('brackets');
    expect(problem('Only for you', 'small')).toEqual({ kind: 'missing', mark: '{expires}' });
  });

  it('a changed text is used, with paragraphs, and is escaped; a field it does not have keeps the original', () => {
    const m = renderFamilyEmail({
      purpose: 'not_approved', language: 'en', texts: { subject: 'News', intro: 'First <b>\nsame\n\nSecond' }, data: {}, link: '', stopLink: 'https://x.example/s', baseUrl: 'https://x.example',
      contact: { helpline: '', postalAddress: '', contactEmail: '', privacyUrl: '', termsUrl: '' },
    });
    expect(m.subject).toBe('News');
    expect(m.text).toContain('First <b>\nsame\n\nSecond\n\nIf you have questions');
    expect(m.html).toContain('First &lt;b&gt;<br>same');
    expect(m.html).toContain('An update on your application</h1>');
  });

  it('an email made later starts empty and needs every field; its text stands between the greeting and the closing', () => {
    expect(emailTextsSchema('custom').safeParse(ORIGINAL_EMAIL_TEXTS.custom).success).toBe(false);
    const one = { subject: 'News', heading: 'Title', body: 'First\n\nSecond[, call {phone}]' };
    expect(emailTextsSchema('custom').safeParse({ en: one, ar: one }).success).toBe(true);
    const m = renderFamilyEmail({
      purpose: 'custom', language: 'en', texts: one, data: { name: { en: 'Fatima Hasan', ar: null } }, link: '', stopLink: 'https://x.example/s', baseUrl: 'https://x.example',
      contact: { helpline: '123', postalAddress: '', contactEmail: '', privacyUrl: '', termsUrl: '' },
    });
    expect(m.text).toMatch(/Fatima,\n\nFirst\n\nSecond, call \S+\n\nMay Allah/);
    expect(m.text).toContain('https://x.example/s');
  });

  it('refuses a missing language, a missing field and an unknown one', () => {
    const o = ORIGINAL_EMAIL_TEXTS.not_approved;
    for (const bad of [{ en: o.en }, { en: { ...o.en, extra: 'x' }, ar: o.ar }, { en: { subject: 'x' }, ar: o.ar }]) expect(emailTextsSchema('not_approved').safeParse(bad).success).toBe(false);
  });
});
