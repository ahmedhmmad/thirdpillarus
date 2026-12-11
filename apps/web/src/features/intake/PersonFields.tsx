import { useTranslation } from 'react-i18next';
import { ageOn } from '@bms/shared';
import { Field } from '../../ui/Field';
import { NumberInput, TextInput, useLatinDigits } from '../../ui/inputs';
import { idState, WEALTH_FIELDS, type PersonForm } from './model';
import type { Badge } from './zakat';

export function Err({ k }: { k: string | undefined }) {
  const { t } = useTranslation();
  return k ? <span role="alert" className="error">{t(k)}</span> : null;
}

/** Text input that always holds Latin digits (IDs may also hold letters, so no numeric keypad). */
function LatinInput({ value, onValueChange, ...rest }: { value: string; onValueChange: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const onChange = useLatinDigits(onValueChange);
  return <input {...rest} type="text" dir="ltr" value={value} onChange={onChange} />;
}

export function ZakatBadge({ badge }: { badge: Badge }) {
  const { t } = useTranslation();
  if (badge.kind === 'neutral') return <p className="preview" data-testid="zakat-badge" data-state="neutral">{t('intake.zakat.label')}: {t('intake.zakat.afterSubmit')}</p>;
  const reason = badge.outcome === 'needs_review' && badge.reason ? t(`intake.zakat.reason.${badge.reason}`, { defaultValue: '' }) : '';
  return (
    <p className="preview" data-testid="zakat-badge" data-state={badge.outcome}>
      {t('intake.zakat.label')}: {t(`intake.zakat.outcome.${badge.outcome}`)}
      {badge.outcome === 'eligible' && badge.closeToNisab ? ` · ${t('intake.zakat.close')}` : ''}
      {reason ? ` · ${reason}` : ''}
    </p>
  );
}

const MARITAL = ['single', 'married', 'divorced', 'widowed'] as const;
const SCHOOLING = ['in_school', 'not_in_school', 'too_young', 'university'] as const;
const TRI = ['yes', 'no', 'unsure'] as const;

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
  onChange: (patch: Partial<PersonForm>) => void;
  onRelation?: (relation: string) => void;
  onRemove?: () => void;
}

