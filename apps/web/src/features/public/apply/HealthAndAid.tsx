import { askedNow, type IntakeAnswer, type IntakeAnswers } from '@bms/shared/src/forms/intake-questions';
import { MAX_AID_ENTRIES } from '@bms/shared/src/forms/intake-answers';
import { INTAKE_MEDICAL_URGENCY } from '@bms/shared/src/schemas/families';
import { publicFacts } from '@bms/shared/src/schemas/public-application';
import { Check, Choice, Field, options, Select } from './fields';
import { personLabel, withEntry } from './model';
import { Questions } from './Questions';
import { setFamily } from './StepHousehold';
import type { MedicalPerson, StepProps } from './step';
import { t, tt } from './strings';

/** Who needs medical support, and what. These answers stay in the page's memory: they go up with the application, never with a saved draft. */
export function HealthSection(p: StepProps) {
  const { lang, draft, errors, label, medical, setMedical, form } = p;
  const s = tt(lang);
  const facts = publicFacts(draft, form).family;
  const members = draft.members ?? [];
  const set = (key: string, patch: Partial<MedicalPerson>): void => setMedical(medical.map((x) => (x.personKey === key ? { ...x, ...patch } : x)));
  return (
    <section className="apl-card" aria-labelledby="apl-h-health">
      <h2 id="apl-h-health" className="apl-h2">{t(lang, 'healthTitle')}</h2>
      <Questions {...p} list={askedNow('family', facts, 'medical')} facts={facts} answers={draft.answers?.family} at="answers.family" set={setFamily(p)} />
      {facts.medicalNeed === 'yes' ? (
        <>
          <p className="apl-note">{t(lang, 'healthNote')}</p>
          <fieldset className="apl-choice" data-field="medical" data-invalid={errors.medical ? 'true' : undefined}>
            <legend className="apl-label">{t(lang, 'medicalWhoLabel')}</legend>
            {members.map((m) => (
              <Check key={m.key} id={`needs-${m.key}`} lang={lang} checked={medical.some((x) => x.personKey === m.key)}
                onChange={(on) => { setMedical(on ? [...medical, { personKey: m.key }] : medical.filter((x) => x.personKey !== m.key)); p.blur(); }}>
                <bdi>{personLabel(draft, m, lang)}</bdi>
              </Check>
            ))}
            {errors.medical ? <span className="apl-err" role="alert">{t(lang, errors.medical)}</span> : null}
          </fieldset>
          {members.map((m) => {
            const x = medical.find((y) => y.personKey === m.key);
            if (!x) return null;
            const at = (f: string) => ({ field: `medical.${m.key}.${f}`, lang, error: errors[`medical.${m.key}.${f}`] });
            const id = (f: string) => `med-${m.key}-${f}`;
            const own = { ...x.answers, country: form.country };
            return (
              <div key={m.key} className="apl-sub" role="group" aria-label={personLabel(draft, m, lang)}>
                <h3 className="apl-h3"><bdi>{personLabel(draft, m, lang)}</bdi></h3>
                <Field id={id('condition')} label={label('medical.condition', t(lang, 'condition'))} {...at('condition')}>
                  {(a) => <input {...a} type="text" autoComplete="off" value={x.condition ?? ''} onChange={(e) => set(m.key, { condition: e.target.value })} onBlur={p.blur} maxLength={500} />}
                </Field>
                <Questions {...p} list={askedNow('medical', own)} facts={own} answers={x.answers} at={`medical.${m.key}`} set={(q, v) => set(m.key, { answers: withEntry(x.answers, q, v) })} />
                <Field id={id('urgency')} label={t(lang, 'optional', { label: label('medical.urgency', t(lang, 'urgency')) })} {...at('urgency')}>
                  {(a) => <Select {...a} lang={lang} options={options(s.urgencyOpt, INTAKE_MEDICAL_URGENCY)} value={x.urgency} onChange={(v) => { set(m.key, { urgency: v as MedicalPerson['urgency'] }); p.blur(); }} />}
                </Field>
                {form.country === 'GZ' ? null : (
                  <Choice name={id('evacuated')} legend={label('medical.evacuated', t(lang, 'evacuated'))} {...at('evacuated')} options={options(s.tri, ['yes', 'no'])} row
                    value={x.evacuated === undefined ? undefined : x.evacuated ? 'yes' : 'no'} onChange={(v) => { set(m.key, { evacuated: v === 'yes' }); p.blur(); }} />
                )}
                {x.evacuated && form.country !== 'GZ' ? (
                  <Field id={id('evacuatedOn')} label={label('medical.evacuatedOn', t(lang, 'evacuatedOn'))} {...at('evacuatedOn')}>
                    {(a) => <input {...a} type="date" min="1900-01-01" value={x.evacuatedOn ?? ''} onChange={(e) => set(m.key, { evacuatedOn: e.target.value || undefined })} onBlur={p.blur} />}
                  </Field>
                ) : null}
              </div>
            );
          })}
        </>
      ) : null}
    </section>
  );
}

