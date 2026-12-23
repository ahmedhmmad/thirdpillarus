import { fieldPolicy } from '@bms/shared';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

interface Props {
  code: string;
  settings: Record<string, unknown>;
  pending: boolean;
  save: (patch: Record<string, boolean>) => void;
}

/** The two rules for handing out aid without internet, in the same frame as the messaging settings below it. Each switch saves at once, with the reason given at the top of the form. */
export function FieldSettings({ code, settings, pending, save }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const policy = fieldPolicy(code, settings);
  return (
    <fieldset className="ct-group" disabled={pending}>
      <legend>{t('countries.offlineControls')}</legend>
      {(['hubRequired', 'supervisorPinRequired'] as const).map((key) => (
        <div key={key} className="ct-check-row">
          <label className="ct-check">
            <input type="checkbox" checked={policy[key]} aria-describedby={`${id}-${key}`} onChange={(event) => save({ [key]: event.currentTarget.checked })} />
            <span>{t(`countries.${key}`)}</span>
          </label>
          <small id={`${id}-${key}`} className="ct-hint">{t(`countries.${key}Hint`)}</small>
        </div>
      ))}
      <p className="ct-hint">{t('countries.refreshPackages')}</p>
    </fieldset>
  );
}
