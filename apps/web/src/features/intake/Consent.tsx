import { useTranslation } from 'react-i18next';
import { CONSENT_METHODS, STAFF_INTAKE_PRIVACY_VERSION, STAFF_INTAKE_SMS_WORDING, STAFF_INTAKE_WHATSAPP_WORDING, WAKALAH_SCOPES, type PlannedUnit } from '@bms/shared';
import { TextInput } from '../../ui/inputs';
import { emptyWakalah, type FormPatch, type IntakeForm, type WakalahForm } from './model';
import type { PinnedWording } from '../zakat/useWakalahWording';
import { Err, EField } from './PersonFields';

interface Props {
  form: IntakeForm;
  /** The wakalah wording in use, as the server gives it. */
  wording: PinnedWording;
  units: PlannedUnit[];
  /** Display name of a person on the form. */
  labelOf: (key: string) => string;
  /** Position of the person in the payload's consent.perPerson (for inline problems). */
  indexOf: (key: string) => number;
  isMinor: (key: string) => boolean;
  /** Whether the person has a phone number on the form (the messaging boxes record consent on that number). */
  hasPhone: (key: string) => boolean;
  errors: Record<string, string>;
  onChange: (patch: FormPatch) => void;
}

const bad = (err: string | undefined, id: string) => (err ? { 'aria-invalid': true as const, 'aria-describedby': id } : {});

