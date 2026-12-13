import { useTranslation } from 'react-i18next';
import { HOUSING } from '@bms/shared';
import { TextInput } from '../../ui/inputs';
import type { FormPatch, IntakeForm } from './model';
import { EField } from './PersonFields';

export function Address({ form, errors, onChange }: { form: IntakeForm; errors: Record<string, string>; onChange: (patch: FormPatch) => void }) {
  const { t } = useTranslation();
  return (
    <div className="grid">
      <EField id="ad-gov" label={t('intake.address.governorate')} err={errors['address.governorate']} required>
        {(id, a) => <TextInput id={id} {...a} value={form.governorate} onValueChange={(v) => onChange({ governorate: v })} />}
      </EField>
      <EField id="ad-area" label={t('intake.address.area')} err={errors['address.area']} required>
        {(id, a) => <TextInput id={id} {...a} value={form.area} onValueChange={(v) => onChange({ area: v })} />}
      </EField>
      <EField id="ad-details" label={t('intake.address.details')}>
        {(id) => <TextInput id={id} value={form.details} onValueChange={(v) => onChange({ details: v })} />}
      </EField>
      <EField id="ad-housing" label={t('intake.address.housing')} err={errors.housing} required>
        {(id, a) => (
          <select id={id} {...a} value={form.housing} onChange={(e) => onChange({ housing: e.target.value })}>
            <option value="">{t('intake.choose')}</option>
            {HOUSING.map((h) => <option key={h} value={h}>{t(`intake.housing.${h}`)}</option>)}
          </select>
        )}
      </EField>
    </div>
  );
}
