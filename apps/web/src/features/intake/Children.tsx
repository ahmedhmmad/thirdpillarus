import { useTranslation } from 'react-i18next';
import { PARENT_STATUS } from '@bms/shared';
import { Field } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { newPerson, type IntakeForm, type PersonForm, type StatusForm } from './model';
import { Err, PersonFields } from './PersonFields';
import type { Badge } from './zakat';

function StatusFields({ idp, label, value, onChange, errors }: { idp: string; label: string; value: StatusForm; onChange: (v: StatusForm) => void; errors: Record<string, string> }) {
  const { t } = useTranslation();
  return (
    <div className="grid">
      <Field id={`${idp}-status`} label={label}>
        {(id) => (
          <>
            <select id={id} value={value.status} onChange={(e) => onChange({ ...value, status: e.target.value as StatusForm['status'] })}>
              <option value="">{t('intake.choose')}</option>
              {PARENT_STATUS.map((s) => <option key={s} value={s}>{t(`intake.parentStatus.${s}`)}</option>)}
            </select>
            <Err k={errors[`${idp}.status`]} />
          </>
        )}
      </Field>
      {value.status === 'other' && (
        <Field id={`${idp}-explain`} label={t('intake.parentStatus.explain')}>
          {(id) => (<><TextInput id={id} value={value.explanation} onValueChange={(v) => onChange({ ...value, explanation: v })} /><Err k={errors[`${idp}.explanation`]} /></>)}
        </Field>
      )}
    </div>
  );
}

interface Props {
  form: IntakeForm;
  onChange: (patch: Partial<IntakeForm>) => void;
  memberErrors: (key: string) => Record<string, string>;
  errors: Record<string, string>;
  badgeOf: (p: PersonForm) => Badge;
  others: Array<{ key: string; label: string }>;
  childTitle: (i: number) => string;
}

/** Section 4: the children, plus the other parent's or the caretaker's status where the family type needs it. */
export function Children({ form, onChange, memberErrors, errors, badgeOf, others, childTitle }: Props) {
  const { t } = useTranslation();
  const type = form.familyType;
  const patchChild = (key: string, patch: Partial<PersonForm>) => onChange({ children: form.children.map((c) => (c.key === key ? { ...c, ...patch } : c)) });
  const sayyid = (
    <Field id="fa-sayyid" label={t('intake.father.sayyid')}>
      {(id) => (
        <>
          <select id={id} value={form.fatherSayyid} onChange={(e) => onChange({ fatherSayyid: e.target.value as IntakeForm['fatherSayyid'] })}>
            <option value="">{t('intake.choose')}</option>
            {(['yes', 'no', 'unsure'] as const).map((v) => <option key={v} value={v}>{t(`intake.tri.${v}`)}</option>)}
          </select>
          <Err k={errors.fatherSayyid} />
        </>
      )}
    </Field>
  );
  return (
    <>
      {(type === 'single_mother' || type === 'single_father') && (
        <div className="card">
          <h3>{t(type === 'single_mother' ? 'intake.father.title' : 'intake.mother.title')}</h3>
          {sayyid}
          <StatusFields idp="fatherDetails" label={t('intake.father.status')} value={form.father} onChange={(father) => onChange({ father })} errors={errors} />
        </div>
      )}
      {(type === 'kin' || type === 'nonkin') && (
        <div className="card">
          <h3>{t('intake.caretaker.title')}</h3>
          {sayyid}
          <div className="grid">
            {type === 'kin' && (
              <Field id="ct-rel" label={t('intake.caretaker.relationship')}>
                {(id) => (<><TextInput id={id} value={form.caretaker.relationship} onValueChange={(v) => onChange({ caretaker: { ...form.caretaker, relationship: v } })} /><Err k={errors['caretaker.relationship']} /></>)}
              </Field>
            )}
            <Field id="ct-since" label={t('intake.caretaker.careSince')}>
              {(id) => (<><input id={id} type="date" dir="ltr" value={form.caretaker.careSince} onChange={(e) => onChange({ caretaker: { ...form.caretaker, careSince: e.target.value } })} /><Err k={errors['caretaker.careSince']} /></>)}
            </Field>
            <Field id="ct-len" label={t('intake.caretaker.expectedLength')}>
              {(id) => (
                <>
                  <select id={id} value={form.caretaker.expectedLength} onChange={(e) => onChange({ caretaker: { ...form.caretaker, expectedLength: e.target.value as '' | 'temporary' | 'long_term' } })}>
                    <option value="">{t('intake.choose')}</option>
                    <option value="temporary">{t('intake.caretaker.temporary')}</option>
                    <option value="long_term">{t('intake.caretaker.longTerm')}</option>
                  </select>
                  <Err k={errors['caretaker.expectedLength']} />
                </>
              )}
            </Field>
            {type === 'nonkin' && (
              <Field id="ct-desc" label={t('intake.caretaker.description')}>
                {(id) => (<><TextInput id={id} value={form.caretaker.description} onValueChange={(v) => onChange({ caretaker: { ...form.caretaker, description: v } })} /><Err k={errors['caretaker.description']} /></>)}
              </Field>
            )}
          </div>
          <StatusFields idp="caretaker.fatherStatus" label={t('intake.caretaker.fatherStatus')} value={form.father} onChange={(father) => onChange({ father })} errors={errors} />
          <StatusFields idp="caretaker.motherStatus" label={t('intake.caretaker.motherStatus')} value={form.caretaker.mother} onChange={(mother) => onChange({ caretaker: { ...form.caretaker, mother } })} errors={errors} />
          {type === 'nonkin' && <p>{t('intake.caretaker.safeguarding')}</p>}
        </div>
      )}
      {form.children.length === 0 && <p>{t('intake.child.none')}</p>}
      {form.children.map((c, i) => (
        <PersonFields
          key={c.key}
          person={c}
          title={childTitle(i)}
          isChild
          isApplicant={false}
          familyType={type}
          genderLocked={false}
          errors={memberErrors(c.key)}
          badge={badgeOf(c)}
          others={others}
          onChange={(patch) => patchChild(c.key, patch)}
          onRemove={() => onChange({ children: form.children.filter((x) => x.key !== c.key), unticked: form.unticked.filter((k) => k !== c.key) })}
        />
      ))}
      <button type="button" onClick={() => onChange({ children: [...form.children, newPerson('c')] })}>{t('intake.child.add')}</button>
      <Err k={errors.children} />
    </>
  );
}
