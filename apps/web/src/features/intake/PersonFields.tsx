import { useTranslation } from 'react-i18next';
import { ageOn } from '@bms/shared';
import { Field, type FieldA11y } from '../../ui/Field';
import { NumberInput, TextInput, useLatinDigits } from '../../ui/inputs';
import { idState, WEALTH_FIELDS, type PersonForm } from './model';
import type { Badge } from './zakat';

/** A free-standing problem message (give it an id so the control can point at it with aria-describedby). */
export function Err({ k, id }: { k: string | undefined; id?: string }) {
  const { t } = useTranslation();
  return k ? <span id={id} role="alert" className="error">{t(k)}</span> : null;
}

/**
 * Field whose problem (an i18n key) is shown under it and tied to the control with aria-invalid and aria-describedby.
 * `required` only marks the label (Intake.dc.html); what is checked on submit is unchanged.
 */
export function EField({ id, label, err, required, children }: { id: string; label: string; err?: string | undefined; required?: boolean; children: (id: string, a11y: FieldA11y) => React.ReactNode }) {
  const { t } = useTranslation();
  return <Field id={id} label={label} error={err ? t(err) : undefined} required={required}>{children}</Field>;
}

/** Text input that always holds Latin digits (IDs may also hold letters, so no numeric keypad). */
function LatinInput({ value, onValueChange, ...rest }: { value: string; onValueChange: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const onChange = useLatinDigits(onValueChange);
  return <input {...rest} type="text" dir="ltr" value={value} onChange={onChange} />;
}

export function ZakatBadge({ badge, className = '' }: { badge: Badge; className?: string }) {
  const { t } = useTranslation();
  if (badge.kind === 'neutral') return <p className={`preview ${className}`.trim()} data-testid="zakat-badge" data-state="neutral">{t('intake.zakat.label')}: {t('intake.zakat.afterSubmit')}</p>;
  const reason = badge.outcome === 'needs_review' && badge.reason ? t(`intake.zakat.reason.${badge.reason}`, { defaultValue: '' }) : '';
  return (
    <p className={`preview ${className}`.trim()} data-testid="zakat-badge" data-state={badge.outcome}>
      {t('intake.zakat.label')}: {t(`intake.zakat.outcome.${badge.outcome}`)}
      {badge.outcome === 'eligible' && badge.closeToNisab ? ` · ${t('intake.zakat.close')}` : ''}
      {reason ? ` · ${reason}` : ''}
    </p>
  );
}

const MARITAL = ['single', 'married', 'divorced', 'widowed'] as const;
const SCHOOLING = ['in_school', 'not_in_school', 'too_young', 'university'] as const;
const TRI = ['yes', 'no', 'unsure'] as const;

export type Patch<T> = Partial<T> | ((prev: T) => Partial<T>);

export interface PersonFieldsProps {
  person: PersonForm;
  title: string;
  isChild: boolean;
  isApplicant: boolean;
  familyType: string;
  genderLocked: boolean;
  /** Field name -> i18n key of its problem. */
  errors: Record<string, string>;
  badge: Badge;
  /** Everyone else on the form, for "belongs to". */
  others: Array<{ key: string; label: string }>;
  /** Spouse or parents' relations offered for an additional adult. */
  relations?: readonly string[];
  /** Patches may be functions of the person's latest state, so quick successive edits never overwrite each other. */
  onChange: (patch: Patch<PersonForm>) => void;
  onRelation?: (relation: string) => void;
  onRemove?: () => void;
}

export function PersonFields(props: PersonFieldsProps) {
  const { person: p, isChild, isApplicant, errors: e, onChange } = props;
  const { t } = useTranslation();
  const id = (f: string) => `${p.key}-${f}`;
  const age = p.dob ? ageOn(p.dob, new Date()) : null;
  const idProblem = idState(p.idNumber) === 'invalid' ? 'intake.err.idRange' : e.idNumber;
  const tri = (field: 'muslim' | 'sayyid', label: string) => (
    <EField id={id(field)} label={label} err={e[field]} required>
      {(fid, a) => (
        <select id={fid} {...a} value={p[field]} onChange={(ev) => onChange({ [field]: ev.target.value } as Partial<PersonForm>)}>
          <option value="">{t('intake.choose')}</option>
          {TRI.map((v) => <option key={v} value={v}>{t(`intake.tri.${v}`)}</option>)}
        </select>
      )}
    </EField>
  );

  return (
    <fieldset className="tile in-person" aria-label={props.title} data-person={p.key}>
      <div className="in-person-head">
        <h3>{props.title}</h3>
        {props.onRemove && <button type="button" className="danger compact" onClick={props.onRemove}>{t('intake.remove')}</button>}
      </div>
      {!isApplicant && !isChild && props.relations && (
        <div className="grid">
          <EField id={id('relation')} label={t('intake.person.relation')}>
            {(fid) => (
              <select id={fid} value={p.relation} onChange={(ev) => props.onRelation?.(ev.target.value)}>
                <option value="">{t('intake.choose')}</option>
                {props.relations!.map((r) => <option key={r} value={r}>{t(`intake.relation.${r}`)}</option>)}
              </select>
            )}
          </EField>
        </div>
      )}
      {isChild && (
        <div className="grid">
          <EField id={id('kind')} label={t('intake.child.kind')}>
            {(fid) => (
              <select id={fid} value={p.kind} onChange={(ev) => onChange({ kind: ev.target.value as 'own' | 'other' })}>
                <option value="own">{t('intake.child.own')}</option>
                <option value="other">{t('intake.child.other')}</option>
              </select>
            )}
          </EField>
          <EField id={id('schooling')} label={t('intake.child.schooling')}>
            {(fid) => (
              <select id={fid} value={p.schooling} onChange={(ev) => onChange({ schooling: ev.target.value as PersonForm['schooling'] })}>
                <option value="">{t('intake.choose')}</option>
                {SCHOOLING.map((s) => <option key={s} value={s}>{t(`intake.schooling.${s}`)}</option>)}
              </select>
            )}
          </EField>
        </div>
      )}
      {/* Full names (the mockup splits them in three fields): wider columns so a long name stays readable. */}
      <div className="grid in-names">
        <EField id={id('nameAr')} label={t('intake.person.nameAr')} err={e.nameAr}>
          {(fid, a) => <TextInput id={fid} {...a} value={p.nameAr} onValueChange={(v) => onChange({ nameAr: v })} />}
        </EField>
        <EField id={id('nameEn')} label={t('intake.person.nameEn')} err={e.nameEn}>
          {(fid, a) => <TextInput id={fid} {...a} value={p.nameEn} onValueChange={(v) => onChange({ nameEn: v })} />}
        </EField>
      </div>
      <div className="grid">
        <EField id={id('dob')} label={t('intake.person.dob')} err={e.dob} required>
          {(fid, a) => <input id={fid} {...a} type="date" dir="ltr" value={p.dob} onChange={(ev) => onChange({ dob: ev.target.value })} />}
        </EField>
        <EField id={id('gender')} label={t('intake.person.gender')} err={e.gender} required>
          {(fid, a) => (
            <select id={fid} {...a} value={p.gender} disabled={props.genderLocked} onChange={(ev) => onChange({ gender: ev.target.value as PersonForm['gender'] })}>
              <option value="">{t('intake.choose')}</option>
              <option value="female">{t('intake.gender.female')}</option>
              <option value="male">{t('intake.gender.male')}</option>
            </select>
          )}
        </EField>
        <EField id={id('idNumber')} label={t('intake.person.idNumber')} err={idProblem}>
          {(fid, a) => <LatinInput id={fid} {...a} value={p.idNumber} autoComplete="off" onValueChange={(v) => onChange({ idNumber: v })} />}
        </EField>
        <EField id={id('phone')} label={t('intake.person.phone')} err={e.phone}>
          {(fid, a) => <LatinInput id={fid} {...a} type="tel" value={p.phone} onValueChange={(v) => onChange({ phone: v })} />}
        </EField>
        {(!isChild || (age !== null && age >= 15)) && (
          <EField id={id('marital')} label={t('intake.person.marital')}>
            {(fid) => (
              <select id={fid} value={p.maritalStatus} disabled={isApplicant && props.familyType === 'two_parents'} onChange={(ev) => onChange({ maritalStatus: ev.target.value as PersonForm['maritalStatus'] })}>
                <option value="">{t('intake.choose')}</option>
                {MARITAL.map((m) => <option key={m} value={m}>{t(`intake.marital.${m}`)}</option>)}
              </select>
            )}
          </EField>
        )}
        {tri('muslim', isChild ? t('intake.person.muslimChild') : t('intake.person.muslim'))}
        {!isChild && tri('sayyid', t('intake.person.sayyid'))}
      </div>

      {isChild && age !== null && age >= 15 && (p.maritalStatus === 'divorced' || p.maritalStatus === 'widowed') && (
        <label className="in-check"><input type="checkbox" checked={p.hasChildrenWithThem} onChange={(ev) => onChange({ hasChildrenWithThem: ev.target.checked })} /> {t('intake.child.hasChildren')}</label>
      )}
      {!isApplicant && props.others.length > 0 && (
        <div className="grid">
          <EField id={id('attachedTo')} label={t('intake.person.attachedTo')}>
            {(fid) => (
              <select id={fid} value={p.attachedTo} onChange={(ev) => onChange({ attachedTo: ev.target.value })}>
                <option value="">{t('intake.person.attachedNone')}</option>
                {props.others.filter((o) => o.key !== p.key).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            )}
          </EField>
        </div>
      )}
      {!isApplicant && !isChild && p.relation && (
        <label className="in-check"><input type="checkbox" checked={p.ownUnit} onChange={(ev) => onChange({ ownUnit: ev.target.checked, ownUnitSet: true })} /> {t('intake.person.ownUnit')}</label>
      )}

      <div className="grid">
        <EField id={id('hasWealth')} label={isChild ? t('intake.wealth.askChild') : t('intake.wealth.ask')}>
          {(fid) => (
            <select id={fid} value={p.hasWealth} onChange={(ev) => onChange({ hasWealth: ev.target.value as PersonForm['hasWealth'] })}>
              <option value="">{t('intake.choose')}</option>
              <option value="yes">{t('intake.tri.yes')}</option>
              <option value="no">{t('intake.tri.no')}</option>
            </select>
          )}
        </EField>
      </div>
      {p.hasWealth === 'yes' && (
        <div className="grid">
          {WEALTH_FIELDS.map((k) => (
            <EField key={k} id={id(`w-${k}`)} label={t(`intake.wealth.${k}`)} err={e[`wealth.${k}`]}>
              {(fid, a) => <NumberInput id={fid} {...a} value={p.wealth[k]} onValueChange={(v) => onChange((prev) => ({ wealth: { ...prev.wealth, [k]: v } }))} />}
            </EField>
          ))}
        </div>
      )}
      <ZakatBadge badge={props.badge} />
    </fieldset>
  );
}
