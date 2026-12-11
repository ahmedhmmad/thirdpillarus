import { useTranslation } from 'react-i18next';
import { HOUSING } from '@bms/shared';
import { Field } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import type { IntakeForm } from './model';
import { Err } from './PersonFields';

export function Address({ form, errors, onChange }: { form: IntakeForm; errors: Record<string, string>; onChange: (patch: Partial<IntakeForm>) => void }) {
  const { t } = useTranslation();
  return (
    <div className="grid">
      <Field id="ad-gov" label={t('intake.address.governorate')}>
        {(id) => (<><TextInput id={id} value={form.governorate} onValueChange={(v) => onChange({ governorate: v })} /><Err k={errors['address.governorate']} /></>)}
      </Field>
      <Field id="ad-area" label={t('intake.address.area')}>
        {(id) => (<><TextInput id={id} value={form.area} onValueChange={(v) => onChange({ area: v })} /><Err k={errors['address.area']} /></>)}
      </Field>
      <Field id="ad-details" label={t('intake.address.details')}>
        {(id) => <TextInput id={id} value={form.details} onValueChange={(v) => onChange({ details: v })} />}
      </Field>
      <Field id="ad-housing" label={t('intake.address.housing')}>
        {(id) => (
          <>
            <select id={id} value={form.housing} onChange={(e) => onChange({ housing: e.target.value })}>
              <option value="">{t('intake.choose')}</option>
              {HOUSING.map((h) => <option key={h} value={h}>{t(`intake.housing.${h}`)}</option>)}
            </select>
            <Err k={errors.housing} />
          </>
        )}
      </Field>
    </div>
  );
}
