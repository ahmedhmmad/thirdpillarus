import { WithLanguages } from '../../i18n/WithLanguages';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ageOn, CONSENT_METHODS, RecordWakalahSchema, RevokeWakalahSchema, WAKALAH_SCOPES } from '@bms/shared';
import { api } from '../../api/client';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import { check, EField, errorKey, errorVars, Problem } from '../beneficiaries/errors';
import { nameOf, type Member, type WakalahRow } from '../beneficiaries/types';
import { PillGroup } from '../../ui/PillGroup';
import { WAKALAH_VERSION } from '../intake/model';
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

/** The authorization text in one language, as it is read aloud: the signer, who it covers, and the chosen scopes. */
function Wording({ lang, member, guardian, scopes, project }: { lang: 'ar' | 'en'; member: Member; guardian: boolean; scopes: string[]; project: string }) {
  const { t } = useTranslation();
  const o = { lng: lang };
  return (
    <div lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} data-testid={`wording-${lang}`} className="tile zk-wording">
      <p>{t('zakat.wording.intro', { ...o, name: nameOf(member, lang), guardian: guardian ? 'yes' : 'no' })}</p>
      {scopes.length === 0 ? (
        <p>{t('zakat.wording.none', o)}</p>
      ) : (
        <ul>{scopes.map((s) => <li key={s}>{t(`zakat.wording.clause.${s}`, { ...o, project: project.trim() || '…' })}</li>)}</ul>
      )}
      <p>{t('zakat.wording.outro', o)}</p>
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
  const pre = `wk-${member.id}`;
  const done = async () => { await qc.invalidateQueries({ queryKey: ['wakalah', member.id] }); onChanged(); };
  const guardian = signing === 'guardian' && minors.length > 0;

  const record = async () => {
    setFailure(null);
    const body: Record<string, unknown> = { scopes, consentMethod: method, wordingVersion: WAKALAH_VERSION, onBehalfOf: guardian ? kids : [] };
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
    } catch (e) { setFailure(errorKey(e)); }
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
          </li>
        ))}
      </ul>
      <Problem k={failure} vars={failureVars} />
      {canEdit && adult && (
        <form className="zk-form" noValidate aria-label={t('intake.wakalah.record')} onSubmit={(e) => { e.preventDefault(); void record(); }}>
          <fieldset className="zk-top">
            <legend>{t('intake.wakalah.record')}</legend>
            <p className="zk-version">
              <span className="badge tone-warn" data-testid="wakalah-version">{t('zakat.wakalah.version', { version: WAKALAH_VERSION })}</span>{' '}
              <small>{t('zakat.wakalah.draft')}</small>
            </p>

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
              <WithLanguages langs={['ar', 'en']}>
              <Wording lang="ar" member={member} guardian={guardian} scopes={WAKALAH_SCOPES.filter((s) => scopes.includes(s))} project={other} />
              <Wording lang="en" member={member} guardian={guardian} scopes={WAKALAH_SCOPES.filter((s) => scopes.includes(s))} project={other} />
              </WithLanguages>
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
            <button type="submit" className="primary">{t('beneficiaries.wakalah.record')}</button>
          </fieldset>
        </form>
      )}
    </div>
  );
}
