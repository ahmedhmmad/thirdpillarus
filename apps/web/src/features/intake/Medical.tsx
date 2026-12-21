import { useTranslation } from 'react-i18next';
import { Field } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { useQuestionLabel } from './formSettings';
import type { IntakeForm } from './model';

const URGENCY = ['routine', 'urgent', 'critical'] as const;

/** Section 5. Only mounted for a user who holds `medical`. */
export function Medical({ form, people, onChange }: { form: IntakeForm; people: Array<{ key: string; label: string }>; onChange: (update: (prev: IntakeForm['medical']) => IntakeForm['medical']) => void }) {
  const { t } = useTranslation();
  const label = useQuestionLabel();
  return (
    <>
      <p className="in-meta">{t('intake.medical.note')}</p>
      {people.map((p) => {
        const m = form.medical[p.key];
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
                    if (on) next[p.key] = { condition: '', urgency: 'routine' };
                    else delete next[p.key];
                    return next;
                  });
                }}
              />{' '}
              {t('intake.medical.needs', { name: p.label })}
            </label>
            {m && (
              <div className="grid">
                <Field id={`med-${p.key}-c`} label={label('medical.condition', t('intake.medical.condition'))}>
                  {(id) => <TextInput id={id} value={m.condition} onValueChange={(v) => onChange((prev) => ({ ...prev, [p.key]: { ...(prev[p.key] ?? m), condition: v } }))} />}
                </Field>
                <Field id={`med-${p.key}-u`} label={label('medical.urgency', t('intake.medical.urgency'))}>
                  {(id) => (
                    <select id={id} value={m.urgency} onChange={(e) => onChange((prev) => ({ ...prev, [p.key]: { ...(prev[p.key] ?? m), urgency: e.target.value } }))}>
                      {URGENCY.map((u) => <option key={u} value={u}>{t(`intake.medical.urgencies.${u}`)}</option>)}
                    </select>
                  )}
                </Field>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
