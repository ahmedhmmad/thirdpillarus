import { choiceLabel, INTAKE_CHOICES, isNeeded, type IntakeAnswer, type IntakeAnswers, type IntakeFacts, type IntakeQuestion } from '@bms/shared/src/forms/intake-questions';
import { DocumentField } from './DocumentField';
import { Check, Choice, Field, Select } from './fields';
import type { StepProps } from './step';
import { t } from './strings';

/** The questions of the shared list that apply now (askedNow), each drawn by its type. `at` is where their answers are in the draft. */
export function Questions({ list, facts, answers, at, set, personKey, ...p }: StepProps & {
  list: readonly IntakeQuestion[]; facts: IntakeFacts; answers: IntakeAnswers | undefined; at: string; set: (id: string, a: IntakeAnswer | undefined) => void;
  /** Whose documents these are. */
  personKey?: string | undefined;
}) {
  const { lang, errors, blur } = p;
  return (
    <>
      {list.map((q) => {
        if (q.type === 'file') return personKey ? <DocumentField key={q.id} q={q} needed={isNeeded(q, facts)} personKey={personKey} {...p} /> : null;
        const field = `${at}.${q.id}`;
        const id = field.replace(/\./g, '-');
        const said = q.label[lang];
        const label = isNeeded(q, facts) || said.includes(t(lang, 'optional', { label: '' }).trim()) ? said : t(lang, 'optional', { label: said });
        const value = answers?.[q.id];
        const one = typeof value === 'string' ? value : undefined;
        const common = { field, lang, error: errors[field], help: q.help?.[lang] };
        const choices = Object.keys(INTAKE_CHOICES[q.choices ?? ''] ?? {}).map((v) => ({ value: v, label: choiceLabel(q.id, v, lang) }));
        const pick = (v: string | undefined): void => { set(q.id, v); blur(); };
        if (q.type === 'multi') {
          const chosen = Array.isArray(value) ? value : [];
          return (
            <fieldset key={q.id} className="apl-choice" data-field={field} data-invalid={common.error ? 'true' : undefined}>
              <legend className="apl-label">{label}</legend>
              {choices.map((c) => (
                <Check key={c.value} id={`${id}-${c.value}`} lang={lang} checked={chosen.includes(c.value)} onChange={(on) => { set(q.id, on ? [...chosen, c.value] : chosen.filter((x) => x !== c.value)); blur(); }}>{c.label}</Check>
              ))}
              {common.error ? <span className="apl-err" role="alert">{t(lang, common.error)}</span> : null}
            </fieldset>
          );
        }
        if (q.choices === 'yesNo') return <Choice key={q.id} name={id} legend={label} options={choices} value={one} onChange={pick} row {...common} />;
        return (
          <Field key={q.id} id={id} label={label} {...common}>
            {(a) => q.type === 'choice'
              ? <Select {...a} lang={lang} options={choices} value={one} onChange={pick} />
              : (
                <input
                  {...a} value={one ?? ''} onChange={(e) => set(q.id, e.target.value)} onBlur={blur} autoComplete="off"
                  {...(q.type === 'date' ? { type: 'date', min: '1900-01-01' }
                    : q.type === 'phone' ? { type: 'tel', dir: 'ltr', maxLength: 40 }
                    : q.type === 'text' ? { type: 'text', maxLength: 500 }
                    : { type: 'text', inputMode: q.type === 'count' ? 'numeric' as const : 'decimal' as const, maxLength: 15 })}
                />
              )}
          </Field>
        );
      })}
    </>
  );
}
