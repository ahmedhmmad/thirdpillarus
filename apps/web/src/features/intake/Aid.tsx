import { useTranslation } from 'react-i18next';
import { MAX_AID_ENTRIES } from '@bms/shared';
import { EField, Err } from './PersonFields';
import { Questions } from './Questions';
import type { FormPatch, IntakeForm } from './model';

/** Section 6: what the family received from other charities in the last 12 months, one entry each. */
export function Aid({ form, people, facts, errors, onChange }: {
  form: IntakeForm; people: Array<{ key: string; label: string }>; facts: Record<string, string | string[] | undefined>; errors: Record<string, string>; onChange: (patch: FormPatch) => void;
}) {
  const { t } = useTranslation();
  const at = (i: number) => Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(`answers.aid.${i}.`)).map(([k, v]) => [k.slice(`answers.aid.${i}.`.length), v]));
  const patch = (i: number, id: string, v: string | string[]) => onChange((f) => ({ aid: f.aid.map((a, j) => (j === i ? { ...a, [id]: v } : a)) }));
  return (
    <>
      <Questions scope="family" block="aid" facts={facts} answers={form.answers} errors={{ aidReceived: errors['answers.family.aidReceived'] ?? '' }}
        onAnswer={(id, v) => onChange((f) => ({ answers: { ...f.answers, [id]: v }, ...(v === 'yes' && f.aid.length === 0 ? { aid: [{}] } : {}) }))} />
      {form.answers.aidReceived === 'yes' && (
        <>
          {form.aid.map((a, i) => (
            <fieldset key={i} className="tile" aria-label={t('field.intake.aidN', { n: i + 1 })}>
              <div className="in-person-head">
                <h3>{t('field.intake.aidN', { n: i + 1 })}</h3>
                <button type="button" className="danger compact" onClick={() => onChange((f) => ({ aid: f.aid.filter((_, j) => j !== i) }))}>{t('intake.remove')}</button>
              </div>
              <Questions scope="aid" block="aid" facts={a} answers={a} errors={at(i)} onAnswer={(id, v) => patch(i, id, v)} />
              <div className="grid">
                <EField id={`aid-${i}-for`} label={t('field.intake.aidFor')} err={at(i).givenTo}>
                  {(id, x) => (
                    <select id={id} {...x} value={String(a.givenTo ?? '')} onChange={(e) => patch(i, 'givenTo', e.target.value)}>
                      <option value="">{t('field.intake.aidFamily')}</option>
                      {people.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                    </select>
                  )}
                </EField>
              </div>
            </fieldset>
          ))}
          {form.aid.length < MAX_AID_ENTRIES && <button type="button" className="in-add" onClick={() => onChange((f) => ({ aid: [...f.aid, {}] }))}>{t('field.intake.aidAdd')}</button>}
          <Err k={errors['answers.aid']} />
        </>
      )}
    </>
  );
}