/** Help the family received from others in the last year, one entry each. */
export function AidSection(p: StepProps) {
  const { lang, draft, errors, update, blur, form } = p;
  const facts = publicFacts(draft, form).family;
  const aid = draft.answers?.aid ?? [];
  const members = draft.members ?? [];
  const write = (next: IntakeAnswers[]): void => update({ answers: { ...draft.answers, aid: next } });
  const set = (i: number) => (id: string, v: IntakeAnswer | undefined): void => write(aid.map((a, j) => (j === i ? withEntry(a, id, v) : a)));
  return (
    <section className="apl-card" aria-labelledby="apl-h-aid">
      <h2 id="apl-h-aid" className="apl-h2">{t(lang, 'aidTitle')}</h2>
      <Questions {...p} list={askedNow('family', facts, 'aid')} facts={facts} answers={draft.answers?.family} at="answers.family" set={(id, v) => {
        const family = withEntry(draft.answers?.family, id, v);
        update({ answers: { ...draft.answers, family, ...(v === 'yes' && aid.length === 0 ? { aid: [{}] } : {}) } });
      }} />
      {facts.aidReceived === 'yes' ? (
        <>
          {aid.map((a, i) => (
            <div key={i} className="apl-sub" role="group" aria-label={t(lang, 'aidEntry', { n: i + 1 })}>
              <h3 className="apl-h3">{t(lang, 'aidEntry', { n: i + 1 })}</h3>
              <Questions {...p} list={askedNow('aid', a)} facts={a} answers={a} at={`answers.aid.${i}`} set={set(i)} />
              <Field id={`given-${i}`} label={t(lang, 'optional', { label: t(lang, 'givenTo') })} lang={lang}>
                {(c) => (
                  <select {...c} value={typeof a.givenTo === 'string' ? a.givenTo : ''} onChange={(e) => { set(i)('givenTo', e.target.value || undefined); blur(); }}>
                    <option value="">{t(lang, 'wholeFamily')}</option>
                    {members.map((m) => <option key={m.key} value={m.key}>{personLabel(draft, m, lang)}</option>)}
                  </select>
                )}
              </Field>
              <button type="button" className="apl-link apl-remove" onClick={() => { write(aid.filter((_x, j) => j !== i)); blur(); }}>{t(lang, 'remove')}</button>
            </div>
          ))}
          {errors['answers.aid'] ? <p className="apl-banner" role="alert" data-field="answers.aid" tabIndex={-1}>{t(lang, errors['answers.aid'])}</p> : null}
          {aid.length < MAX_AID_ENTRIES ? <button type="button" className="apl-add" onClick={() => write([...aid, {}])}>{t(lang, 'aidAdd')}</button> : null}
        </>
      ) : null}
    </section>
  );
}
