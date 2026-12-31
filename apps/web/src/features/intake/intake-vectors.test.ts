import { ageOn, type ResolvedQuestion } from '@bms/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import file from '../../../../../packages/shared/src/intake-vectors.json';
import { planUnits, toPayload, type IntakeForm } from './model';
import { issueKey, validateForm } from './validate';

interface Vector {
  name: string; today: string; phoneCode: string; country: string; currency: string; includeMedical: boolean; questions: Record<string, ResolvedQuestion>;
  form: IntakeForm; payload: Record<string, unknown>; problems: Array<{ path: Array<string | number>; key: string }>; signers: Record<string, string>;
}
const vectors = file.vectors as unknown as Vector[];
const wakalahVersion = file.versions.wakalah;

/** The same cases bind the shared schema (packages/shared) and the phone app (apps/field): a rule changed on one side fails there. */
describe('intake vectors on the web', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });
  const on = (v: Vector) => vi.setSystemTime(new Date(`${v.today}T12:00:00Z`));

  it('the web builds the expected payload for every vector', () => {
    for (const v of vectors) {
      on(v);
      const payload = toPayload(v.form, { currency: v.currency, country: v.country, includeMedical: v.includeMedical, withIds: true, wakalahVersion });
      expect(JSON.parse(JSON.stringify(payload)), v.name).toEqual(v.payload);
    }
  });

  it('the web reports the expected problems for every vector', () => {
    for (const v of vectors) {
      on(v);
      const resolved = { ...file.defaultQuestions, ...v.questions } as Record<string, ResolvedQuestion>;
      const ctx = { phoneCode: v.phoneCode, currency: v.currency, country: v.country, includeMedical: v.includeMedical, wakalahVersion };
      expect(validateForm(v.form, { ...ctx, resolved }), v.name).toEqual(v.problems);
      // no published version: today's form gives the same answers as the default settings
      if (Object.keys(v.questions).length === 0) expect(validateForm(v.form, ctx), v.name).toEqual(v.problems);
    }
  });

  it('the web plans the units whose heads sign for the minors', () => {
    for (const v of vectors) {
      if (Object.keys(v.signers).length === 0) continue;
      on(v);
      const signers = Object.fromEntries(planUnits(v.form, v.currency, v.country).flatMap((u) => u.members.map((m) => [m.key, ageOn(m.dob, new Date()) < 18 ? u.headKey : m.key])));
      expect(signers, v.name).toEqual(v.signers);
    }
  });

  it('every intake.err text is used by a vector, except those the form cannot cause', () => {
    const used = new Set(vectors.flatMap((v) => v.problems.map((p) => p.key.replace('intake.err.', ''))));
    // toPayload leaves out a date without Yes, writes an entry for everybody, and derives `related` from the family type
    const notFromTheForm = ['caretakerKind', 'consent', 'evacuatedOnNotEvacuated'];
    expect([...used, ...notFromTheForm].sort()).toEqual(Object.keys(en.intake.err).sort());
    expect(issueKey(['caretaker', 'related'], 'must be true for kin')).toBe('intake.err.caretakerKind');
    expect(issueKey(['consent', 'perPerson'], 'consent entry missing for a1')).toBe('intake.err.consent');
  });
});
