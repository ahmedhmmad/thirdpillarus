import { useTranslation } from 'react-i18next';
import { Field } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { PillGroup } from '../../ui/PillGroup';
import { EField } from './PersonFields';
import { useQuestionLabel, useQuestionRequired } from './formSettings';
import { Questions } from './Questions';
import { newMedical, type IntakeForm, type MedicalForm } from './model';

const URGENCY = ['routine', 'urgent', 'critical'] as const;

/** Section 5. Only mounted for a user who holds `medical`. `errors` is keyed by the payload path (`medical.persons.0.evacuated`). */
export function Medical({ form, people, country, onChange, errors = {} }: {
  form: IntakeForm; country: string; people: Array<{ key: string; label: string }>; onChange: (update: (prev: IntakeForm['medical']) => IntakeForm['medical']) => void; errors?: Record<string, string>;
}) {
  const { t } = useTranslation();
  const label = useQuestionLabel();
  const req = useQuestionRequired();
  const order = Object.keys(form.medical);
  const answersAt = (key: string) => { const at = `medical.persons.${order.indexOf(key)}.answers.`; return Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(at)).map(([k, v]) => [k.slice(at.length), v])); };
  return (
    <>
      <p className="in-meta">{t('intake.medical.note')}</p>
      {people.map((p) => {
        const m = form.medical[p.key];
        const at = (f: string) => errors[`medical.persons.${order.indexOf(p.key)}.${f}`];
        const set = (patch: Partial<MedicalForm>) => onChange((prev) => ({ ...prev, [p.key]: { ...(prev[p.key] ?? m ?? newMedical()), ...patch } }));
        return (
          <div className="tile" key={p.key}>
            <label className="in-check">
              <input
                type="checkbox"
                checked={Boolean(m)}
                onChange={(e) => {
                  const on = e.target.checked;
                  onChange((prev) => {
                    const next = { ...prev };
                    if (on) next[p.key] = newMedical();
                    else delete next[p.key];
                    return next;
                  });
                }}
              />{' '}
              {t('intake.medical.needs', { name: p.label })}
            </label>
            {m && (
              <>
              <Questions scope="medical" block="medical" facts={{ ...m.answers, country }} answers={m.answers} errors={answersAt(p.key)}
                onAnswer={(q, v) => onChange((prev) => { const was = prev[p.key] ?? m; return { ...prev, [p.key]: { ...was, answers: { ...was.answers, [q]: v } } }; })} />
              <div className="grid">
                <EField id={`med-${p.key}-c`} label={label('medical.condition', t('intake.medical.condition'))} err={at('condition')} required={req('medical.condition', true)}>
                  {(id, a) => <TextInput id={id} {...a} value={m.condition} onValueChange={(v) => set({ condition: v })} />}
                </EField>
                <Field id={`med-${p.key}-u`} label={label('medical.urgency', t('intake.medical.urgency'))}>
                  {(id) => (
                    <select id={id} value={m.urgency} onChange={(e) => set({ urgency: e.target.value })}>
                      {URGENCY.map((u) => <option key={u} value={u}>{t(`intake.medical.urgencies.${u}`)}</option>)}
                    </select>
                  )}
                </Field>
                {country !== 'GZ' && <PillGroup name={`med-${p.key}-e`} legend={label('medical.evacuated', t('intake.medical.evacuated'))} value={m.evacuated ?? ''} err={at('evacuated')} required
                  options={[['yes', t('intake.tri.yes')], ['no', t('intake.tri.no')]]}
                  onChange={(v) => set({ evacuated: v as MedicalForm['evacuated'], ...(v === 'yes' ? {} : { evacuatedOn: '' }) })} />}
                {country !== 'GZ' && m.evacuated === 'yes' && (
                  <EField id={`med-${p.key}-d`} label={label('medical.evacuatedOn', t('intake.medical.evacuatedOn'))} err={at('evacuatedOn')} required>
                    {(fid, a) => <input id={fid} {...a} type="date" dir="ltr" value={m.evacuatedOn ?? ''} onChange={(e) => set({ evacuatedOn: e.target.value })} />}
                  </EField>
                )}
              </div>
              </>
            )}
          </div>
        );
      })}
    </>
  );
}
