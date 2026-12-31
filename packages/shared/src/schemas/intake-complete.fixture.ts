import { intakeFamilyFacts, ownFather, intakePersonFacts } from '../forms/intake-answers';
import { askedNow, INTAKE_CHOICES, isNeeded, type DocumentAnswer, type IntakeAnswer, type IntakeAnswers, type IntakeFacts, type IntakeQuestion, type IntakeScope } from '../forms/intake-questions';
import type { IntakeInput } from './families';

type Loose = Record<string, unknown>;
type LooseMember = Loose & { key: string; roleInHousehold: string; dob: string };
const isChild = (m: LooseMember) => m.roleInHousehold === 'child' || m.roleInHousehold === 'other_child';

function sample(q: IntakeQuestion): IntakeAnswer {
  if (q.type === 'multi') return [Object.keys(INTAKE_CHOICES[q.choices!]!)[0]!];
  // "No" keeps a sample from opening more questions
  if (q.type === 'choice') return q.choices === 'yesNo' ? 'no' : Object.keys(INTAKE_CHOICES[q.choices!]!)[0]!;
  return { text: 'Test', phone: '+970599000000', count: '0', amount: '0', date: '2020-01-01' }[q.type as 'text'];
}

let n = 0;
/**
 * Tests: a registration about something else, with every required question it leaves out answered. What the test gives stays as given.
 * Documents are marked "being issued" unless the test attaches them. Pass `documents: []` handling to the test itself when it is about them.
 */
export function completeIntake<T extends Loose>(payload: T, o: { country: string; medical?: boolean; phones?: boolean }): T {
  const v = structuredClone(payload) as Loose & {
    units: Array<{ headKey: string; members: LooseMember[] }>; children?: Array<Loose & { personKey: string }>;
    answers?: { family?: IntakeAnswers; people?: Record<string, IntakeAnswers>; aid?: IntakeAnswers[] }; documents?: DocumentAnswer[];
    medical?: { persons?: Array<Loose & { personKey: string; answers?: IntakeAnswers }> };
  };
  const members = v.units.flatMap((u) => u.members);
  const applicant = v.units[0]!.headKey;
  v.children ??= [];
  const answers = { family: { ...v.answers?.family }, people: { ...v.answers?.people }, aid: [...(v.answers?.aid ?? [])] };
  v.answers = answers;
  v.documents ??= [];
  for (const m of members) {
    if (isChild(m)) {
      m.relationToHead ??= m.roleInHousehold === 'other_child' ? 'grandchild' : 'son';
      let c = v.children.find((x) => x.personKey === m.key);
      if (!c) v.children.push((c = { personKey: m.key }));
      c.schooling ??= 'too_young';
      const own = ownFather(v as unknown as IntakeInput, m as never);
      if (own === 'unset') c.father = {};
      if (own === 'ask' || own === 'unset') c.father = { sayyid: 'no', status: { status: 'unknown' }, ...(c.father as Loose) };
    } else {
      if (m.key !== applicant) m.relationToHead ??= m.roleInHousehold === 'spouse' ? 'wife' : 'other_male_relative';
      if (!m.phone) m.phone = `+97059${String(8_000_000 + (n += 1))}`;
      m.maritalStatus ??= 'single';
    }
    m.wealth ??= { currency: 'USD', monthlyIncome: '0', cash: '0', gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' };
  }
  const kids = members.filter(isChild).length;
  answers.family = { adultsInHome: String(members.length - kids), ...(kids ? { ownChildren: String(kids), otherChildren: '0' } : {}), medicalNeed: v.medical?.persons?.length ? 'yes' : 'no', aidReceived: answers.aid.length ? 'yes' : 'no', ...answers.family };
  const fill = (scope: IntakeScope, facts: () => IntakeFacts, into: IntakeAnswers, owner: string) => {
    for (let again = true; again;) {
      again = false;
      for (const q of askedNow(scope, facts())) {
        if (!isNeeded(q, facts())) continue;
        if (q.type === 'file') {
          if (!v.documents!.some((d) => d.personKey === owner && d.question === q.id)) v.documents!.push({ personKey: owner, question: q.id, state: 'missing', reason: 'being_issued' });
        } else if (into[q.id] === undefined) { into[q.id] = sample(q); again = true; }
      }
    }
  };
  fill('family', () => intakeFamilyFacts(v as unknown as IntakeInput, o.country), answers.family, applicant);
  for (const m of members) {
    const a = (answers.people[m.key] = { ...answers.people[m.key] });
    fill('person', () => intakePersonFacts(v as unknown as IntakeInput, m as never, o.country), a, m.key);
  }
  for (const p of v.medical?.persons ?? []) {
    p.condition ||= 'Test';
    const a = (p.answers = { ...p.answers });
    fill('medical', () => ({ ...a, country: o.country }), a, p.personKey);
  }
  for (const a of answers.aid) fill('aid', () => a, a, applicant);
  return v as unknown as T;
}
