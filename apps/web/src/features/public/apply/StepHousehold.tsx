import { Choice, Field } from './fields';
import type { Errors } from './model';
import { t, tt } from './strings';
import { FAMILY_TYPES, HOUSING, PARENT_STATUS, type Draft, type Lang } from './types';

export function StepHousehold({ lang, draft, errors, update, blur, label }: { lang: Lang; draft: Draft; errors: Errors; update: (p: Partial<Draft>) => void; blur: () => void; label: (id: string, today: string) => string }) {
  const s = tt(lang);
  const single = draft.familyType === 'single_mother' || draft.familyType === 'single_father';
  return (
    <section className="apl-card" aria-labelledby="apl-h-0">
      <h2 id="apl-h-0" className="apl-h2">{s.steps[0]}</h2>
      <Choice
        name="familyType" legend={label('familyType', t(lang, 'familyType'))} lang={lang} error={errors.familyType} value={draft.familyType}
        options={FAMILY_TYPES.map((v) => ({ value: v, label: s.ft[v] }))}
        onChange={(v) => { update({ familyType: v as Draft['familyType'] }); blur(); }}
      />
      <Field id="governorate" label={label('governorate', t(lang, 'governorate'))} lang={lang} error={errors.governorate}>
        {(a) => <input {...a} type="text" autoComplete="address-level1" value={draft.governorate ?? ''} onChange={(e) => update({ governorate: e.target.value })} onBlur={blur} maxLength={200} />}
      </Field>
      <Field id="area" label={label('area', t(lang, 'area'))} lang={lang} error={errors.area}>
        {(a) => <input {...a} type="text" autoComplete="address-level2" value={draft.area ?? ''} onChange={(e) => update({ area: e.target.value })} onBlur={blur} maxLength={200} />}
      </Field>
      <Field id="details" label={label('details', t(lang, 'details'))} lang={lang} error={errors.details}>
        {(a) => <input {...a} type="text" autoComplete="street-address" value={draft.details ?? ''} onChange={(e) => update({ details: e.target.value })} onBlur={blur} maxLength={500} />}
      </Field>
      <Field id="housing" label={label('housing', t(lang, 'housing'))} lang={lang} error={errors.housing}>
        {(a) => (
          <select {...a} value={draft.housing ?? ''} onChange={(e) => { update({ housing: (e.target.value || undefined) as Draft['housing'] }); blur(); }}>
            <option value="">{t(lang, 'choose')}</option>
            {HOUSING.map((v) => <option key={v} value={v}>{s.housingOpt[v]}</option>)}
          </select>
        )}
      </Field>
      {draft.housing === 'displaced' ? (
        <Choice
          name="wouldRent" legend={t(lang, 'wouldRent')} lang={lang} value={draft.wouldRent === undefined ? undefined : draft.wouldRent ? 'yes' : 'no'}
          options={[{ value: 'yes', label: t(lang, 'yes') }, { value: 'no', label: t(lang, 'no') }]} onChange={(v) => { update({ wouldRent: v === 'yes' }); blur(); }}
        />
      ) : null}
      {single ? (
        <>
          <Field id="otherParentStatus" label={s.otherParent[draft.familyType as 'single_mother' | 'single_father']} lang={lang} error={errors.otherParentStatus}>
            {(a) => (
              <select {...a} value={draft.otherParentStatus ?? ''} onChange={(e) => { update({ otherParentStatus: (e.target.value || undefined) as Draft['otherParentStatus'] }); blur(); }}>
                <option value="">{t(lang, 'choose')}</option>
                {PARENT_STATUS.map((v) => <option key={v} value={v}>{s.parentStatus[v]}</option>)}
              </select>
            )}
          </Field>
          {draft.otherParentStatus === 'other' ? (
            <Field id="otherParentExplanation" label={t(lang, 'explain')} lang={lang} error={errors.otherParentExplanation}>
              {(a) => <input {...a} type="text" value={draft.otherParentExplanation ?? ''} onChange={(e) => update({ otherParentExplanation: e.target.value })} onBlur={blur} maxLength={1000} />}
            </Field>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
