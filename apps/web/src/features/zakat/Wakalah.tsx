import { WithLanguages } from '../../i18n/WithLanguages';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ageOn, CONSENT_METHODS, RecordWakalahSchema, RevokeWakalahSchema, WAKALAH_SCOPES } from '@bms/shared';
import { api } from '../../api/client';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import { bodyOf, check, EField, errorKey, errorVars, Problem } from '../beneficiaries/errors';
import { nameOf, type Member, type WakalahEvidenceFile, type WakalahRow } from '../beneficiaries/types';
import { PillGroup } from '../../ui/PillGroup';
import { WakalahText } from './WakalahText';
import { useWakalahWording } from './useWakalahWording';
import './zakat.css';

const today = () => new Date().toISOString().slice(0, 10);
const isActive = (w: WakalahRow) => !w.revokedAt && w.validFrom <= today() && (!w.validUntil || w.validUntil >= today());
const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** The same date one year on (UTC); 29 February lands on 1 March, which only ever lengthens the term. */
export function oneYearAfter(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/** The exact text the person accepted, and whether a newer one is in use now. */
function Accepted({ w }: { w: WakalahRow }) {
  const { t } = useTranslation();
  const text = w.acceptedText;
  const args = { guardian: w.signedAsGuardian, scopes: w.scopes, project: w.otherProject ?? '' };
  return (
    <>
      <details className="zk-accepted" data-testid="wakalah-accepted">
        <summary>{t('zakat.wakalah.accepted', { version: w.wordingVersion })}</summary>
        {!text ? <p>{t('zakat.wakalah.acceptedMissing', { version: w.wordingVersion })}</p> : (
          <WithLanguages langs={['ar', 'en']}>
            <strong>{t('zakat.wakalah.statementTitle')}</strong>
            <p className="tile zk-wording" lang="ar" dir="rtl">{text.textAr.statement}</p>
            <p className="tile zk-wording" lang="en" dir="ltr">{text.textEn.statement}</p>
            <strong>{t('zakat.wakalah.readTitle')}</strong>
            <WakalahText lang="ar" text={text.textAr} name={nameOf(w.signedByName, 'ar')} {...args} />
            <WakalahText lang="en" text={text.textEn} name={nameOf(w.signedByName, 'en')} {...args} />
          </WithLanguages>
        )}
      </details>
      {w.newerWording && <small data-testid="wakalah-newer">{t('zakat.wakalah.newer', { version: w.newerWording })}</small>}
    </>
  );
}

/** The signature or thumbprint taken on a phone. The picture is asked for on the click only, because the API records every opening. */
function Evidence({ w, countryId }: { w: WakalahRow; countryId: string }) {
  const { t } = useTranslation();
  const view = useMutation({
    mutationFn: () => api<{ files: WakalahEvidenceFile[] }>(`/api/persons/${encodeURIComponent(w.personId)}/wakalah/${encodeURIComponent(w.id)}/evidence`, { headers: { 'x-country-id': countryId }, cache: 'no-store' }),
  });
  if (!w.evidence) return null;
  const waiting = <small>{t(`zakat.wakalah.evidence.waiting.${w.consentMethod}`)}</small>;
  return (
    <div className="zk-evidence" data-testid="wakalah-evidence">
      {w.evidence === 'waiting' ? waiting
        : !view.data ? <button type="button" className="neutral compact" disabled={view.isPending} onClick={() => view.mutate()}>{t(`zakat.wakalah.evidence.show.${w.consentMethod}`)}</button>
        : view.data.files.map((f, i) => <div key={i}>{f.url ? <img className="zk-evidence-img" src={f.url} alt={t(`zakat.wakalah.evidence.alt.${w.consentMethod}`)} /> : waiting}</div>)}
      {view.isError && <Notice kind="error">{t(errorKey(view.error))}</Notice>}
    </div>
  );
}

/**
 * The one wakalah form: current records with revoke, and recording new terms for an adult. The signer is the person; as guardian they
 * also cover chosen minors of the household. Verbal consent needs two witness names. Recording needs `records_edit` (`canEdit`).
 */
export function Wakalah({ member, minors, countryId, canEdit, onChanged }: { member: Member; minors: Member[]; countryId: string; canEdit: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const rows = useQuery({ queryKey: ['wakalah', member.id], queryFn: () => api<WakalahRow[]>(`/api/persons/${encodeURIComponent(member.id)}/wakalah`, { headers: { 'x-country-id': countryId } }), retry: false });
  const [signing, setSigning] = useState<'self' | 'guardian'>('self');
  const [scopes, setScopes] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const [method, setMethod] = useState('');
  const [w1, setW1] = useState('');
  const [w2, setW2] = useState('');
  const [from, setFrom] = useState('');
  const [validFor, setValidFor] = useState<'revoked' | 'twelve' | 'date'>('revoked');
  const [until, setUntil] = useState('');
  const [kids, setKids] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [failureVars, setFailureVars] = useState<Record<string, string>>({});
  const [revoking, setRevoking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState<string | undefined>();
  const adult = !member.dob || ageOn(member.dob, new Date()) >= 18;
  const wording = useWakalahWording(canEdit && adult);
  // After a new wording replaced the one shown, staff confirm they read it to the person before recording.
  const [readNew, setReadNew] = useState(false);
  const canRecord = wording.state === 'ready' && (!wording.changed || readNew);
  const pre = `wk-${member.id}`;
  const done = async () => { await qc.invalidateQueries({ queryKey: ['wakalah', member.id] }); onChanged(); };
  const guardian = signing === 'guardian' && minors.length > 0;

  const record = async () => {
    if (!canRecord || !wording.shown?.label) return;
    setFailure(null);
    const body: Record<string, unknown> = { scopes, consentMethod: method, wordingVersion: wording.shown.label, onBehalfOf: guardian ? kids : [] };
    if (other.trim()) body.otherProject = other.trim();
    if (w1.trim()) body.witnessName = w1.trim();
    if (w2.trim()) body.witnessName2 = w2.trim();
    if (from) body.validFrom = from;
    if (validFor === 'twelve') body.validUntil = oneYearAfter(from || today());
    else if (validFor === 'date' && until) body.validUntil = until;
    const r = check(RecordWakalahSchema, body);
    const found = r.ok ? {} : { ...r.errors };
    if (guardian && kids.length === 0) found.onBehalfOf = 'beneficiaries.err.pickChildren';
    if (validFor === 'date' && !until) found.validUntil = 'beneficiaries.err.required';
    if (Object.keys(found).length > 0) { setErrors(found); return; }
    setErrors({});
    try {
      await api(`/api/persons/${encodeURIComponent(member.id)}/wakalah`, { method: 'POST', headers: { 'x-country-id': countryId }, json: body });
      setSigning('self'); setScopes([]); setOther(''); setMethod(''); setW1(''); setW2(''); setFrom(''); setValidFor('revoked'); setUntil(''); setKids([]);
      await done();
    } catch (e) {
      if (bodyOf(e).error === 'wakalah_wording_changed') { setReadNew(false); wording.replace(); } // the form keeps its entries; the notice beside the text says why
      else setFailure(errorKey(e));
    }
  };
  const revoke = async (id: string) => {
    setFailure(null);
    const r = check(RevokeWakalahSchema, { reason });
    if (!r.ok) { setReasonErr(r.errors.reason); return; }
    setReasonErr(undefined);
    try {
      await api(`/api/wakalah/${encodeURIComponent(id)}/revoke`, { method: 'POST', headers: { 'x-country-id': countryId }, json: { reason: reason.trim() } });
      setRevoking(null); setReason('');
      await done();
    } catch (e) { setFailure(errorKey(e)); setFailureVars(errorVars(e, i18n.language === 'ar' ? 'ar' : 'en')); }
  };

  const active = (Array.isArray(rows.data) ? rows.data : []).filter(isActive);
  return (
    <div className="zk-wakalah" data-testid="wakalah">
      <h4>{t('beneficiaries.wakalah.title')}</h4>
      {rows.isError && <Notice kind="error">{t(errorKey(rows.error))}</Notice>}
      {active.length === 0 && rows.data && <p>{t('beneficiaries.wakalah.none')}</p>}
      <ul className="zk-records">
        {active.map((w) => (
          <li key={w.id}>
            {w.scopes.map((s) => t(`intake.wakalah.scope.${s}`, { defaultValue: t('beneficiaries.other') })).join(', ')} · {t(`intake.wakalah.methods.${w.consentMethod}`, { defaultValue: t('beneficiaries.other') })} · <Ltr>{w.validFrom}</Ltr>{w.validUntil ? <> – <Ltr>{w.validUntil}</Ltr></> : ` · ${t('beneficiaries.wakalah.untilRevoked')}`}
            {w.onBehalfOfMinor && ` · ${t('beneficiaries.wakalah.guardian')}`}
            {canEdit && (revoking === w.id ? (
              <span>
                {' '}
                <EField id={`${pre}-rv`} label={t('common.reason')} err={reasonErr}>{(i, a) => <TextInput id={i} {...a} value={reason} onValueChange={setReason} />}</EField>
                <button type="button" className="danger" onClick={() => void revoke(w.id)}>{t('beneficiaries.wakalah.revoke')}</button>{' '}
                <button type="button" onClick={() => { setRevoking(null); setReasonErr(undefined); }}>{t('common.cancel')}</button>
              </span>
            ) : (
              <>{' '}<button type="button" className="danger" onClick={() => { setRevoking(w.id); setReason(''); }}>{t('beneficiaries.wakalah.revoke')}</button></>
            ))}
            <Evidence w={w} countryId={countryId} />
            <Accepted w={w} />
          </li>
        ))}
      </ul>
      <Problem k={failure} vars={failureVars} />
      {canEdit && adult && (
        <form className="zk-form" noValidate aria-label={t('intake.wakalah.record')} onSubmit={(e) => { e.preventDefault(); void record(); }}>
          <fieldset className="zk-top">
            <legend>{t('intake.wakalah.record')}</legend>
            {wording.shown && (
              <p className="zk-version">
                <span className={`badge tone-${wording.shown.approvedAt ? 'success' : 'warn'}`} data-testid="wakalah-version">{t('zakat.wakalah.version', { version: wording.shown.label })}</span>{' '}
                {!wording.shown.approvedAt && <small>{t('zakat.wakalah.notApproved')}</small>}
              </p>
            )}

            <fieldset className="card zk-sec">
              <legend>{t('zakat.wakalah.signingAs')}</legend>
              <div className="pill-choices">
                <label className="pill-choice zk-choice"><input type="radio" name={`${pre}-signing`} checked={signing === 'self'} onChange={() => setSigning('self')} /><span>{t('zakat.wakalah.self')}</span></label>
                {minors.length > 0 && (
                  <label className="pill-choice zk-choice"><input type="radio" name={`${pre}-signing`} checked={signing === 'guardian'} onChange={() => setSigning('guardian')} /><span>{t('zakat.wakalah.guardian')}</span></label>
                )}
              </div>
              {guardian && (
                <fieldset className="zk-sub">
                  <legend>{t('zakat.wakalah.children')}</legend>
                  <ul className="chips">
                    {minors.map((k) => (
                      <li key={k.id}><label><input type="checkbox" checked={kids.includes(k.id)} onChange={() => setKids(toggle(kids, k.id))} /> <span dir="auto">{nameOf(k, i18n.language)}</span></label></li>
                    ))}
                  </ul>
                  <Problem k={errors.onBehalfOf} />
                </fieldset>
              )}
            </fieldset>

            <fieldset className="card zk-sec">
              <legend>{t('intake.wakalah.scopes')}</legend>
              <div className="zk-scopes">
                {WAKALAH_SCOPES.map((s) => (
                  <label key={s} className="zk-scope"><input type="checkbox" checked={scopes.includes(s)} onChange={() => setScopes(toggle(scopes, s))} /> <span>{t(`intake.wakalah.scope.${s}`)}</span></label>
                ))}
              </div>
              <Problem k={errors.scopes} />
              {scopes.includes('other') && <EField id={`${pre}-other`} label={t('intake.wakalah.otherProject')} err={errors.otherProject}>{(i, a) => <TextInput id={i} {...a} value={other} onValueChange={setOther} />}</EField>}
              <div className="grid">
                <EField id={`${pre}-from`} label={t('zakat.wakalah.validFrom')} err={errors.validFrom}>{(i, a) => <input id={i} {...a} type="date" dir="ltr" value={from} onChange={(e) => setFrom(e.target.value)} />}</EField>
                <EField id={`${pre}-for`} label={t('zakat.wakalah.validFor')}>
                  {(i, a) => (
                    <select id={i} {...a} value={validFor} onChange={(e) => setValidFor(e.target.value as typeof validFor)}>
                      <option value="revoked">{t('zakat.wakalah.untilRevoked')}</option>
                      <option value="twelve">{t('zakat.wakalah.twelve')}</option>
                      <option value="date">{t('zakat.wakalah.untilDate')}</option>
                    </select>
                  )}
                </EField>
                {validFor === 'date' && <EField id={`${pre}-until`} label={t('intake.wakalah.validUntil')} err={errors.validUntil}>{(i, a) => <input id={i} {...a} type="date" dir="ltr" value={until} onChange={(e) => setUntil(e.target.value)} />}</EField>}
              </div>
              {validFor === 'twelve' && <Problem k={errors.validUntil} />}
            </fieldset>

            <section className="card zk-sec">
              <h5>{t('zakat.wakalah.wordingTitle')}</h5>
              {wording.state === 'loading' && <p aria-busy="true">{t('common.loading')}</p>}
              {wording.state === 'failed' && (
                <div role="alert" className="notice error">
                  <p>{t('zakat.wakalah.loadFailed')}</p>
                  <button type="button" onClick={wording.retry}>{t('intake.formVersion.retry')}</button>
                </div>
              )}
              {wording.state === 'ready' && wording.shown && (
                <>
                  {wording.changed && <Notice kind="error">{t('zakat.wakalah.changed', { version: wording.shown.label })}</Notice>}
                  <WithLanguages langs={['ar', 'en']}>
                    <WakalahText lang="ar" testId="wording-ar" text={wording.shown.textAr} name={nameOf(member, 'ar')} guardian={guardian} scopes={scopes} project={other} />
                    <WakalahText lang="en" testId="wording-en" text={wording.shown.textEn} name={nameOf(member, 'en')} guardian={guardian} scopes={scopes} project={other} />
                  </WithLanguages>
                  {wording.changed && <label className="zk-scope"><input type="checkbox" checked={readNew} onChange={(e) => setReadNew(e.target.checked)} /> <span>{t('zakat.wakalah.readNew')}</span></label>}
                </>
              )}
            </section>

            <section className="card zk-sec">
              <h5>{t('zakat.wakalah.consentTitle')}</h5>
              <PillGroup name={`${pre}-method`} legend={t('intake.wakalah.method')} value={method} onChange={setMethod} err={errors.consentMethod}
                options={CONSENT_METHODS.map((c): [string, string] => [c, t(`intake.wakalah.methods.${c}`)])} />
              {method === 'verbal_witness' && (
                <div className="grid">
                  <EField id={`${pre}-w1`} label={t('intake.wakalah.witness1')} err={errors.witnessName}>{(i, a) => <TextInput id={i} {...a} value={w1} onValueChange={setW1} />}</EField>
                  <EField id={`${pre}-w2`} label={t('intake.wakalah.witness2')} err={errors.witnessName2}>{(i, a) => <TextInput id={i} {...a} value={w2} onValueChange={setW2} />}</EField>
                </div>
              )}
            </section>
            <button type="submit" className="primary" disabled={!canRecord}>{t('beneficiaries.wakalah.record')}</button>
          </fieldset>
        </form>
      )}
    </div>
  );
}
