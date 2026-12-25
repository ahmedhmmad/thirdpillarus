import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ageOn, FAMILY_TYPES, type FamilyType } from '@bms/shared';
import { api } from '../../api/client';
import { useCountries } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceNotice } from '../../app/WorkspaceGate';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { countriesWith, useMe } from '../auth/me';
import { Address } from './Address';
import { Children } from './Children';
import { Consent } from './Consent';
import { MissingDocuments } from './MissingDocuments';
import { Medical } from './Medical';
import {
  ADULT_RELATIONS, allPeople, applyFamilyType, consentComplete, initialForm, newPerson, planUnits, relationGender, setRelation, toPayload,
  type FormPatch, type IntakeForm, type PersonForm,
} from './model';
import { Err, PersonFields } from './PersonFields';
import { FormSettingsContext, resolvedOf, usePublishedForm } from './formSettings';
import { useIntakeDraft } from './useIntakeDraft';
import { classifyApiError, validateForm, type ApiFailure, type DuplicateMatch, type Problem } from './validate';
import { useWakalahWording } from '../zakat/useWakalahWording';
import { adultBadge, childBadge, useZakatInputs } from './zakat';
import './intake.css';

const uuid = (): string => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
const LOCKED_GENDER: FamilyType[] = ['single_mother', 'single_father', 'two_parents'];

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="card" aria-label={`${n}. ${title}`}>
      <h2>{n}. {title}</h2>
      {children}
    </section>
  );
}

interface CountryCtx { countryId: string; code: string; permissions: string[] }