export function PersonFields(props: PersonFieldsProps) {
  const { person: p, isChild, isApplicant, errors: e, onChange } = props;
  const { t } = useTranslation();
  const id = (f: string) => `${p.key}-${f}`;
  const age = p.dob ? ageOn(p.dob, new Date()) : null;
  const idProblem = idState(p.idNumber) === 'invalid' ? 'intake.err.idRange' : e.idNumber;
  const triSelect = (field: 'muslim' | 'sayyid', label: string) => (
    <Field id={id(field)} label={label}>
      {(fid) => (
        <>
          <select id={fid} value={p[field]} onChange={(ev) => onChange({ [field]: ev.target.value } as Partial<PersonForm>)}>
            <option value="">{t('intake.choose')}</option>
            {TRI.map((v) => <option key={v} value={v}>{t(`intake.tri.${v}`)}</option>)}
          </select>
          <Err k={e[field]} />
        </>
      )}
    </Field>
  );

  return (
    <fieldset className="card" aria-label={props.title} data-person={p.key}>
      <legend>{props.title}</legend>
      {!isApplicant && !isChild && props.relations && (
        <div className="grid">
          <Field id={id('relation')} label={t('intake.person.relation')}>
            {(fid) => (
              <select id={fid} value={p.relation} onChange={(ev) => props.onRelation?.(ev.target.value)}>
                <option value="">{t('intake.choose')}</option>
                {props.relations!.map((r) => <option key={r} value={r}>{t(`intake.relation.${r}`)}</option>)}
              </select>
            )}
          </Field>
        </div>
      )}
      {isChild && (
        <div className="grid">
          <Field id={id('kind')} label={t('intake.child.kind')}>
            {(fid) => (
              <select id={fid} value={p.kind} onChange={(ev) => onChange({ kind: ev.target.value as 'own' | 'other' })}>
                <option value="own">{t('intake.child.own')}</option>
                <option value="other">{t('intake.child.other')}</option>
              </select>
            )}
          </Field>
          <Field id={id('schooling')} label={t('intake.child.schooling')}>
            {(fid) => (
              <select id={fid} value={p.schooling} onChange={(ev) => onChange({ schooling: ev.target.value as PersonForm['schooling'] })}>
                <option value="">{t('intake.choose')}</option>
                {SCHOOLING.map((s) => <option key={s} value={s}>{t(`intake.schooling.${s}`)}</option>)}
              </select>
            )}
          </Field>
        </div>
      )}
      <div className="grid">
        <Field id={id('nameAr')} label={t('intake.person.nameAr')}>
          {(fid) => (<><TextInput id={fid} value={p.nameAr} onValueChange={(v) => onChange({ nameAr: v })} /><Err k={e.nameAr} /></>)}
        </Field>
        <Field id={id('nameEn')} label={t('intake.person.nameEn')}>
          {(fid) => (<><TextInput id={fid} value={p.nameEn} onValueChange={(v) => onChange({ nameEn: v })} /><Err k={e.nameEn} /></>)}
        </Field>
        <Field id={id('dob')} label={t('intake.person.dob')}>
          {(fid) => (<><input id={fid} type="date" dir="ltr" value={p.dob} onChange={(ev) => onChange({ dob: ev.target.value })} /><Err k={e.dob} /></>)}
        </Field>
        <Field id={id('gender')} label={t('intake.person.gender')}>
          {(fid) => (
            <>
              <select id={fid} value={p.gender} disabled={props.genderLocked} onChange={(ev) => onChange({ gender: ev.target.value as PersonForm['gender'] })}>
                <option value="">{t('intake.choose')}</option>
                <option value="female">{t('intake.gender.female')}</option>
                <option value="male">{t('intake.gender.male')}</option>
              </select>
              <Err k={e.gender} />
            </>
          )}
        </Field>
        <Field id={id('idNumber')} label={t('intake.person.idNumber')}>
          {(fid) => (
            <>
              <LatinInput id={fid} value={p.idNumber} autoComplete="off" aria-invalid={Boolean(idProblem)} onValueChange={(v) => onChange({ idNumber: v })} />
              <Err k={idProblem} />
            </>
          )}
        </Field>
        <Field id={id('phone')} label={t('intake.person.phone')}>
          {(fid) => (<><LatinInput id={fid} type="tel" value={p.phone} onValueChange={(v) => onChange({ phone: v })} /><Err k={e.phone} /></>)}
        </Field>
        {(!isChild || (age !== null && age >= 15)) && (
          <Field id={id('marital')} label={t('intake.person.marital')}>
            {(fid) => (
              <select id={fid} value={p.maritalStatus} disabled={isApplicant && props.familyType === 'two_parents'} onChange={(ev) => onChange({ maritalStatus: ev.target.value as PersonForm['maritalStatus'] })}>
                <option value="">{t('intake.choose')}</option>
                {MARITAL.map((m) => <option key={m} value={m}>{t(`intake.marital.${m}`)}</option>)}
              </select>
            )}
          </Field>
        )}
        {triSelect('muslim', isChild ? t('intake.person.muslimChild') : t('intake.person.muslim'))}
        {!isChild && triSelect('sayyid', t('intake.person.sayyid'))}
      </div>

      {isChild && age !== null && age >= 15 && (p.maritalStatus === 'divorced' || p.maritalStatus === 'widowed') && (
        <label><input type="checkbox" checked={p.hasChildrenWithThem} onChange={(ev) => onChange({ hasChildrenWithThem: ev.target.checked })} /> {t('intake.child.hasChildren')}</label>
      )}
      {!isApplicant && props.others.length > 0 && (
        <div className="grid">
          <Field id={id('attachedTo')} label={t('intake.person.attachedTo')}>
            {(fid) => (
              <select id={fid} value={p.attachedTo} onChange={(ev) => onChange({ attachedTo: ev.target.value })}>
                <option value="">{t('intake.person.attachedNone')}</option>
                {props.others.filter((o) => o.key !== p.key).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            )}
          </Field>
        </div>
      )}
      {!isApplicant && !isChild && p.relation && (
        <label><input type="checkbox" checked={p.ownUnit} onChange={(ev) => onChange({ ownUnit: ev.target.checked })} /> {t('intake.person.ownUnit')}</label>
      )}

      <div className="grid">
        <Field id={id('hasWealth')} label={isChild ? t('intake.wealth.askChild') : t('intake.wealth.ask')}>
          {(fid) => (
            <select id={fid} value={p.hasWealth} onChange={(ev) => onChange({ hasWealth: ev.target.value as PersonForm['hasWealth'] })}>
              <option value="">{t('intake.choose')}</option>
              <option value="yes">{t('intake.tri.yes')}</option>
              <option value="no">{t('intake.tri.no')}</option>
            </select>
          )}
        </Field>
      </div>
      {p.hasWealth === 'yes' && (
        <div className="grid">
          {WEALTH_FIELDS.map((k) => (
            <Field key={k} id={id(`w-${k}`)} label={t(`intake.wealth.${k}`)}>
              {(fid) => (<><NumberInput id={fid} value={p.wealth[k]} onValueChange={(v) => onChange({ wealth: { ...p.wealth, [k]: v } })} /><Err k={e[`wealth.${k}`]} /></>)}
            </Field>
          ))}
        </div>
      )}
      <ZakatBadge badge={props.badge} />
      {props.onRemove && <button type="button" className="danger" onClick={props.onRemove}>{t('intake.remove')}</button>}
    </fieldset>
  );
}

