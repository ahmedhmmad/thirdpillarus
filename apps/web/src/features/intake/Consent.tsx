import { useTranslation } from 'react-i18next';
import { CONSENT_METHODS, WAKALAH_SCOPES, type PlannedUnit } from '@bms/shared';
import { Field } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { emptyWakalah, PRIVACY_VERSION, WAKALAH_VERSION, type IntakeForm, type WakalahForm } from './model';
import { Err } from './PersonFields';

interface Props {
  form: IntakeForm;
  units: PlannedUnit[];
  /** Display name of a person on the form. */
  labelOf: (key: string) => string;
  /** Position of the person in the payload's consent.perPerson (for inline problems). */
  indexOf: (key: string) => number;
  isMinor: (key: string) => boolean;
  errors: Record<string, string>;
  onChange: (patch: Partial<IntakeForm>) => void;
}

function WakalahTerms({ k, w, base, errors, onChange }: { k: string; w: WakalahForm; base: string; errors: Record<string, string>; onChange: (w: WakalahForm) => void }) {
  const { t } = useTranslation();
  const set = (patch: Partial<WakalahForm>) => onChange({ ...w, ...patch });
  return (
    <div className="preview">
      <label><input type="checkbox" checked={w.on} onChange={(e) => set({ on: e.target.checked })} /> {t('intake.wakalah.record')}</label>
      {w.on && (
        <>
          <fieldset>
            <legend>{t('intake.wakalah.scopes')}</legend>
            {WAKALAH_SCOPES.map((s) => (
              <label key={s}>
                <input type="checkbox" checked={w.scopes.includes(s)} onChange={(e) => set({ scopes: e.target.checked ? [...w.scopes, s] : w.scopes.filter((x) => x !== s) })} /> {t(`intake.wakalah.scope.${s}`)}{' '}
              </label>
            ))}
            <Err k={errors[`${base}.scopes`]} />
          </fieldset>
          {w.scopes.includes('other') && (
            <Field id={`${k}-wk-other`} label={t('intake.wakalah.otherProject')}>
              {(id) => (<><TextInput id={id} value={w.otherProject} onValueChange={(v) => set({ otherProject: v })} /><Err k={errors[`${base}.otherProject`]} /></>)}
            </Field>
          )}
          <Field id={`${k}-wk-method`} label={t('intake.wakalah.method')}>
            {(id) => (
              <>
                <select id={id} value={w.consentMethod} onChange={(e) => set({ consentMethod: e.target.value as WakalahForm['consentMethod'] })}>
                  <option value="">{t('intake.choose')}</option>
                  {CONSENT_METHODS.map((m) => <option key={m} value={m}>{t(`intake.wakalah.methods.${m}`)}</option>)}
                </select>
                <Err k={errors[`${base}.consentMethod`]} />
              </>
            )}
          </Field>
          {w.consentMethod === 'verbal_witness' && (
            <div className="grid">
              <Field id={`${k}-wk-w1`} label={t('intake.wakalah.witness1')}>
                {(id) => (<><TextInput id={id} value={w.witnessName} onValueChange={(v) => set({ witnessName: v })} /><Err k={errors[`${base}.witnessName`]} /></>)}
              </Field>
              <Field id={`${k}-wk-w2`} label={t('intake.wakalah.witness2')}>
                {(id) => (<><TextInput id={id} value={w.witnessName2} onValueChange={(v) => set({ witnessName2: v })} /><Err k={errors[`${base}.witnessName2`]} /></>)}
              </Field>
            </div>
          )}
          <Field id={`${k}-wk-until`} label={t('intake.wakalah.validUntil')}>
            {(id) => (<><input id={id} type="date" dir="ltr" value={w.validUntil} onChange={(e) => set({ validUntil: e.target.value })} /><Err k={errors[`${base}.validUntil`]} /></>)}
          </Field>
        </>
      )}
    </div>
  );
}

/** Section "Consent and wakalah": the wording, the privacy notice, one consent per person (by family unit) and each person's wakalah terms. */
export function Consent({ form, units, labelOf, indexOf, isMinor, errors, onChange }: Props) {
  const { t } = useTranslation();
  const toggle = (key: string, agreed: boolean) => onChange({ unticked: agreed ? form.unticked.filter((k) => k !== key) : [...form.unticked, key] });
  return (
    <>
      <div className="card">
        <p>{t('intake.consent.wakalahText')}</p>
        <label><input type="checkbox" checked={form.wakalahAck} onChange={(e) => onChange({ wakalahAck: e.target.checked })} /> {t('intake.consent.wakalahAck', { version: WAKALAH_VERSION })}</label>
        <Err k={errors['consent.wakalahAcknowledged']} />
        <p className="label">{t('intake.consent.privacyTitle')}</p>
        <p>{t('intake.consent.privacyText')} ({t('intake.consent.noticeVersion', { version: PRIVACY_VERSION })})</p>
        <label><input type="checkbox" checked={form.privacyAck} onChange={(e) => onChange({ privacyAck: e.target.checked })} /> {t('intake.consent.privacyAck')}</label>
        <Err k={errors['consent.privacyAcknowledged']} />
      </div>
      <h3>{t('intake.consent.perPerson')}</h3>
      <p>{t('intake.consent.perPersonHelp')}</p>
      {units.map((u, ui) => (
        <div className="card" key={u.memberKeys.join('|')} role="group" aria-label={t(u.kind === 'main' ? 'intake.unit.main' : `intake.unit.${u.linkReason}`, { n: ui + 1 })}>
          <strong>{t(u.kind === 'main' ? 'intake.unit.main' : `intake.unit.${u.linkReason}`, { n: ui + 1 })}</strong>
          {u.memberKeys.map((k) => {
            const agreed = !form.unticked.includes(k);
            const base = `consent.perPerson.${indexOf(k)}.wakalah`;
            return (
              <div key={k}>
                <label>
                  <input type="checkbox" data-consent={k} checked={agreed} onChange={(e) => toggle(k, e.target.checked)} />{' '}
                  {labelOf(k)} {isMinor(k) ? `· ${t('intake.consent.guardian')}` : `· ${t('intake.consent.agrees')}`}
                </label>
                {agreed && <WakalahTerms k={k} w={form.wakalah[k] ?? emptyWakalah()} base={base} errors={errors} onChange={(w) => onChange({ wakalah: { ...form.wakalah, [k]: w } })} />}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}
