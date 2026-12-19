import type { ReactNode } from 'react';
import { t, type StringKey } from './strings';
import type { Lang } from './types';

/** A labelled control with its error. The error is linked with aria-describedby and read out when it appears. */
export function Field({ id, label, error, lang, help, children }: {
  id: string; label: string; error?: StringKey | undefined; lang: Lang; help?: string; children: (a: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => ReactNode;
}) {
  const describedBy = [error ? `${id}-err` : '', help ? `${id}-help` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="apl-field" data-invalid={error ? 'true' : undefined}>
      <label htmlFor={id} className="apl-label">{label}</label>
      {children({ id, 'aria-invalid': Boolean(error), ...(describedBy ? { 'aria-describedby': describedBy } : {}) })}
      {help ? <span id={`${id}-help`} className="apl-help">{help}</span> : null}
      {error ? <span id={`${id}-err`} className="apl-err" role="alert">{t(lang, error)}</span> : null}
    </div>
  );
}

export function Choice({ name, legend, error, lang, options, value, onChange }: {
  name: string; legend: string; error?: StringKey | undefined; lang: Lang; options: ReadonlyArray<{ value: string; label: string }>; value: string | undefined; onChange: (v: string) => void;
}) {
  return (
    <fieldset className="apl-choice" data-invalid={error ? 'true' : undefined} aria-describedby={error ? `${name}-err` : undefined}>
      <legend className="apl-label">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="apl-radio" data-checked={value === o.value ? 'true' : undefined}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
      {error ? <span id={`${name}-err`} className="apl-err" role="alert">{t(lang, error)}</span> : null}
    </fieldset>
  );
}

export function Check({ id, checked, onChange, children, error, lang }: {
  id: string; checked: boolean; onChange: (v: boolean) => void; children: ReactNode; error?: StringKey | undefined; lang: Lang;
}) {
  return (
    <div className="apl-check-wrap" data-invalid={error ? 'true' : undefined}>
      <label className="apl-check" htmlFor={id}>
        <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={error ? `${id}-err` : undefined} />
        <span>{children}</span>
      </label>
      {error ? <span id={`${id}-err`} className="apl-err" role="alert">{t(lang, error)}</span> : null}
    </div>
  );
}
