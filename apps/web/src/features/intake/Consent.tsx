import { useTranslation } from 'react-i18next';
import { CONSENT_METHODS, WAKALAH_SCOPES, type PlannedUnit } from '@bms/shared';
import { TextInput } from '../../ui/inputs';
import { emptyWakalah, PRIVACY_VERSION, WAKALAH_VERSION, type FormPatch, type IntakeForm, type WakalahForm } from './model';
import { Err, EField } from './PersonFields';

interface Props {
  form: IntakeForm;
  units: PlannedUnit[];
  /** Display name of a person on the form. */
  labelOf: (key: string) => string;
  /** Position of the person in the payload's consent.perPerson (for inline problems). */
  indexOf: (key: string) => number;
  isMinor: (key: string) => boolean;
  errors: Record<string, string>;
  onChange: (patch: FormPatch) => void;
}

const bad = (err: string | undefined, id: string) => (err ? { 'aria-invalid': true as const, 'aria-describedby': id } : {});

function WakalahTerms({ k, w, base, errors, onChange }: { k: string; w: WakalahForm; base: string; errors: Record<string, string>; onChange: (patch: (w: WakalahForm) => Partial<WakalahForm>) => void }) {
  const { t } = useTranslation();
  const set = (patch: Partial<WakalahForm>) => onChange(() => patch);
  const scopesId = `${k}-wk-scopes-err`;
  return (
    <div className="preview">
      <label><input type="checkbox" checked={w.on} onChange={(e) => set({ on: e.target.checked })} /> {t('intake.wakalah.record')}</label>
      {w.on && (
        <>
          <fieldset {...bad(errors[`${base}.scopes`], scopesId)}>
            <legend>{t('intake.wakalah.scopes')}</legend>
            {WAKALAH_SCOPES.map((s) => (
              <label key={s}>
                <input
                  type="checkbox"
                  checked={w.scopes.includes(s)}
                  onChange={(e) => onChange((prev) => ({ scopes: e.target.checked ? [...prev.scopes.filter((x) => x !== s), s] : prev.scopes.filter((x) => x !== s) }))}
                />{' '}
                {t(`intake.wakalah.scope.${s}`)}{' '}
              </label>
            ))}
            <Err id={scopesId} k={errors[`${base}.scopes`]} />
          </fieldset>
          {w.scopes.includes('other') && (
            <EField id={`${k}-wk-other`} label={t('intake.wakalah.otherProject')} err={errors[`${base}.otherProject`]}>
              {(id, a) => <TextInput id={id} {...a} value={w.otherProject} onValueChange={(v) => set({ otherProject: v })} />}
            </EField>
          )}
          <EField id={`${k}-wk-method`} label={t('intake.wakalah.method')} err={errors[`${base}.consentMethod`]}>
            {(id, a) => (
              <select id={id} {...a} value={w.consentMethod} onChange={(e) => set({ consentMethod: e.target.value as WakalahForm['consentMethod'] })}>
                <option value="">{t('intake.choose')}</option>
                {CONSENT_METHODS.map((m) => <option key={m} value={m}>{t(`intake.wakalah.methods.${m}`)}</option>)}
              </select>
            )}
          </EField>
          {w.consentMethod === 'verbal_witness' && (
            <div className="grid">
              <EField id={`${k}-wk-w1`} label={t('intake.wakalah.witness1')} err={errors[`${base}.witnessName`]}>
                {(id, a) => <TextInput id={id} {...a} value={w.witnessName} onValueChange={(v) => set({ witnessName: v })} />}
              </EField>
              <EField id={`${k}-wk-w2`} label={t('intake.wakalah.witness2')} err={errors[`${base}.witnessName2`]}>
                {(id, a) => <TextInput id={id} {...a} value={w.witnessName2} onValueChange={(v) => set({ witnessName2: v })} />}
              </EField>
            </div>
          )}
          <EField id={`${k}-wk-until`} label={t('intake.wakalah.validUntil')} err={errors[`${base}.validUntil`]}>
            {(id, a) => <input id={id} {...a} type="date" dir="ltr" value={w.validUntil} onChange={(e) => set({ validUntil: e.target.value })} />}
          </EField>
        </>
      )}
    </div>
  );
}

/** Section "Consent and wakalah": the wording, the privacy notice, one consent per person (by family unit) and each person's wakalah terms. */
export function Consent({ form, units, labelOf, indexOf, isMinor, errors, onChange }: Props) {
  const { t } = useTranslation();
  const toggle = (key: string, agreed: boolean) => onChange((f) => ({ unticked: agreed ? f.unticked.filter((k) => k !== key) : [...f.unticked.filter((k) => k !== key), key] }));
  return (
    <>
      <div className="card">
        <p>{t('intake.consent.wakalahText')}</p>
        <label>
          <input type="checkbox" checked={form.wakalahAck} {...bad(errors['consent.wakalahAcknowledged'], 'wakalah-ack-err')} onChange={(e) => onChange({ wakalahAck: e.target.checked })} /> {t('intake.consent.wakalahAck', { version: WAKALAH_VERSION })}
        </label>
        <Err id="wakalah-ack-err" k={errors['consent.wakalahAcknowledged']} />
        <p className="label">{t('intake.consent.privacyTitle')}</p>
        <p>{t('intake.consent.privacyText')} ({t('intake.consent.noticeVersion', { version: PRIVACY_VERSION })})</p>
        <label>
          <input type="checkbox" checked={form.privacyAck} {...bad(errors['consent.privacyAcknowledged'], 'privacy-ack-err')} onChange={(e) => onChange({ privacyAck: e.target.checked })} /> {t('intake.consent.privacyAck')}
        </label>
        <Err id="privacy-ack-err" k={errors['consent.privacyAcknowledged']} />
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
                {agreed && (
                  <WakalahTerms
                    k={k}
                    w={form.wakalah[k] ?? emptyWakalah()}
                    base={base}
                    errors={errors}
                    onChange={(patch) => onChange((f) => ({ wakalah: { ...f.wakalah, [k]: { ...(f.wakalah[k] ?? emptyWakalah()), ...patch(f.wakalah[k] ?? emptyWakalah()) } } }))}
                  />
                )}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}
