import { useTranslation } from 'react-i18next';

/**
 * A choice drawn as pills (Intake.dc.html, ZakatAssessment.dc.html, WakalahForm.dc.html) but kept as real radios in a
 * fieldset, so arrow keys, labels and the group's accessible name (the legend) keep working. `value` '' means nothing
 * chosen yet. `required` marks the legend and sets the radios' native `required`, which tells screen readers; use it only
 * in a `noValidate` form, so the browser never blocks a submit on it. `err` is an i18n key.
 */
export function PillGroup({ name, legend, value, options, onChange, err, required, hideLegend }: {
  name: string; legend: string; value: string; options: ReadonlyArray<readonly [string, string]>; onChange: (v: string) => void; err?: string | undefined; required?: boolean; hideLegend?: boolean;
}) {
  const { t } = useTranslation();
  const errId = `${name}-err`;
  return (
    <fieldset className="pill-group" aria-invalid={err ? true : undefined} aria-describedby={err ? errId : undefined}>
      <legend className={hideLegend ? 'visually-hidden' : undefined}>
        {legend}
        {required && <span className="required" aria-hidden="true" />}
      </legend>
      <div className="pill-choices">
        {options.map(([v, l]) => (
          <label key={v} className="pill-choice"><input type="radio" name={name} value={v} checked={value === v} required={required} onChange={() => onChange(v)} /><span>{l}</span></label>
        ))}
      </div>
      {err && <span id={errId} role="alert" className="field-error">{t(err)}</span>}
    </fieldset>
  );
}
