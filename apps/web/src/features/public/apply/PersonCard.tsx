import { askedNow, type IntakeAnswer, type IntakeBlock, type IntakeFacts } from '@bms/shared/src/forms/intake-questions';
import { DOC_MISSING_REASONS, MAX_NAME_PART, PARENT_STATUS, SCHOOLING } from '@bms/shared/src/schemas/families';
import { inCare, knownGender, PUBLIC_ADULT_RELATIONS, PUBLIC_CHILD_RELATIONS, PUBLIC_WEALTH_FIELDS } from '@bms/shared/src/schemas/public-application';
import { Check, Choice, Field, options, Select } from './fields';
import { ASKED_NAME_PARTS, fifteen, personLabel, withEntry } from './model';
import { Questions } from './Questions';
import type { StepProps } from './step';
import { t, tt } from './strings';
import type { Draft, Member } from './types';

export function PersonCard({ index: i, facts, ...p }: StepProps & { index: number; facts: IntakeFacts }) {
  const { lang, draft, errors, update, blur, label } = p;
  const s = tt(lang);
  const members = draft.members ?? [];
  const m = members[i]!;
  const head = m.role === 'head';
  const child = m.role === 'child';
  const e = (f: string) => errors[`members.${i}.${f}`];
  const at = (f: string) => ({ field: `members.${i}.${f}`, lang, error: e(f) });
  const set = (patch: Partial<Member>): void => update({ members: members.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const pick = (patch: Partial<Member>): void => { set(patch); blur(); };
  const setFather = (patch: Partial<NonNullable<Member['father']>>): void => set({ father: { ...m.father, ...patch } });
  const setAnswer = (id: string, a: IntakeAnswer | undefined): void => {
    update({ answers: { ...draft.answers, people: { ...draft.answers?.people, [m.key]: withEntry(draft.answers?.people?.[m.key], id, a) } } });
  };
  const list = (...blocks: IntakeBlock[]) => (
    <Questions {...p} list={blocks.flatMap((b) => askedNow('person', facts, b))} facts={facts} answers={draft.answers?.people?.[m.key]} at={`answers.people.${m.key}`} set={setAnswer} personKey={m.key} />
  );
  const remove = (): void => {
    update({ members: members.filter((x) => x !== m), documents: (draft.documents ?? []).filter((d) => d.personKey !== m.key), answers: { ...draft.answers, people: withEntry(draft.answers?.people, m.key, undefined) } });
    p.setMedical(p.medical.filter((x) => x.personKey !== m.key));
    blur();
  };

  // a wife is the spouse in a two-parent family; a couple without children, or of caretakers, has either
  const applicant = members.find((x) => x.role === 'head');
  const spouse = draft.familyType === 'two_parents' ? ['wife', 'co_wife'] : draft.familyType === 'no_children' || inCare(draft) ? (applicant?.gender === 'female' ? ['husband'] : ['wife', 'co_wife']) : [];
  const relations = child ? PUBLIC_CHILD_RELATIONS.filter((r) => !inCare(draft) || !['son', 'daughter', 'stepchild'].includes(r) || m.relation === r) : PUBLIC_ADULT_RELATIONS.filter((r) => !['husband', 'wife', 'co_wife'].includes(r) || spouse.includes(r) || m.relation === r);
  const fixedMarital = draft.familyType === 'two_parents' && (head || m.role === 'spouse');
  const own = facts.ownFather;
  const others = members.filter((x) => x.key !== m.key && x.role === 'child' && x.relation && !['son', 'daughter'].includes(x.relation) && !x.father?.sameAs && (x.father?.status || x.father?.sayyid));
  const idKept = m.idLast4 && m.idNumber === undefined;
  return (
    <section className="apl-card" aria-labelledby={`apl-p-${i}`}>
      <h2 id={`apl-p-${i}`} className="apl-h2">{head ? t(lang, 'you') : personLabel(draft, m, lang)}</h2>
      {head ? null : (
        <Field id={`role-${i}`} label={label('member.role', t(lang, 'role'))} {...at('relation')}>
          {(a) => <Select {...a} lang={lang} options={options(s.relation, relations)} value={m.relation} onChange={(v) => pick({ relation: v as Member['relation'], ...(v === 'stepchild' ? {} : { parentKey: undefined }) })} />}
        </Field>
      )}
      <fieldset className="apl-name">
        <legend className="apl-label">{label('member.name', t(lang, 'fullName'))}</legend>
        {ASKED_NAME_PARTS.map((n) => (
          <Field key={n} id={`name-${n}-${i}`} label={s.nameParts[n]} {...at(`nameParts.${n}`)}>
            {(a) => <input {...a} type="text" autoComplete="off" value={m.nameParts?.[n] ?? ''} onChange={(ev) => set({ nameParts: { ...m.nameParts, [n]: ev.target.value } })} onBlur={blur} maxLength={MAX_NAME_PART} />}
          </Field>
        ))}
      </fieldset>
      <Field id={`dob-${i}`} label={label('member.dob', t(lang, 'dob'))} {...at('dob')}>
        {(a) => <input {...a} type="date" min="1900-01-01" value={m.dob ?? ''} onChange={(ev) => set({ dob: ev.target.value })} onBlur={blur} />}
      </Field>
      {knownGender(draft, m) ? null : (
        <Choice name={`gender-${i}`} legend={label('member.gender', t(lang, 'gender'))} {...at('gender')} value={m.gender} row
          options={[{ value: 'female', label: t(lang, 'female') }, { value: 'male', label: t(lang, 'male') }]} onChange={(v) => pick({ gender: v as Member['gender'] })} />
      )}
      {child ? null : (
        <>
          {idKept ? (
            <div className="apl-idkept">
              <span dir="auto">{t(lang, 'idKept', { last4: m.idLast4! })}</span>
              <button type="button" className="apl-link" onClick={() => set({ idNumber: '' })}>{t(lang, 'idChange')}</button>
            </div>
          ) : m.noIdReason === undefined ? (
            <Field id={`id-${i}`} label={label('member.idNumber', t(lang, 'idNumber'))} {...at('idNumber')} help={t(lang, 'idHelp')}>
              {(a) => <input {...a} type="text" inputMode="text" autoComplete="off" dir="ltr" value={m.idNumber ?? ''} onChange={(ev) => set({ idNumber: ev.target.value })} onBlur={blur} maxLength={40} />}
            </Field>
          ) : (
            <Field id={`noid-${i}`} label={t(lang, 'noIdReason')} {...at('idNumber')}>
              {(a) => <Select {...a} lang={lang} options={options(s.reasons, DOC_MISSING_REASONS)} value={m.noIdReason} onChange={(v) => pick({ noIdReason: (v ?? 'other') as Member['noIdReason'] })} />}
            </Field>
          )}
          {idKept ? null : <Check id={`noid-box-${i}`} lang={lang} checked={m.noIdReason !== undefined} onChange={(on) => pick(on ? { noIdReason: 'never_had', idNumber: '' } : { noIdReason: undefined })}>{t(lang, 'noId')}</Check>}
          {head ? null : (
            <Field id={`phone-${i}`} label={label('phone', t(lang, 'phone'))} {...at('phone')}>
              {(a) => <input {...a} type="tel" inputMode="tel" autoComplete="off" dir="ltr" value={m.phone ?? ''} onChange={(ev) => set({ phone: ev.target.value })} onBlur={blur} maxLength={40} />}
            </Field>
          )}
        </>
      )}
      {fixedMarital || (child && !fifteen(m.dob)) ? null : (
        <Field id={`marital-${i}`} label={child ? t(lang, 'optional', { label: label('member.maritalStatus', t(lang, 'marital')) }) : label('member.maritalStatus', t(lang, 'marital'))} {...at('maritalStatus')}>
          {(a) => <Select {...a} lang={lang} options={options(s.maritalOpt)} value={m.maritalStatus} onChange={(v) => pick({ maritalStatus: v as Member['maritalStatus'] })} />}
        </Field>
      )}
      <Choice name={`muslim-${i}`} legend={label('member.muslim', t(lang, 'muslim'))} {...at('muslim')} options={options(s.tri)} value={m.muslim} onChange={(v) => pick({ muslim: v as Member['muslim'] })} row />
      {child ? null : <Choice name={`sayyid-${i}`} legend={label('member.sayyid', t(lang, 'sayyid'))} {...at('sayyid')} options={options(s.tri)} value={m.sayyid} onChange={(v) => pick({ sayyid: v as Member['sayyid'] })} row />}
      {child ? (
        <Field id={`school-${i}`} label={label('member.schooling', t(lang, 'school'))} {...at('schooling')}>
          {(a) => <Select {...a} lang={lang} options={options(s.schoolOpt, SCHOOLING)} value={m.schooling} onChange={(v) => pick({ schooling: v as Member['schooling'] })} />}
        </Field>
      ) : null}
      {list('adult', 'child')}
      <Choice name={`wealth-${i}`} legend={label('member.hasWealth', t(lang, 'hasWealth'))} {...at('hasWealth')} options={options(s.tri, ['yes', 'no'])} value={m.hasWealth} onChange={(v) => pick({ hasWealth: v as Member['hasWealth'] })} row />
      {m.hasWealth === 'yes' ? (
        <>
          <p className="apl-help">{t(lang, 'wealthHelp', { currency: p.form.currency })}</p>
          {PUBLIC_WEALTH_FIELDS.map((w) => {
            const text = label(`wealth.${w}`, s.wealth[w]);
            return (
              <Field key={w} id={`${w}-${i}`} label={w === 'monthlyIncome' || w === 'cash' ? text : t(lang, 'optional', { label: text })} {...at(`wealth.${w}`)}>
                {(a) => <input {...a} type="text" inputMode="decimal" autoComplete="off" value={m.wealth?.[w] ?? ''} onChange={(ev) => set({ wealth: { ...m.wealth, [w]: ev.target.value } })} onBlur={blur} maxLength={15} />}
              </Field>
            );
          })}
        </>
      ) : null}
      {m.relation === 'stepchild' ? (
        <Field id={`parent-${i}`} label={t(lang, 'stepParent')} {...at('parentKey')}>
          {(a) => <Select {...a} lang={lang} options={[...members.filter((x) => x.role !== 'child').map((x) => ({ value: x.key, label: personLabel(draft, x, lang) })), { value: 'none', label: t(lang, 'noneOfThem') }]} value={m.parentKey} onChange={(v) => pick({ parentKey: v })} />}
        </Field>
      ) : null}
      {own === 'ask' || own === 'shared' ? (
        <>
          {draft.familyType === 'single_mother' || others.length > 0 || own === 'shared' ? (
            <Field id={`same-${i}`} label={t(lang, 'sameFather')} lang={lang}>
              {(a) => (
                <select {...a} value={m.father?.sameAs ?? ''} onChange={(ev) => { setFather({ sameAs: ev.target.value || undefined }); blur(); }}>
                  <option value="">{t(lang, 'sameFatherNo')}</option>
                  {draft.familyType === 'single_mother' ? <option value="family">{t(lang, 'sameFatherFamily')}</option> : null}
                  {others.map((x) => <option key={x.key} value={x.key}>{t(lang, 'sameFatherAs', { name: personLabel(draft, x, lang) })}</option>)}
                </select>
              )}
            </Field>
          ) : null}
          {own === 'ask' ? <OwnFather m={m} i={i} set={setFather} at={at} lang={lang} blur={blur} /> : null}
          {list('father')}
        </>
      ) : null}
      {list('orphan', 'married')}
      <h3 className="apl-h3">{t(lang, 'docsTitle')}</h3>
      {head ? <p className="apl-note">{t(lang, 'docsHelp')}</p> : null}
      {list('documents')}
      {head || fixedMarital ? null : <button type="button" className="apl-link apl-remove" onClick={remove}>{t(lang, 'remove')}</button>}
    </section>
  );
}

function OwnFather({ m, i, set, at, lang, blur }: {
  m: Member; i: number; set: (p: Partial<NonNullable<Member['father']>>) => void; at: (f: string) => { field: string; lang: StepProps['lang']; error: StepProps['errors'][string] | undefined }; lang: StepProps['lang']; blur: () => void;
}) {
  const s = tt(lang);
  return (
    <>
      <Choice name={`fsayyid-${i}`} legend={t(lang, 'fatherSayyid')} {...at('father.sayyid')} options={options(s.tri)} value={m.father?.sayyid} onChange={(v) => { set({ sayyid: v as Draft['fatherSayyid'] }); blur(); }} row />
      <Field id={`fstatus-${i}`} label={t(lang, 'fatherStatus')} {...at('father.status')}>
        {(a) => <Select {...a} lang={lang} options={options(s.parentStatus, PARENT_STATUS)} value={m.father?.status} onChange={(v) => { set({ status: v as Draft['otherParentStatus'] }); blur(); }} />}
      </Field>
      {m.father?.status === 'other' ? (
        <Field id={`fexplain-${i}`} label={t(lang, 'explain')} {...at('father.explanation')}>
          {(a) => <input {...a} type="text" value={m.father?.explanation ?? ''} onChange={(ev) => set({ explanation: ev.target.value })} onBlur={blur} maxLength={1000} />}
        </Field>
      ) : null}
    </>
  );
}