function WakalahTerms({ k, w, base, errors, onChange }: { k: string; w: WakalahForm; base: string; errors: Record<string, string>; onChange: (patch: (w: WakalahForm) => Partial<WakalahForm>) => void }) {
  const { t } = useTranslation();
  const set = (patch: Partial<WakalahForm>) => onChange(() => patch);
  const scopesId = `${k}-wk-scopes-err`;
  return (
    <div className="preview in-wakalah">
      <label className="in-check"><input type="checkbox" checked={w.on} onChange={(e) => set({ on: e.target.checked })} /> <span>{t('intake.wakalah.record')}</span></label>
      {w.on && (
        <>
          <fieldset className="in-scopes" {...bad(errors[`${base}.scopes`], scopesId)}>
            <legend>{t('intake.wakalah.scopes')}</legend>
            {WAKALAH_SCOPES.map((s) => (
              <label key={s} className="in-check">
                <input
                  type="checkbox"
                  checked={w.scopes.includes(s)}
                  onChange={(e) => onChange((prev) => ({ scopes: e.target.checked ? [...prev.scopes.filter((x) => x !== s), s] : prev.scopes.filter((x) => x !== s) }))}
                />{' '}
                <span>{t(`intake.wakalah.scope.${s}`)}</span>
              </label>
            ))}
            <Err id={scopesId} k={errors[`${base}.scopes`]} />
          </fieldset>
          {w.scopes.includes('other') && (
            <EField id={`${k}-wk-other`} label={t('intake.wakalah.otherProject')} err={errors[`${base}.otherProject`]} required>
              {(id, a) => <TextInput id={id} {...a} value={w.otherProject} onValueChange={(v) => set({ otherProject: v })} />}
            </EField>
          )}
          <EField id={`${k}-wk-method`} label={t('intake.wakalah.method')} err={errors[`${base}.consentMethod`]} required>
            {(id, a) => (
              <select id={id} {...a} value={w.consentMethod} onChange={(e) => set({ consentMethod: e.target.value as WakalahForm['consentMethod'] })}>
                <option value="">{t('intake.choose')}</option>
                {CONSENT_METHODS.map((m) => <option key={m} value={m}>{t(`intake.wakalah.methods.${m}`)}</option>)}
              </select>
            )}
          </EField>
          {w.consentMethod === 'verbal_witness' && (
            <div className="grid">
              <EField id={`${k}-wk-w1`} label={t('intake.wakalah.witness1')} err={errors[`${base}.witnessName`]} required>
                {(id, a) => <TextInput id={id} {...a} value={w.witnessName} onValueChange={(v) => set({ witnessName: v })} />}
              </EField>
              <EField id={`${k}-wk-w2`} label={t('intake.wakalah.witness2')} err={errors[`${base}.witnessName2`]} required>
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

/** The optional messaging boxes of one person: the owner's WhatsApp wording verbatim, and SMS mirrored. Unticked by default; ticking is staff's confirmation that the person agreed. */
function MessagingBoxes({ k, form, onChange }: { k: string; form: IntakeForm; onChange: (patch: FormPatch) => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const box = form.messaging[k] ?? { whatsapp: false, sms: false };
  const set = (patch: Partial<typeof box>) => onChange((f) => ({ messaging: { ...f.messaging, [k]: { ...(f.messaging[k] ?? { whatsapp: false, sms: false }), ...patch } } }));
  return (
    <fieldset className="in-messaging">
      <legend>{t('intake.consent.messagingTitle')}</legend>
      <label className="in-check"><input type="checkbox" data-messaging={`${k}:whatsapp`} checked={box.whatsapp} onChange={(e) => set({ whatsapp: e.target.checked })} /> <span>{STAFF_INTAKE_WHATSAPP_WORDING[lang]}</span></label>
      <label className="in-check"><input type="checkbox" data-messaging={`${k}:sms`} checked={box.sms} onChange={(e) => set({ sms: e.target.checked })} /> <span>{STAFF_INTAKE_SMS_WORDING[lang]}</span></label>
      <p className="in-meta">{t('intake.consent.messagingHelp')}</p>
    </fieldset>
  );
}

/** Section "Consent and wakalah": the wording, the privacy notice, one consent per person (by family unit) and each person's wakalah terms. */
export function Consent({ form, wording, units, labelOf, indexOf, isMinor, hasPhone, errors, onChange }: Props) {
  const { t, i18n } = useTranslation();
  const shown = wording.state === 'ready' ? wording.shown : null;
  const toggle = (key: string, agreed: boolean) => onChange((f) => ({ unticked: agreed ? f.unticked.filter((k) => k !== key) : [...f.unticked.filter((k) => k !== key), key] }));
  return (
    <>
      <div className="tile in-terms">
        {wording.state === 'loading' && <p aria-busy="true">{t('common.loading')}</p>}
        {wording.state === 'failed' && (
          <div role="alert" className="notice error" data-testid="wakalah-wording-failed">
            <p>{t('intake.consent.wakalahFailed')}</p>
            <button type="button" onClick={wording.retry}>{t('intake.formVersion.retry')}</button>
          </div>
        )}
        {shown && wording.changed && <p className="tile tone-warn" data-testid="wakalah-wording-new">{t('intake.consent.wakalahNew', { version: shown.label })}</p>}
        {shown && <p data-testid="wakalah-wording">{(i18n.language === 'ar' ? shown.textAr : shown.textEn).statement}</p>}
        <label className="in-check">
          <input type="checkbox" checked={form.wakalahAck} disabled={!shown} {...bad(errors['consent.wakalahAcknowledged'], 'wakalah-ack-err')} onChange={(e) => onChange({ wakalahAck: e.target.checked })} /> <span>{t('intake.consent.wakalahAck', { version: shown?.label ?? '…' })}</span>
        </label>
        <Err id="wakalah-ack-err" k={errors['consent.wakalahAcknowledged']} />
        <p className="label">{t('intake.consent.privacyTitle')}</p>
        <p>{t('intake.consent.privacyText')} ({t('intake.consent.noticeVersion', { version: STAFF_INTAKE_PRIVACY_VERSION })})</p>
        <label className="in-check">
          <input type="checkbox" checked={form.privacyAck} {...bad(errors['consent.privacyAcknowledged'], 'privacy-ack-err')} onChange={(e) => onChange({ privacyAck: e.target.checked })} /> <span>{t('intake.consent.privacyAck')}</span>
        </label>
        <Err id="privacy-ack-err" k={errors['consent.privacyAcknowledged']} />
      </div>
      <h3 className="in-sub-head">{t('intake.consent.perPerson')}</h3>
      <p className="in-meta">{t('intake.consent.perPersonHelp')}</p>
      {units.map((u, ui) => (
        <div className="tile in-unit" key={u.memberKeys.join('|')} role="group" aria-label={t(u.kind === 'main' ? 'intake.unit.main' : `intake.unit.${u.linkReason}`, { n: ui + 1 })}>
          <strong className="in-unit-title">{t(u.kind === 'main' ? 'intake.unit.main' : `intake.unit.${u.linkReason}`, { n: ui + 1 })}</strong>
          {u.memberKeys.map((k) => {
            const agreed = !form.unticked.includes(k);
            const base = `consent.perPerson.${indexOf(k)}.wakalah`;
            return (
              <div key={k} className="in-consent-row">
                <label className="in-check">
                  <input type="checkbox" data-consent={k} checked={agreed} onChange={(e) => toggle(k, e.target.checked)} />{' '}
                  <span><strong dir="auto">{labelOf(k)}</strong> {isMinor(k) ? `· ${t('intake.consent.guardian')}` : `· ${t('intake.consent.agrees')}`}</span>
                </label>
                {agreed && hasPhone(k) && <MessagingBoxes k={k} form={form} onChange={onChange} />}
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
