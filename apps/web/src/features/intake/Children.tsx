import { useTranslation } from 'react-i18next';
import { PARENT_STATUS } from '@bms/shared';
import { TextInput } from '../../ui/inputs';
import { newPerson, type FormPatch, type IntakeForm, type PersonForm, type StatusForm } from './model';
import { Err, EField, PersonFields } from './PersonFields';
import type { Badge } from './zakat';

function StatusFields({ idp, label, value, onChange, errors }: { idp: string; label: string; value: StatusForm; onChange: (patch: Partial<StatusForm>) => void; errors: Record<string, string> }) {
  const { t } = useTranslation();
  return (
    <div className="grid">
      <EField id={`${idp}-status`} label={label} err={errors[`${idp}.status`]} required>
        {(id, a) => (
          <select id={id} {...a} value={value.status} onChange={(e) => onChange({ status: e.target.value as StatusForm['status'] })}>
            <option value="">{t('intake.choose')}</option>
            {PARENT_STATUS.map((s) => <option key={s} value={s}>{t(`intake.parentStatus.${s}`)}</option>)}
          </select>
        )}
      </EField>
      {value.status === 'other' && (
        <EField id={`${idp}-explain`} label={t('intake.parentStatus.explain')} err={errors[`${idp}.explanation`]} required>
          {(id, a) => <TextInput id={id} {...a} value={value.explanation} onValueChange={(v) => onChange({ explanation: v })} />}
        </EField>
      )}
    </div>
  );
}

interface Props {
  form: IntakeForm;
  onChange: (patch: FormPatch) => void;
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
  const patchChild = (key: string, patch: Partial<PersonForm> | ((p: PersonForm) => Partial<PersonForm>)) =>
    onChange((f) => ({ children: f.children.map((c) => (c.key === key ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)) }));
  const setCaretaker = (patch: Partial<IntakeForm['caretaker']>) => onChange((f) => ({ caretaker: { ...f.caretaker, ...patch } }));
  const father = (patch: Partial<StatusForm>) => onChange((f) => ({ father: { ...f.father, ...patch } }));
  const sayyid = (
    <EField id="fa-sayyid" label={t('intake.father.sayyid')} err={errors.fatherSayyid} required>
      {(id, a) => (
        <select id={id} {...a} value={form.fatherSayyid} onChange={(e) => onChange({ fatherSayyid: e.target.value as IntakeForm['fatherSayyid'] })}>
          <option value="">{t('intake.choose')}</option>
          {(['yes', 'no', 'unsure'] as const).map((v) => <option key={v} value={v}>{t(`intake.tri.${v}`)}</option>)}
        </select>
      )}
    </EField>
  );
  return (
    <>
      {(type === 'single_mother' || type === 'single_father') && (
        <div className="tile in-parent">
          <h3>{t(type === 'single_mother' ? 'intake.father.title' : 'intake.mother.title')}</h3>
          <div className="grid">{sayyid}</div>
          <StatusFields idp="fatherDetails" label={t('intake.father.status')} value={form.father} onChange={father} errors={errors} />
        </div>
      )}
      {(type === 'kin' || type === 'nonkin') && (
        <div className="tile in-parent">
          <h3>{t('intake.caretaker.title')}</h3>
          <div className="grid">{sayyid}</div>
          <div className="grid">
            {type === 'kin' && (
              <EField id="ct-rel" label={t('intake.caretaker.relationship')} err={errors['caretaker.relationship']} required>
                {(id, a) => <TextInput id={id} {...a} value={form.caretaker.relationship} onValueChange={(v) => setCaretaker({ relationship: v })} />}
              </EField>
            )}
            <EField id="ct-since" label={t('intake.caretaker.careSince')} err={errors['caretaker.careSince']} required>
              {(id, a) => <input id={id} {...a} type="date" dir="ltr" value={form.caretaker.careSince} onChange={(e) => setCaretaker({ careSince: e.target.value })} />}
            </EField>
            <EField id="ct-len" label={t('intake.caretaker.expectedLength')} err={errors['caretaker.expectedLength']} required>
              {(id, a) => (
                <select id={id} {...a} value={form.caretaker.expectedLength} onChange={(e) => setCaretaker({ expectedLength: e.target.value as '' | 'temporary' | 'long_term' })}>
                  <option value="">{t('intake.choose')}</option>
                  <option value="temporary">{t('intake.caretaker.temporary')}</option>
                  <option value="long_term">{t('intake.caretaker.longTerm')}</option>
                </select>
              )}
            </EField>
            {type === 'nonkin' && (
              <EField id="ct-desc" label={t('intake.caretaker.description')} err={errors['caretaker.description']} required>
                {(id, a) => <TextInput id={id} {...a} value={form.caretaker.description} onValueChange={(v) => setCaretaker({ description: v })} />}
              </EField>
            )}
          </div>
          <StatusFields idp="caretaker.fatherStatus" label={t('intake.caretaker.fatherStatus')} value={form.father} onChange={father} errors={errors} />
          <StatusFields
            idp="caretaker.motherStatus"
            label={t('intake.caretaker.motherStatus')}
            value={form.caretaker.mother}
            onChange={(patch) => onChange((f) => ({ caretaker: { ...f.caretaker, mother: { ...f.caretaker.mother, ...patch } } }))}
            errors={errors}
          />
          {type === 'nonkin' && <p className="in-meta">{t('intake.caretaker.safeguarding')}</p>}
        </div>
      )}
      {form.children.length === 0 && <p className="in-meta">{t('intake.child.none')}</p>}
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
          onRemove={() => onChange((f) => ({ children: f.children.filter((x) => x.key !== c.key), unticked: f.unticked.filter((k) => k !== c.key) }))}
        />
      ))}
      <button type="button" className="in-add" onClick={() => onChange((f) => ({ children: [...f.children, newPerson('c')] }))}>{t('intake.child.add')}</button>
      <Err k={errors.children} />
    </>
  );
}
