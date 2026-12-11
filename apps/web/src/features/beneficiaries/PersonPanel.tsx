import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ageOn, CONSENT_METHODS, makeAddMemberSchema, makePersonPatchSchema, RecordWakalahSchema, RevokeWakalahSchema, ROLE_IN_HOUSEHOLD, SCHOOLING, WAKALAH_SCOPES } from '@bms/shared';
import { api } from '../../api/client';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { NumberInput, TextInput } from '../../ui/inputs';
import { WAKALAH_VERSION } from '../intake/model';
import { check, duplicatesOf, EField, errorKey, Problem, type DuplicateMatch } from './errors';
import { nameOf, type Member, type WakalahRow } from './types';
import { ZakatStatus } from './zakat';

export const ID_VISIBLE_MS = 30_000;

/**
 * "Show ID number": a POST that is not idempotent and never cached. The number lives only in this component's state,
 * so it is not in the query cache, storage or logs. It is cleared after 30 s and when the component unmounts.
 */
function RevealId({ personId, countryId, hasId }: { personId: string; countryId: string; hasId: boolean }) {
  const { t } = useTranslation();
  const [num, setNum] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; clearTimeout(timer.current); };
  }, []);
  const hide = () => { clearTimeout(timer.current); setNum(null); };
  const show = async () => {
    setErr(null);
    setBusy(true);
    try {
      const r = await api<{ idNumber: string }>(`/api/persons/${encodeURIComponent(personId)}/id-number`, { method: 'POST', headers: { 'x-country-id': countryId }, cache: 'no-store' });
      if (!alive.current) return;
      setNum(r.idNumber);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setNum(null), ID_VISIBLE_MS);
    } catch (e) {
      if (alive.current) setErr(errorKey(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  if (!hasId) return <p>{t('beneficiaries.person.noId')}</p>;
  return (
    <div>
      {num === null ? (
        <button type="button" disabled={busy} onClick={() => void show()}>{t('beneficiaries.person.showId')}</button>
      ) : (
        <p>{t('beneficiaries.person.idNumber')}: <Ltr><span data-testid="id-number">{num}</span></Ltr>{' '}
          <button type="button" onClick={hide}>{t('beneficiaries.person.hideId')}</button></p>
      )}
      <Problem k={err} />
    </div>
  );
}

const trim = (s: string) => s.trim();

/** Edit one person (mode edit) or add a member to the household (mode add). Only changed fields are sent when editing. */
export function PersonEditor({ mode, countryId, phoneCode, member, householdId, onDone, onCancel }: {
  mode: 'edit' | 'add'; countryId: string; phoneCode: string | undefined; member?: Member; householdId?: string; onDone: () => void; onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const m = member;
  const [f, setF] = useState({
    nameAr: m?.nameAr ?? '', nameEn: m?.nameEn ?? '', dob: m?.dob ?? '', gender: m?.gender ?? '', maritalStatus: m?.maritalStatus ?? '',
    idNumber: '', phone: m?.phones[0] ?? '', deceased: m?.deceased ?? false, roleInHousehold: 'child', relationToHead: '', schooling: '',
  });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [dups, setDups] = useState<DuplicateMatch[] | null>(null);
  const [busy, setBusy] = useState(false);
  const id = (k: string) => `pe-${mode}-${m?.id ?? 'new'}-${k}`;

  const build = (): Record<string, unknown> => {
    if (mode === 'add') {
      const o: Record<string, unknown> = { dob: f.dob, gender: f.gender, roleInHousehold: f.roleInHousehold };
      if (trim(f.nameAr)) o.nameAr = trim(f.nameAr);
      if (trim(f.nameEn)) o.nameEn = trim(f.nameEn);
      if (f.maritalStatus) o.maritalStatus = f.maritalStatus;
      if (trim(f.idNumber)) o.idNumber = trim(f.idNumber);
      if (trim(f.phone)) o.phone = trim(f.phone);
      if (trim(f.relationToHead)) o.relationToHead = trim(f.relationToHead);
      if (f.schooling) o.schooling = f.schooling;
      return o;
    }
    const o: Record<string, unknown> = {};
    if (trim(f.nameAr) !== (m!.nameAr ?? '')) o.nameAr = trim(f.nameAr) || null;
    if (trim(f.nameEn) !== (m!.nameEn ?? '')) o.nameEn = trim(f.nameEn) || null;
    if (f.dob !== (m!.dob ?? '')) o.dob = f.dob;
    if (f.gender !== (m!.gender ?? '') && f.gender) o.gender = f.gender;
    if (f.maritalStatus !== (m!.maritalStatus ?? '')) o.maritalStatus = f.maritalStatus || null;
    if (trim(f.idNumber)) o.idNumber = trim(f.idNumber);
    if (trim(f.phone) !== (m!.phones[0] ?? '')) o.phone = trim(f.phone) || null;
    if (f.deceased !== m!.deceased) o.deceased = f.deceased;
    return o;
  };

  const submit = async (confirmDuplicates: boolean) => {
    setFailure(null);
    const body = build();
    const r = mode === 'add' ? check(makeAddMemberSchema(phoneCode), body) : check(makePersonPatchSchema(phoneCode), body);
    if (!r.ok) { setErrors(r.errors); return; }
    setErrors({});
    setBusy(true);
    try {
      const path = mode === 'add' ? `/api/households/${encodeURIComponent(householdId)}/members` : `/api/persons/${encodeURIComponent(m!.id)}`;
      await api(path, { method: mode === 'add' ? 'POST' : 'PATCH', headers: { 'x-country-id': countryId }, json: confirmDuplicates ? { ...body, confirmDuplicates: true } : body });
      setDups(null);
      onDone();
    } catch (e) {
      const d = duplicatesOf(e);
      setDups(d);
      if (!d) setFailure(errorKey(e));
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'add' ? t('beneficiaries.member.add') : t('beneficiaries.person.edit');
  return (
    <form className="card" noValidate aria-label={title} onSubmit={(e) => { e.preventDefault(); void submit(false); }}>
      <h3>{title}</h3>
      <div className="grid">
        <EField id={id('ar')} label={t('intake.person.nameAr')} err={errors.nameAr}>{(i, a) => <TextInput id={i} {...a} value={f.nameAr} onValueChange={(v) => set({ nameAr: v })} />}</EField>
        <EField id={id('en')} label={t('intake.person.nameEn')} err={errors.nameEn}>{(i, a) => <TextInput id={i} {...a} value={f.nameEn} onValueChange={(v) => set({ nameEn: v })} />}</EField>
        <EField id={id('dob')} label={t('intake.person.dob')} err={errors.dob}>{(i, a) => <input id={i} {...a} type="date" dir="ltr" value={f.dob} onChange={(e) => set({ dob: e.target.value })} />}</EField>
        <EField id={id('gender')} label={t('intake.person.gender')} err={errors.gender}>
          {(i, a) => (
            <select id={i} {...a} value={f.gender} onChange={(e) => set({ gender: e.target.value })}>
              <option value="">{t('intake.choose')}</option>
              {['female', 'male'].map((g) => <option key={g} value={g}>{t(`intake.gender.${g}`)}</option>)}
            </select>
          )}
        </EField>
        <EField id={id('marital')} label={t('intake.person.marital')} err={errors.maritalStatus}>
          {(i, a) => (
            <select id={i} {...a} value={f.maritalStatus} onChange={(e) => set({ maritalStatus: e.target.value })}>
              <option value="">{t('intake.choose')}</option>
              {['single', 'married', 'divorced', 'widowed'].map((s) => <option key={s} value={s}>{t(`intake.marital.${s}`)}</option>)}
            </select>
          )}
        </EField>
        <EField id={id('idn')} label={mode === 'edit' ? t('beneficiaries.person.newId') : t('intake.person.idNumber')} err={errors.idNumber}>
          {(i, a) => <NumberInput id={i} {...a} inputMode="text" autoComplete="off" value={f.idNumber} onValueChange={(v) => set({ idNumber: v })} />}
        </EField>
        <EField id={id('phone')} label={t('intake.person.phone')} err={errors.phone}>{(i, a) => <NumberInput id={i} {...a} inputMode="tel" value={f.phone} onValueChange={(v) => set({ phone: v })} />}</EField>
        {mode === 'add' && (
          <>
            <EField id={id('role')} label={t('beneficiaries.member.role')} err={errors.roleInHousehold}>
              {(i, a) => (
                <select id={i} {...a} value={f.roleInHousehold} onChange={(e) => set({ roleInHousehold: e.target.value })}>
                  {ROLE_IN_HOUSEHOLD.filter((r) => r !== 'head').map((r) => <option key={r} value={r}>{t(`beneficiaries.roles.${r}`)}</option>)}
                </select>
              )}
            </EField>
            <EField id={id('rel')} label={t('beneficiaries.member.relation')} err={errors.relationToHead}>{(i, a) => <TextInput id={i} {...a} value={f.relationToHead} onValueChange={(v) => set({ relationToHead: v })} />}</EField>
            <EField id={id('school')} label={t('intake.child.schooling')} err={errors.schooling}>
              {(i, a) => (
                <select id={i} {...a} value={f.schooling} onChange={(e) => set({ schooling: e.target.value })}>
                  <option value="">{t('intake.choose')}</option>
                  {SCHOOLING.map((s) => <option key={s} value={s}>{t(`intake.schooling.${s}`)}</option>)}
                </select>
              )}
            </EField>
          </>
        )}
      </div>
      {mode === 'edit' && <label><input type="checkbox" checked={f.deceased} onChange={(e) => set({ deceased: e.target.checked })} /> {t('beneficiaries.person.deceased')}</label>}
      {errors._ && <Problem k={errors._} />}
      {failure && <Notice kind="error">{t(failure)}</Notice>}
      {dups && (
        <div role="alertdialog" aria-label={t('intake.dup.title')} data-testid="duplicates">
          <p>{t('intake.dup.help')}</p>
          <ul>{dups.map((d, i) => <li key={`${d.personId}-${i}`}>{d.refCode ? <Ltr>{d.refCode}</Ltr> : t('intake.dup.noRef')} · <span dir="auto">{d.personName}</span></li>)}</ul>
          <button type="button" className="primary" disabled={busy} onClick={() => void submit(true)}>{t('intake.dup.anyway')}</button>
        </div>
      )}
      <p>
        <button type="submit" className="primary" disabled={busy}>{t('common.save')}</button>{' '}
        {onCancel && <button type="button" onClick={onCancel}>{t('common.cancel')}</button>}
      </p>
    </form>
  );
}

const today = () => new Date().toISOString().slice(0, 10);
const isActive = (w: WakalahRow) => !w.revokedAt && w.validFrom <= today() && (!w.validUntil || w.validUntil >= today());

function WakalahPanel({ member, minors, countryId, canEdit, onChanged }: { member: Member; minors: Member[]; countryId: string; canEdit: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const rows = useQuery({ queryKey: ['wakalah', member.id], queryFn: () => api<WakalahRow[]>(`/api/persons/${encodeURIComponent(member.id)}/wakalah`, { headers: { 'x-country-id': countryId } }), retry: false });
  const [scopes, setScopes] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const [method, setMethod] = useState('');
  const [w1, setW1] = useState('');
  const [w2, setW2] = useState('');
  const [until, setUntil] = useState('');
  const [kids, setKids] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState<string | undefined>();
  const adult = !member.dob || ageOn(member.dob, new Date()) >= 18;
  const pre = `wk-${member.id}`;
  const done = async () => { await qc.invalidateQueries({ queryKey: ['wakalah', member.id] }); onChanged(); };

  const record = async () => {
    setFailure(null);
    const body: Record<string, unknown> = { scopes, consentMethod: method, wordingVersion: WAKALAH_VERSION, onBehalfOf: kids };
    if (other.trim()) body.otherProject = other.trim();
    if (w1.trim()) body.witnessName = w1.trim();
    if (w2.trim()) body.witnessName2 = w2.trim();
    if (until) body.validUntil = until;
    const r = check(RecordWakalahSchema, body);
    if (!r.ok) { setErrors(r.errors); return; }
    setErrors({});
    try {
      await api(`/api/persons/${encodeURIComponent(member.id)}/wakalah`, { method: 'POST', headers: { 'x-country-id': countryId }, json: body });
      setScopes([]); setOther(''); setMethod(''); setW1(''); setW2(''); setUntil(''); setKids([]);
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
    } catch (e) { setFailure(errorKey(e)); }
  };
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const active = (Array.isArray(rows.data) ? rows.data : []).filter(isActive);
  return (
    <div data-testid="wakalah">
      <h4>{t('beneficiaries.wakalah.title')}</h4>
      {rows.isError && <Notice kind="error">{t(errorKey(rows.error))}</Notice>}
      {active.length === 0 && rows.data && <p>{t('beneficiaries.wakalah.none')}</p>}
      <ul>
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
      <Problem k={failure} />
      {canEdit && adult && (
        <form noValidate aria-label={t('intake.wakalah.record')} onSubmit={(e) => { e.preventDefault(); void record(); }}>
          <fieldset>
            <legend>{t('intake.wakalah.record')}</legend>
            {WAKALAH_SCOPES.map((s) => (
              <label key={s} style={{ display: 'block' }}><input type="checkbox" checked={scopes.includes(s)} onChange={() => setScopes(toggle(scopes, s))} /> {t(`intake.wakalah.scope.${s}`)}</label>
            ))}
            <Problem k={errors.scopes} />
            {scopes.includes('other') && <EField id={`${pre}-other`} label={t('intake.wakalah.otherProject')} err={errors.otherProject}>{(i, a) => <TextInput id={i} {...a} value={other} onValueChange={setOther} />}</EField>}
            <EField id={`${pre}-method`} label={t('intake.wakalah.method')} err={errors.consentMethod}>
              {(i, a) => (
                <select id={i} {...a} value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="">{t('intake.choose')}</option>
                  {CONSENT_METHODS.map((c) => <option key={c} value={c}>{t(`intake.wakalah.methods.${c}`)}</option>)}
                </select>
              )}
            </EField>
            {method === 'verbal_witness' && (
              <>
                <EField id={`${pre}-w1`} label={t('intake.wakalah.witness1')} err={errors.witnessName}>{(i, a) => <TextInput id={i} {...a} value={w1} onValueChange={setW1} />}</EField>
                <EField id={`${pre}-w2`} label={t('intake.wakalah.witness2')} err={errors.witnessName2}>{(i, a) => <TextInput id={i} {...a} value={w2} onValueChange={setW2} />}</EField>
              </>
            )}
            <EField id={`${pre}-until`} label={t('intake.wakalah.validUntil')} err={errors.validUntil}>{(i, a) => <input id={i} {...a} type="date" dir="ltr" value={until} onChange={(e) => setUntil(e.target.value)} />}</EField>
            {minors.length > 0 && (
              <fieldset>
                <legend>{t('beneficiaries.wakalah.onBehalf')}</legend>
                {minors.map((k) => (
                  <label key={k.id} style={{ display: 'block' }}><input type="checkbox" checked={kids.includes(k.id)} onChange={() => setKids(toggle(kids, k.id))} /> <span dir="auto">{nameOf(k, i18n.language)}</span></label>
                ))}
              </fieldset>
            )}
            <button type="submit" className="primary">{t('beneficiaries.wakalah.record')}</button>
          </fieldset>
        </form>
      )}
    </div>
  );
}

/** One member's detail: ID number (on request), edit form, and wakalah. Edit controls need `records_edit`. */
export function PersonPanel({ member, members, countryId, phoneCode, canEdit, onChanged, onClose }: {
  member: Member; members: Member[]; countryId: string; phoneCode: string | undefined; canEdit: boolean; onChanged: () => void; onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [editing, setEditing] = useState(false);
  const minors = members.filter((x) => x.id !== member.id && !x.deceased && x.dob && ageOn(x.dob, new Date()) < 18);
  return (
    <section className="card" aria-label={nameOf(member, i18n.language)} data-testid="person-panel">
      <h3 dir="auto">{nameOf(member, i18n.language)}</h3>
      <p>{t('beneficiaries.col.zakat')}: <ZakatStatus status={member.determination?.status} expired={member.determination?.expired ?? false} /></p>
      <RevealId key={member.id} personId={member.id} countryId={countryId} hasId={member.idLast4 !== null} />
      {canEdit && !editing && <button type="button" onClick={() => setEditing(true)}>{t('beneficiaries.person.edit')}</button>}
      {canEdit && editing && <PersonEditor mode="edit" countryId={countryId} phoneCode={phoneCode} member={member} onDone={() => { setEditing(false); onChanged(); }} onCancel={() => setEditing(false)} />}
      <WakalahPanel member={member} minors={minors} countryId={countryId} canEdit={canEdit} onChanged={onChanged} />
      <p><button type="button" onClick={onClose}>{t('beneficiaries.person.close')}</button></p>
    </section>
  );
}
