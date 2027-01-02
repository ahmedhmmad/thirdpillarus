import { askedNow, type IntakeAnswer } from '@bms/shared/src/forms/intake-questions';
import { housingOffered, PARENT_STATUS } from '@bms/shared/src/schemas/families';
import { CARE_LENGTHS, inCare, PUBLIC_FAMILY_TYPES, publicFacts } from '@bms/shared/src/schemas/public-application';
import { Choice, Field, options, Select } from './fields';
import { withEntry } from './model';
import { Questions } from './Questions';
import { complete, type StepInput, type StepProps } from './step';
import { t, tt } from './strings';
import type { Draft } from './types';

/** Sets one answer about the whole family. */
export const setFamily = (p: Pick<StepProps, 'draft' | 'update'>) => (id: string, a: IntakeAnswer | undefined): void => {
  p.update({ answers: { ...p.draft.answers, family: withEntry(p.draft.answers?.family, id, a) } });
};

export function StepHousehold(given: StepInput) {
  const p = complete(given);
  const { lang, draft, errors, update, blur, label } = p;
  const s = tt(lang);
  const single = draft.familyType === 'single_mother' || draft.familyType === 'single_father';
  const facts = publicFacts(draft, p.form).family;
  const pickType = (familyType: Draft['familyType']): void => {
    // the wife a two-parent family starts with goes again when the type changes before she was filled in
    const members = (draft.members ?? []).filter((m) => familyType === 'two_parents' || m.role !== 'spouse' || m.dob || Object.values(m.nameParts ?? {}).some(Boolean));
    update({ familyType, members });
    blur();
  };
  const list = (block: 'home' | 'address' | 'housing' | 'father' | 'care') => (
    <Questions {...p} list={askedNow('family', facts, block)} facts={facts} answers={draft.answers?.family} at="answers.family" set={setFamily(p)} personKey={draft.members?.find((m) => m.role === 'head')?.key} />
  );
  const sayyid = <Choice name="fatherSayyid" legend={t(lang, 'fatherSayyid')} lang={lang} error={errors.fatherSayyid} options={options(s.tri)} value={draft.fatherSayyid} onChange={(v) => { update({ fatherSayyid: v as Draft['fatherSayyid'] }); blur(); }} row />;
  return (
    <>
    <section className="apl-card" aria-labelledby="apl-h-0">
      <h2 id="apl-h-0" className="apl-h2">{s.steps[0]}</h2>
      <Choice
        name="familyType" legend={label('familyType', t(lang, 'familyType'))} lang={lang} error={errors.familyType} value={draft.familyType}
        options={options(s.ft, PUBLIC_FAMILY_TYPES)}
        onChange={(v) => pickType(v as Draft['familyType'])}
      />
      {list('home')}
      <Field id="governorate" label={label('governorate', t(lang, 'governorate'))} lang={lang} error={errors.governorate}>
        {(a) => <input {...a} type="text" autoComplete="address-level1" value={draft.governorate ?? ''} onChange={(e) => update({ governorate: e.target.value })} onBlur={blur} maxLength={200} />}
      </Field>
      <Field id="area" label={label('area', t(lang, 'area'))} lang={lang} error={errors.area}>
        {(a) => <input {...a} type="text" autoComplete="address-level2" value={draft.area ?? ''} onChange={(e) => update({ area: e.target.value })} onBlur={blur} maxLength={200} />}
      </Field>
      <Field id="housing" label={label('housing', t(lang, 'housing'))} lang={lang} error={errors.housing}>
        {(a) => <Select {...a} lang={lang} options={options(s.housingOpt, housingOffered(p.form.displacedHousing ?? true, draft.housing))} value={draft.housing} onChange={(v) => { update({ housing: v as Draft['housing'] }); blur(); }} />}
      </Field>
      {list('address')}
      {list('housing')}
      {single ? (
        <>
          <Field id="otherParentStatus" label={s.otherParent[draft.familyType as 'single_mother' | 'single_father']} lang={lang} error={errors.otherParentStatus}>
            {(a) => <Select {...a} lang={lang} options={options(s.parentStatus, PARENT_STATUS)} value={draft.otherParentStatus} onChange={(v) => { update({ otherParentStatus: v as Draft['otherParentStatus'] }); blur(); }} />}
          </Field>
          {draft.otherParentStatus === 'other' ? (
            <Field id="otherParentExplanation" label={t(lang, 'explain')} lang={lang} error={errors.otherParentExplanation}>
              {(a) => <input {...a} type="text" value={draft.otherParentExplanation ?? ''} onChange={(e) => update({ otherParentExplanation: e.target.value })} onBlur={blur} maxLength={1000} />}
            </Field>
          ) : null}
          {draft.familyType === 'single_mother' ? sayyid : null}
          {list('father')}
        </>
      ) : null}
    </section>
    {inCare(draft) ? <Care {...p} sayyid={sayyid} questions={list('care')} /> : null}
    </>
  );
}

/** A caretaker family: what happened to the children's parents, and the care. */
function Care({ lang, draft, errors, update, blur, sayyid, questions }: StepProps & { sayyid: JSX.Element; questions: JSX.Element }) {
  const s = tt(lang);
  const c = draft.caretaker ?? {};
  const set = (patch: NonNullable<Draft['caretaker']>): void => update({ caretaker: { ...c, ...patch } });
  const at = (f: keyof typeof c) => ({ id: `caretaker-${f}`, field: `caretaker.${f}`, lang, error: errors[`caretaker.${f}`] });
  const line = (f: 'relationship' | 'description' | 'fatherExplanation' | 'motherExplanation', label: string, maxLength: number) => (
    <Field {...at(f)} label={label}>{(a) => <input {...a} type="text" value={c[f] ?? ''} onChange={(e) => set({ [f]: e.target.value })} onBlur={blur} maxLength={maxLength} />}</Field>
  );
  const parent = (who: 'father' | 'mother', label: string) => (
    <>
      <Field {...at(`${who}Status`)} label={label}>
        {(a) => <Select {...a} lang={lang} options={options(s.parentStatus, PARENT_STATUS)} value={c[`${who}Status`]} onChange={(v) => { set({ [`${who}Status`]: v }); blur(); }} />}
      </Field>
      {c[`${who}Status`] === 'other' ? line(`${who}Explanation`, t(lang, 'explain'), 1000) : null}
    </>
  );
  return (
    <section className="apl-card" aria-labelledby="apl-h-care">
      <h2 id="apl-h-care" className="apl-h2">{s.care.title}</h2>
      {draft.familyType === 'kin' ? line('relationship', s.care.relationship, 100) : line('description', s.care.description, 2000)}
      {parent('father', s.otherParent.single_mother)}
      {sayyid}
      {parent('mother', s.otherParent.single_father)}
      <Field {...at('careSince')} label={s.care.careSince}>
        {(a) => <input {...a} type="date" min="1900-01-01" value={c.careSince ?? ''} onChange={(e) => set({ careSince: e.target.value })} onBlur={blur} />}
      </Field>
      <Field {...at('expectedLength')} label={s.care.expectedLength}>
        {(a) => <Select {...a} lang={lang} options={options(s.careLength, CARE_LENGTHS)} value={c.expectedLength} onChange={(v) => { set({ expectedLength: v as typeof c.expectedLength }); blur(); }} />}
      </Field>
      {questions}
      {draft.familyType === 'nonkin' ? <p className="apl-note">{s.care.safeguarding}</p> : null}
    </section>
  );
}
