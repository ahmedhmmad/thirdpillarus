import { fieldPolicy } from '@bms/shared';
import { useTranslation } from 'react-i18next';

interface Props {
  code: string;
  settings: Record<string, unknown>;
  pending: boolean;
  save: (patch: Record<string, boolean>) => void;
}

export function FieldSettings({ code, settings, pending, save }: Props) {
  const { t } = useTranslation();
  const policy = fieldPolicy(code, settings);
  return (
    <fieldset disabled={pending}>
      <legend>{t('countries.offlineControls')}</legend>
      {(['hubRequired', 'supervisorPinRequired'] as const).map((key) => (
        <label key={key} className="ct-option">
          <input type="checkbox" checked={policy[key]} onChange={(event) => save({ [key]: event.currentTarget.checked })} />
          {t(`countries.${key}`)}
        </label>
      ))}
      <p>{t('countries.refreshPackages')}</p>
    </fieldset>
  );
}
