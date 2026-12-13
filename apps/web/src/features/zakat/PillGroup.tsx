import { useTranslation } from 'react-i18next';

/**
 * A choice drawn as pills (ZakatAssessment.dc.html, WakalahForm.dc.html) but kept as real radios in a fieldset,
 * so arrow keys, labels and the group's accessible name keep working. `value` '' means nothing chosen yet.
 */
export function PillGroup({ name, legend, value, options, onChange, err }: {
  name: string; legend: string; value: string; options: Array<[string, string]>; onChange: (v: string) => void; err?: string | undefined;
}) {
  const { t } = useTranslation();
  const errId = `${name}-err`;
  return (
    <fieldset className="zk-group" aria-invalid={err ? true : undefined} aria-describedby={err ? errId : undefined}>
      <legend>{legend}</legend>
      <div className="zk-choices">
        {options.map(([v, l]) => (
          <label key={v} className="zk-choice"><input type="radio" name={name} value={v} checked={value === v} onChange={() => onChange(v)} /><span>{l}</span></label>
        ))}
      </div>
      {err && <span id={errId} role="alert" className="field-error">{t(err)}</span>}
    </fieldset>
  );
}