function IntakeFormView({ country }: { country: CountryCtx }) {
  const { t } = useTranslation();
  const countries = useCountries().data?.items;
  const row = countries?.find((c) => c.id === country.countryId);
  const currency = row?.currency ?? 'USD';
  const includeMedical = country.permissions.includes('medical');
  // the active country's published form version: its labels and required flags, and its number on the submit (none: today's form)
  const published = usePublishedForm(country.countryId);
  const formSettings = published.settings;
  const resolved = useMemo(() => resolvedOf(formSettings), [formSettings]);
  // the wakalah text the person reads here; its version goes with the consent
  const wording = useWakalahWording();
  const wakalahVersion = wording.shown?.label ?? undefined;

  const [form, setForm] = useState<IntakeForm>(initialForm);
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [duplicates, setDuplicates] = useState<DuplicateMatch[] | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<string[] | null>(null);

  const update = (patch: FormPatch) => {
    setTouched(true);
    setForm((f) => ({ ...f, ...(typeof patch === 'function' ? patch(f) : patch) }));
  };
  const people = useMemo(() => allPeople(form), [form]);
  const payload = useMemo(() => toPayload(form, { currency, includeMedical, withIds: true, wakalahVersion }), [form, currency, includeMedical, wakalahVersion]);
  const draft = useIntakeDraft(country.countryId, payload, touched && !done);

  // ---- names and labels ----
  const nameOf = (p: PersonForm) => p.nameAr.trim() || p.nameEn.trim() || '';
  const adultTitle = (i: number) => t('intake.adult.n', { n: i + 1 });
  const childTitle = (i: number) => t('intake.child.n', { n: i + 1 });
  const labelOf = (key: string) => {
    const ai = form.adults.findIndex((a) => a.key === key);
    if (ai >= 0) return nameOf(form.adults[ai]!) || adultTitle(ai);
    const ci = form.children.findIndex((c) => c.key === key);
    return ci >= 0 ? nameOf(form.children[ci]!) || childTitle(ci) : key;
  };
  const labelled = people.map((p) => ({ key: p.key, label: labelOf(p.key) }));

  // ---- zakat preview ----
  const wantPrices = people.some((p) => p.muslim !== '');
  const inputs = useZakatInputs(country.countryId, currency, wantPrices);
  const applicant = adultBadge(form.adults[0] ?? newPerson('a'), inputs, currency);
  const adultBadges = form.adults.map((a, i) => (i === 0 ? applicant.badge : adultBadge(a, inputs, currency).badge));
  const badgeOfChild = (c: PersonForm) => childBadge(c, form, applicant.assessment, inputs, currency);

  // ---- units ----
  const units = useMemo(() => planUnits(form, currency), [form, currency]);
  const unitHeadLabel = (headKey: string) => labelOf(headKey);

  // ---- problems ----
  const [serverProblems, setServerProblems] = useState<Problem[]>([]);
  const clientProblems = useMemo(
    () => (attempted ? validateForm(form, { phoneCode: row?.phoneCode, currency, includeMedical, wakalahVersion, resolved }) : []),
    [attempted, form, row?.phoneCode, currency, includeMedical, wakalahVersion, resolved],
  );
  const idServer: Problem[] = failure?.kind === 'id' && failure.memberKey
    ? [{ path: ['units', 0, 'members', people.findIndex((p) => p.key === failure.memberKey), 'idNumber'], key: 'intake.err.idRange' }]
    : [];
  const problems = [...clientProblems, ...serverProblems, ...idServer];
  const errors: Record<string, string> = {};
  for (const p of problems) if (!errors[p.path.join('.')]) errors[p.path.join('.')] = p.key;
  // A child's Sayyid answer is the father's: show that problem on the father's field.
  const childSayyid = form.children.map((c) => errors[`units.0.members.${people.findIndex((x) => x.key === c.key)}.sayyid`]).find(Boolean);
  if (childSayyid && form.familyType !== 'two_parents' && form.familyType !== 'single_father') errors.fatherSayyid = childSayyid;
  const memberErrors = (key: string): Record<string, string> => {
    const idx = people.findIndex((p) => p.key === key);
    const prefix = `units.0.members.${idx}.`;
    return Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
  };
  const summary = problems.map((p) => {
    const idx = p.path[0] === 'units' && p.path[2] === 'members' ? Number(p.path[3]) : -1;
    const medKey = p.path[0] === 'medical' && p.path[1] === 'persons' ? Object.keys(form.medical)[Number(p.path[2])] : undefined;
    const who = idx >= 0 && people[idx] ? `${labelOf(people[idx]!.key)}: ` : medKey ? `${labelOf(medKey)}: ` : '';
    return `${who}${t(p.key)}`;
  });
  const uniqueSummary = [...new Set(summary)];

  // ---- submit ----
  // never submitted without the version the entry opened on
  const canSubmit = consentComplete(form) && !submitting && !done && published.state === 'ready' && wording.state === 'ready';
  const submit = async (confirmDuplicates: boolean) => {
    setAttempted(true);
    setFailure(null);
    setServerProblems([]);
    if (published.state !== 'ready' || wording.state !== 'ready') return;
    if (validateForm(form, { phoneCode: row?.phoneCode, currency, includeMedical, wakalahVersion, resolved }).length > 0) return;
    setSubmitting(true);
    try {
      const id = await draft.flush();
      if (!id) return;
      const r = await api<{ householdIds: string[] }>(`/api/intake/drafts/${id}/submit`, {
        headers: { 'x-country-id': country.countryId, 'Idempotency-Key': uuid() },
        json: { ...(confirmDuplicates ? { confirmDuplicates: true } : {}), ...(formSettings.version !== null ? { formVersion: formSettings.version } : {}) },
      });
      setDuplicates(null);
      setDone(r.householdIds);
    } catch (e) {
      const f = classifyApiError(e);
      if (f.kind === 'duplicates') setDuplicates(f.matches);
      else {
        setDuplicates(null);
        if (f.kind === 'validation') setServerProblems(f.problems);
        // a new wakalah text was approved meanwhile: show it, and ask for the acknowledgement again; every other answer stays
        if (f.kind === 'wakalahChanged') { update({ wakalahAck: false }); wording.replace(); }
        setFailure(f);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const type = form.familyType;
  const showChildren = type !== '' && type !== 'no_children' && type !== 'elderly';
  const relations = ADULT_RELATIONS.filter((r) => (r === 'wife' || r === 'co_wife' ? type === 'two_parents' : true));
  let n = 0;
  const sec = () => (n += 1);
  const adultFlags = (a: PersonForm, i: number) => ({
    genderLocked: i === 0 ? LOCKED_GENDER.includes(type as FamilyType) : Boolean(relationGender(a.relation)),
  });
  const failureMessage = failure && (failure.kind === 'wakalahChanged' ? t('intake.api.wakalahChanged') : failure.kind === 'message' ? t(failure.key) : failure.kind === 'consent' ? t('intake.api.consentMissing', { names: failure.personKeys.map(labelOf).join(', ') }) : null);

  if (done) {
    return (
      <div className="card">
        <Notice kind="ok">{t('intake.submitted', { count: done.length })}</Notice>
        {done.map((h) => <Link key={h} className="primary" to={`/intake/program-fit/${encodeURIComponent(h)}`}>{t('programFit.nextPlain')}</Link>)}
        <Link to="/beneficiaries">{t('nav.beneficiaries')}</Link>
      </div>
    );
  }

  const body = (
    <form className="intake" noValidate onSubmit={(e) => { e.preventDefault(); void submit(false); }}>
      <p className="in-meta" aria-live="polite" data-testid="draft-status" data-state={draft.status}>
        {t('intake.draft.note')} {draft.status !== 'idle' && `· ${t(`intake.draft.${draft.status}`)}`}
      </p>
      {draft.status === 'error' && draft.failure && draft.failure.kind !== 'id' && (
        <Notice kind="error">{draft.failure.kind === 'message' ? t(draft.failure.key) : t('common.error')}</Notice>
      )}

      <Section n={sec()} title={t('intake.s.familyType')}>
        {/* Intake.dc.html draws the family types as large selectable cards; they stay real radios (arrow keys, labels). */}
        <fieldset className="in-ftype-group">
          <legend className="label">{t('intake.chooseOne')}</legend>
          <div className="in-ftypes">
            {FAMILY_TYPES.map((ft) => (
              <label key={ft} className="in-ftype">
                <input type="radio" name="familyType" value={ft} checked={type === ft} onChange={() => { setTouched(true); setForm((f) => applyFamilyType(f, ft)); }} /> <span>{t(`intake.familyType.${ft}`)}</span>
              </label>
            ))}
          </div>
          <Err k={errors.familyType} />
        </fieldset>
      </Section>

      {type !== '' && (
        <Section n={sec()} title={t('intake.s.adults')}>
          {form.adults.map((a, i) => (
            <PersonFields
              key={a.key}
              person={a}
              title={adultTitle(i)}
              isChild={false}
              isApplicant={i === 0}
              familyType={type}
              {...adultFlags(a, i)}
              errors={memberErrors(a.key)}
              badge={adultBadges[i]!}
              others={labelled}
              relations={relations}
              onChange={(patch) => update((f) => ({ adults: f.adults.map((x) => (x.key === a.key ? { ...x, ...(typeof patch === 'function' ? patch(x) : patch) } : x)) }))}
              onRelation={(rel) => { setTouched(true); setForm((f) => setRelation(f, a.key, rel)); }}
              {...(i > 0 ? { onRemove: () => update((f) => ({ adults: f.adults.filter((x) => x.key !== a.key), unticked: f.unticked.filter((k) => k !== a.key) })) } : {})}
            />
          ))}
          {type !== 'elderly' && <button type="button" className="in-add" onClick={() => update((f) => ({ adults: [...f.adults, newPerson('a')] }))}>{t('intake.adult.add')}</button>}
          <Err k={errors['units']} />
        </Section>
      )}

      {type !== '' && (
        <Section n={sec()} title={t('intake.s.address')}>
          <Address form={form} errors={errors} onChange={update} />
        </Section>
      )}

      {showChildren && (
        <Section n={sec()} title={t(type === 'kin' || type === 'nonkin' ? 'intake.s.childrenCare' : 'intake.s.children')}>
          <Children form={form} onChange={update} memberErrors={memberErrors} errors={errors} badgeOf={badgeOfChild} others={labelled} childTitle={childTitle} />
        </Section>
      )}

      {type !== '' && includeMedical && (
        <Section n={sec()} title={t('intake.s.medical')}>
          <Medical form={form} people={labelled} errors={errors} onChange={(fn) => update((f) => ({ medical: fn(f.medical) }))} />
        </Section>
      )}

      {type !== '' && (
        <Section n={sec()} title={t('intake.s.documents')}>
          <MissingDocuments form={form} people={labelled} onChange={(fn) => update((f) => ({ missing: fn(f.missing) }))} />
        </Section>
      )}

      {type !== '' && (
        <Section n={sec()} title={t('intake.s.notes')}>
          <div className="field">
            <label className="label" htmlFor="in-notes">{t('intake.notes.label')}</label>
            <textarea id="in-notes" dir="auto" rows={4} value={form.caseWorkerNotes} onChange={(e) => update({ caseWorkerNotes: e.target.value })} />
          </div>
        </Section>
      )}

      {type !== '' && (
        <Section n={sec()} title={t('intake.s.consent')}>
          <Consent
            form={form}
            wording={wording}
            units={units}
            labelOf={labelOf}
            indexOf={(k) => people.findIndex((p) => p.key === k)}
            isMinor={(k) => form.children.some((c) => c.key === k && c.dob !== '' && ageOn(c.dob, new Date()) < 18)}
            hasPhone={(k) => (people.find((p) => p.key === k)?.phone ?? '').trim() !== ''}
            errors={errors}
            onChange={update}
          />
        </Section>
      )}

      {type !== '' && (
        <div className="card emphasis" data-testid="units-preview">
          <h2>{t('intake.units.title')} · <span data-testid="units-count">{units.length}</span></h2>
          <ul className="in-units">
            {units.map((u, i) => (
              <li key={u.memberKeys.join('|')} className="tile">
                <strong>{t(u.kind === 'main' ? 'intake.unit.main' : `intake.unit.${u.linkReason}`, { n: i + 1 })}</strong> · {t('intake.units.head', { name: unitHeadLabel(u.headKey) })}
              </li>
            ))}
          </ul>
        </div>
      )}

      {duplicates && (
        <div className="notice error in-dup" role="alertdialog" aria-label={t('intake.dup.title')} data-testid="duplicates">
          <h2>{t('intake.dup.title')}</h2>
          <p>{t('intake.dup.help')}</p>
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('beneficiaries.col.ref')}</th>
                  <th scope="col">{t('beneficiaries.col.name')}</th>
                  <th scope="col">{t('intake.dup.matchedOn')}</th>
                </tr>
              </thead>
              <tbody>
                {duplicates.map((d, i) => (
                  <tr key={`${d.householdId}-${i}`}>
                    <td>{d.refCode ? <Ltr>{d.refCode}</Ltr> : t('intake.dup.noRef')}</td>
                    <td><span dir="auto">{d.personName}</span></td>
                    <td>{t(`intake.dup.on.${d.matchedOn}`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <div className="in-actions">
            <button type="button" onClick={() => setDuplicates(null)}>{t('common.cancel')}</button>
            <button type="button" className="primary" disabled={submitting} onClick={() => void submit(true)}>{t('intake.dup.anyway')}</button>
          </div>
        </div>
      )}

      {type !== '' && (
        <div className="in-footer">
          {!consentComplete(form) && <p className="in-meta">{t(form.unticked.length > 0 ? 'intake.blocked.consent' : 'intake.blocked.ack')}</p>}
          {uniqueSummary.length > 0 && (
            <div role="alert" className="notice error" data-testid="problems">
              <p>{t('intake.blocked.fix')}</p>
              <ul>{uniqueSummary.map((s) => <li key={s}>{s}</li>)}</ul>
            </div>
          )}
          {failureMessage && <Notice kind="error">{failureMessage}</Notice>}
          {published.state === 'failed' && (
            <div role="alert" className="notice error" data-testid="form-version-failed">
              <p>{t('intake.formVersion.failed')}</p>
              <button type="button" onClick={published.retry}>{t('intake.formVersion.retry')}</button>
            </div>
          )}
          <div className="in-actions">
            <Link to="/beneficiaries" className="in-cancel">{t('common.cancel')}</Link>
            <button type="submit" className="primary large" disabled={!canSubmit}>{t('intake.submit')}</button>
          </div>
        </div>
      )}
    </form>
  );
  return <FormSettingsContext.Provider value={formSettings}>{body}</FormSettingsContext.Provider>;
}

export function Intake() {
  const { t } = useTranslation();
  const me = useMe().data;
  const at = screenCountry(useWorkspace().value, countriesWith(me, 'intake'));
  const countries = useCountries().data?.items;
  return (
    <section className="page">
      <div className="in-header">
        <PageHeader title={t('intake.title')} />
        <p className="in-sub">{t('intake.sub')}</p>
      </div>
      {at.kind !== 'ok' ? (
        <WorkspaceNotice kind={at.kind} />
      ) : !countries ? (
        <p>{t('common.loading')}</p>
      ) : (
        // Keyed by country: a workspace switch starts a fresh form; each country's draft stays saved as before.
        <IntakeFormView key={at.country.countryId} country={at.country} />
      )}
    </section>
  );
}
