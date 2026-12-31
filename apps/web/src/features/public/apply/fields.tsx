import type { ReactNode } from 'react';
import { t, type StringKey } from './strings';
import type { Lang } from './types';

type ControlProps = { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string };

/** A labelled control with its error. The error is linked with aria-describedby and read out when it appears. `field` is its place in the draft, for the list of what is still needed. */
export function Field({ id, field = id, label, error, lang, help, children }: {
  id: string; field?: string; label: string; error?: StringKey | undefined; lang: Lang; help?: string | undefined; children: (a: ControlProps) => ReactNode;
}) {
  const describedBy = [error ? `${id}-err` : '', help ? `${id}-help` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="apl-field" data-field={field} data-invalid={error ? 'true' : undefined}>
      <label htmlFor={id} className="apl-label">{label}</label>
      {children({ id, 'aria-invalid': Boolean(error), ...(describedBy ? { 'aria-describedby': describedBy } : {}) })}
      {help ? <span id={`${id}-help`} className="apl-help">{help}</span> : null}
      {error ? <span id={`${id}-err`} className="apl-err" role="alert">{t(lang, error)}</span> : null}
    </div>
  );
}

export type Option = { value: string; label: string };
export const options = (labels: Record<string, string>, values: readonly string[] = Object.keys(labels)): Option[] => values.map((value) => ({ value, label: labels[value] ?? value }));

export function Select({ value, onChange, options: list, lang, ...a }: ControlProps & { value: string | undefined; onChange: (v: string | undefined) => void; options: readonly Option[]; lang: Lang }) {
  return (
    <select {...a} value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{t(lang, 'choose')}</option>
      {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

/** Radio buttons. `row`: short answers (Yes, No) side by side. */
export function Choice({ name, field = name, legend, error, lang, options: list, value, onChange, row, help }: {
  name: string; field?: string; legend: string; error?: StringKey | undefined; lang: Lang; options: readonly Option[]; value: string | undefined; onChange: (v: string) => void; row?: boolean; help?: string | undefined;
}) {
  return (
    <fieldset className="apl-choice" data-row={row ? 'true' : undefined} data-field={field} data-invalid={error ? 'true' : undefined} aria-describedby={error ? `${name}-err` : undefined}>
      <legend className="apl-label">{legend}</legend>
      <div className="apl-options">
        {list.map((o) => (
          <label key={o.value} className="apl-radio" data-checked={value === o.value ? 'true' : undefined}>
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      {help ? <span className="apl-help">{help}</span> : null}
      {error ? <span id={`${name}-err`} className="apl-err" role="alert">{t(lang, error)}</span> : null}
    </fieldset>
  );
}

export function Check({ id, field = id, checked, onChange, children, error, lang }: {
  id: string; field?: string; checked: boolean; onChange: (v: boolean) => void; children: ReactNode; error?: StringKey | undefined; lang: Lang;
}) {
  return (
    <div className="apl-check-wrap" data-field={field} data-invalid={error ? 'true' : undefined}>
      <label className="apl-check" htmlFor={id}>
        <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={error ? `${id}-err` : undefined} />
        <span>{children}</span>
      </label>
      {error ? <span id={`${id}-err`} className="apl-err" role="alert">{t(lang, error)}</span> : null}
    </div>
  );
}
