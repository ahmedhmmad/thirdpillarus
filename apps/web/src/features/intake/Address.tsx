import { useTranslation } from 'react-i18next';
import { housingOffered } from '@bms/shared';
import { TextInput } from '../../ui/inputs';
import type { FormPatch, IntakeForm } from './model';
import { useQuestionLabel, useQuestionRequired } from './formSettings';
import { EField } from './PersonFields';
import { Questions } from './Questions';
import type { DocForm } from './model';
import type { IntakeFacts } from '@bms/shared';

export function Address({ displaced, form, facts, errors, listErrors, onChange, onDoc }: {
  /** The country offers "displaced, shelter or tent". */
  displaced: boolean; form: IntakeForm; facts: IntakeFacts; errors: Record<string, string>; listErrors: Record<string, string>; onChange: (patch: FormPatch) => void; onDoc: (id: string, d: DocForm) => void;
}) {
  const { t } = useTranslation();
  const label = useQuestionLabel();
  const req = useQuestionRequired();
  const answer = (id: string, v: string | string[]) => onChange((f) => ({ answers: { ...f.answers, [id]: v } }));
  return (
    <>
    <div className="grid">
      <EField id="ad-gov" label={label('governorate', t('intake.address.governorate'))} err={errors['address.governorate']} required>
        {(id, a) => <TextInput id={id} {...a} value={form.governorate} onValueChange={(v) => onChange({ governorate: v })} />}
      </EField>
      <EField id="ad-area" label={label('area', t('intake.address.area'))} err={errors['address.area']} required={req('area', true)}>
        {(id, a) => <TextInput id={id} {...a} value={form.area} onValueChange={(v) => onChange({ area: v })} />}
      </EField>
    </div>
    <Questions scope="family" block="address" facts={facts} answers={form.answers} errors={listErrors} onAnswer={answer} />
    <div className="grid">
      <EField id="ad-housing" label={label('housing', t('intake.address.housing'))} err={errors.housing} required={req('housing', true)}>
        {(id, a) => (
          <select id={id} {...a} value={form.housing} onChange={(e) => onChange({ housing: e.target.value })}>
            <option value="">{t('intake.choose')}</option>
            {housingOffered(displaced, form.housing).map((h) => <option key={h} value={h}>{t(`intake.housing.${h}`)}</option>)}
          </select>
        )}
      </EField>
    </div>
    <Questions scope="family" block="housing" facts={facts} answers={form.answers} errors={listErrors} onAnswer={answer} owner={form.adults[0]?.key ?? ''} docs={form.adults[0]?.docs ?? {}} onDoc={onDoc} />
    </>
  );
}
