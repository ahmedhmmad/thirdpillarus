import { askedNow, type IntakeAnswer } from '@bms/shared/src/forms/intake-questions';
import { housingOffered, PARENT_STATUS } from '@bms/shared/src/schemas/families';
import { PUBLIC_FAMILY_TYPES, publicFacts } from '@bms/shared/src/schemas/public-application';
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
  const list = (block: 'home' | 'address' | 'housing' | 'father') => (
    <Questions {...p} list={askedNow('family', facts, block)} facts={facts} answers={draft.answers?.family} at="answers.family" set={setFamily(p)} personKey={draft.members?.find((m) => m.role === 'head')?.key} />
  );
  return (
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
          {draft.familyType === 'single_mother' ? (
            <Choice name="fatherSayyid" legend={t(lang, 'fatherSayyid')} lang={lang} error={errors.fatherSayyid} options={options(s.tri)} value={draft.fatherSayyid} onChange={(v) => { update({ fatherSayyid: v as Draft['fatherSayyid'] }); blur(); }} row />
          ) : null}
          {list('father')}
        </>
      ) : null}
    </section>
  );
}
