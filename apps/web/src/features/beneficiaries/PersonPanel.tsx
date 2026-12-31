import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ageOn, makeAddMemberSchema, makePersonPatchSchema, ROLE_IN_HOUSEHOLD, SCHOOLING } from '@bms/shared';
import { api } from '../../api/client';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { NumberInput, TextInput } from '../../ui/inputs';
import { Assessment } from '../zakat/Assessment';
import { Wakalah } from '../zakat/Wakalah';
import { check, duplicatesOf, EField, errorKey, Problem, type DuplicateMatch } from './errors';
import { AnswerLines } from './FormAnswers';
import { nameOf, type Household, type Member } from './types';
import { ZakatStatus } from './zakat';

export const ID_VISIBLE_MS = 30_000;

/**
 * "Show ID number": a POST that is not idempotent and never cached. The number lives only in this component's state,
 * so it is not in the query cache, storage or logs. It is cleared after 30 s and when the component unmounts.
 */
function RevealId({ personId, countryId, last4 }: { personId: string; countryId: string; last4: string | null }) {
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
  if (last4 === null) return <p className="hh-muted">{t('beneficiaries.person.noId')}</p>;
  // Masked (the last four digits the table already shows) until "Show ID number"; always LTR.
  return (
    <div className="hh-id">
      <span className="hh-label">{t('beneficiaries.person.idNumber')}</span>
      <span className="hh-id-row">
        {num === null ? (
          <>
            <Ltr>{`••••${last4}`}</Ltr>
            <button type="button" className="compact" disabled={busy} onClick={() => void show()}>{t('beneficiaries.person.showId')}</button>
          </>
        ) : (
          <>
            <Ltr><span data-testid="id-number">{num}</span></Ltr>
            <button type="button" className="compact" onClick={hide}>{t('beneficiaries.person.hideId')}</button>
          </>
        )}
      </span>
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
      {mode === 'edit' && <label className="hh-check"><input type="checkbox" checked={f.deceased} onChange={(e) => set({ deceased: e.target.checked })} /> {t('beneficiaries.person.deceased')}</label>}
      {errors._ && <Problem k={errors._} />}
      {failure && <Notice kind="error">{t(failure)}</Notice>}
      {dups && (
        <div role="alertdialog" className="tile tone-warn" aria-label={t('intake.dup.title')} data-testid="duplicates">
          <p>{t('intake.dup.help')}</p>
          <ul>{dups.map((d, i) => <li key={`${d.personId}-${i}`}>{d.refCode ? <Ltr>{d.refCode}</Ltr> : t('intake.dup.noRef')} · <span dir="auto">{d.personName}</span></li>)}</ul>
          <div className="hh-actions"><button type="button" className="primary" disabled={busy} onClick={() => void submit(true)}>{t('intake.dup.anyway')}</button></div>
        </div>
      )}
      <div className="hh-actions">
        <button type="submit" className="primary" disabled={busy}>{t('common.save')}</button>
        {onCancel && <button type="button" onClick={onCancel}>{t('common.cancel')}</button>}
      </div>
    </form>
  );
}

/** One member's detail: ID number (on request), edit form, wakalah and zakat assessments. Edit controls need `records_edit`. */
export function PersonPanel({ member, members, relations = [], countryId, phoneCode, currency, canEdit, canAssess, canReadAssessments, onChanged, onClose }: {
  member: Member; members: Member[]; relations?: Household['relations']; countryId: string; phoneCode: string | undefined; currency: string; canEdit: boolean; canAssess: boolean; canReadAssessments: boolean; onChanged: () => void; onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [editing, setEditing] = useState(false);
  const minors = members.filter((x) => x.id !== member.id && !x.deceased && x.dob && ageOn(x.dob, new Date()) < 18);
  // what the form said about this person, and about their father when he is not a member
  const fathers = (relations ?? []).filter((r) => r.personId === member.id && r.relation === 'father' && !r.relatedPersonId && r.status);
  const rows: Array<[string, string]> = [
    ...(member.relationToHead ? [[t('intake.person.relation'), t(`intake.relation.${member.relationToHead}`, { defaultValue: member.relationToHead })] as [string, string]] : []),
    ...(member.schooling ? [[t('intake.child.schooling'), t(`intake.schooling.${member.schooling}`, { defaultValue: t('beneficiaries.other') })] as [string, string]] : []),
    ...(member.email ? [[t('beneficiaries.person.email'), member.email] as [string, string]] : []),
    ...fathers.map((r) => [t('field.intake.ownFatherStatus'), t(`intake.parentStatus.${r.status}`, { defaultValue: t('beneficiaries.other') })] as [string, string]),
  ];
  return (
    <section className="card emphasis hh-panel" aria-label={nameOf(member, i18n.language)} data-testid="person-panel">
      {/* HouseholdView.dc.html's selected-person aside: name, zakat status tile, ID, then the person's records. */}
      <h3 dir="auto">{nameOf(member, i18n.language)}</h3>
      <p className="tile hh-zakat-tile"><span className="hh-label">{t('beneficiaries.col.zakat')}</span> <ZakatStatus status={member.determination?.status} expired={member.determination?.expired ?? false} /></p>
      <RevealId key={member.id} personId={member.id} countryId={countryId} last4={member.idLast4} />
      <AnswerLines rows={rows} answers={{ ...fathers[0]?.details?.answers, ...member.answers }} />
      {canEdit && !editing && <div className="hh-actions"><button type="button" onClick={() => setEditing(true)}>{t('beneficiaries.person.edit')}</button></div>}
      {canEdit && editing && <PersonEditor mode="edit" countryId={countryId} phoneCode={phoneCode} member={member} onDone={() => { setEditing(false); onChanged(); }} onCancel={() => setEditing(false)} />}
      <Wakalah member={member} minors={minors} countryId={countryId} canEdit={canEdit} onChanged={onChanged} />
      {(canAssess || canReadAssessments) && <Assessment member={member} countryId={countryId} currency={currency} canAssess={canAssess} onChanged={onChanged} />}
      <div className="hh-actions"><button type="button" className="quiet" onClick={onClose}>{t('beneficiaries.person.close')}</button></div>
    </section>
  );
}
