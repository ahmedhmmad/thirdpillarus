import { useTranslation } from 'react-i18next';
import { HOUSING } from '@bms/shared';
import { PillGroup } from '../../ui/PillGroup';
import { TextInput } from '../../ui/inputs';
import type { FormPatch, IntakeForm } from './model';
import { useQuestionLabel, useQuestionRequired } from './formSettings';
import { EField } from './PersonFields';

export function Address({ form, errors, onChange }: { form: IntakeForm; errors: Record<string, string>; onChange: (patch: FormPatch) => void }) {
  const { t } = useTranslation();
  const label = useQuestionLabel();
  const req = useQuestionRequired();
  return (
    <div className="grid">
      <EField id="ad-gov" label={label('governorate', t('intake.address.governorate'))} err={errors['address.governorate']} required>
        {(id, a) => <TextInput id={id} {...a} value={form.governorate} onValueChange={(v) => onChange({ governorate: v })} />}
      </EField>
      <EField id="ad-area" label={label('area', t('intake.address.area'))} err={errors['address.area']} required={req('area', true)}>
        {(id, a) => <TextInput id={id} {...a} value={form.area} onValueChange={(v) => onChange({ area: v })} />}
      </EField>
      <EField id="ad-details" label={label('details', t('intake.address.details'))} err={errors['address.details']} required={req('details', false)}>
        {(id, a) => <TextInput id={id} {...a} value={form.details} onValueChange={(v) => onChange({ details: v })} />}
      </EField>
      <EField id="ad-housing" label={label('housing', t('intake.address.housing'))} err={errors.housing} required={req('housing', true)}>
        {(id, a) => (
          <select id={id} {...a} value={form.housing} onChange={(e) => onChange({ housing: e.target.value })}>
            <option value="">{t('intake.choose')}</option>
            {HOUSING.map((h) => <option key={h} value={h}>{t(`intake.housing.${h}`)}</option>)}
          </select>
        )}
      </EField>
      {form.housing === 'displaced' && (
        <PillGroup name="ad-would-rent" legend={t('intake.address.wouldRent')} value={form.wouldRent} onChange={(v) => onChange({ wouldRent: v as IntakeForm['wouldRent'] })}
          options={[['yes', t('intake.tri.yes')], ['no', t('intake.tri.no')]]} />
      )}
    </div>
  );
}
