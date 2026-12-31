import { describe, expect, it } from 'vitest';
import { ageOn, splitFamilyUnits } from './family-units';
import { resolveForm, type ResolvedQuestion } from './forms/catalog';
import { intakeProblems, makeValidatedIntakeSchema, type IntakeInput } from './schemas/families';
import { STAFF_INTAKE_PRIVACY_VERSION } from './schemas/field-intake';
import { STAFF_INTAKE_WHATSAPP_WORDING } from './schemas/public-application';
import file from './intake-vectors.json';

interface Person { key: string; idNumber: string }
interface Vector {
  name: string; today: string; phoneCode: string; country: string; currency: string; includeMedical: boolean; questions: Record<string, ResolvedQuestion>;
  form: { adults: Person[]; children: Person[] }; payload: Record<string, unknown>;
  problems: Array<{ path: Array<string | number>; key: string }>; signers: Record<string, string>;
}
const vectors = file.vectors as unknown as Vector[];
const dayOf = (v: Vector) => new Date(`${v.today}T12:00:00Z`);
const people = (v: Vector) => [...v.form.adults, ...v.form.children];

/** The payload as a client would send it that does not hold back an ID number it knows is wrong. */
function withTypedIds(v: Vector): unknown {
  const payload = structuredClone(v.payload) as { units: Array<{ members: Array<{ key: string; idNumber?: string }> }> };
  const typed = new Map(people(v).map((p) => [p.key, p.idNumber]));
  for (const m of payload.units.flatMap((u) => u.members)) m.idNumber ??= typed.get(m.key)!;
  return payload;
}
const resolvedOf = (v: Vector) => ({ ...file.defaultQuestions, ...v.questions }) as Record<string, ResolvedQuestion>;
const listOf = (v: Vector) => ({ country: v.country, medical: v.includeMedical });
const parse = (v: Vector) => makeValidatedIntakeSchema(v.phoneCode, resolvedOf(v), undefined, dayOf(v), listOf(v)).safeParse(withTypedIds(v));
const paths = (list: Array<{ path: Array<string | number> }>) => [...new Set(list.map((p) => p.path.join('.')))].sort();

describe('intake vectors', () => {
  it('have one name each, and the settings and versions of today', () => {
    expect(new Set(vectors.map((v) => v.name)).size).toBe(vectors.length);
    expect(file.defaultQuestions).toEqual(resolveForm({}, 'staff'));
    expect(file.versions).toMatchObject({ privacy: STAFF_INTAKE_PRIVACY_VERSION, messaging: STAFF_INTAKE_WHATSAPP_WORDING.version });
  });

  it('the schema accepts exactly the vectors with no problems, and intakeProblems lists them all', () => {
    for (const v of vectors) {
      const r = parse(v);
      expect(r.success, v.name).toBe(v.problems.length === 0);
      const found = intakeProblems(withTypedIds(v), { phoneCode: v.phoneCode, resolved: resolvedOf(v), asOf: dayOf(v), list: listOf(v) });
      expect(paths(found), v.name).toEqual(paths(v.problems).map((p) => (p === 'familyType' ? 'familyType' : p)));
    }
  });

  it('splitFamilyUnits gives the expected signer for every minor', () => {
    let minors = 0;
    for (const v of vectors) {
      if (Object.keys(v.signers).length === 0) continue;
      expect(Object.keys(v.signers), v.name).toEqual(people(v).map((p) => p.key));
      const r = parse(v);
      // what the server does with a form it accepts; a form with problems is planned from the answers as they stand, as the preview is
      for (const u of splitFamilyUnits((r.success ? r.data : v.payload) as unknown as IntakeInput, dayOf(v))) {
        for (const m of u.members) {
          const minor = ageOn(m.dob, dayOf(v)) < 18;
          if (minor) minors += 1;
          expect(v.signers[m.key], `${v.name}: ${m.key}`).toBe(minor ? u.headKey : m.key);
        }
      }
    }
    expect(minors).toBeGreaterThan(50);
  });

  it('signers are left out only while a family type, the applicant or a real date of birth is missing', () => {
    const none = vectors.filter((v) => Object.keys(v.signers).length === 0).map((v) => v.name);
    expect(none).toEqual(['a new form with nothing answered', 'a day that does not exist', 'nobody is the applicant']);
  });
});
