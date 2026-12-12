import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AddNoteSchema, ChangeHeadSchema, uuidSchema } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { useCountries } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { Chevron } from '../../ui/icons';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import { countriesWith, useMe } from '../auth/me';
import { Documents } from './Documents';
import { check, EField, errorKey, Problem } from './errors';
import { Medical } from './Medical';
import { PersonEditor, PersonPanel } from './PersonPanel';
import { nameOf, type Household as HouseholdData } from './types';
import { ZakatStatus } from './zakat';

type Tab = 'family' | 'notes' | 'documents' | 'medical';

/**
 * One call. The country is the `country` URL param; a link without it (a notification) tries each country the user may read records in.
 */
async function loadHousehold(id: string, countryIds: string[]): Promise<{ countryId: string; household: HouseholdData }> {
  let last: unknown = new ApiError(404, {});
  for (const countryId of countryIds) {
    try {
      return { countryId, household: await api<HouseholdData>(`/api/households/${encodeURIComponent(id)}`, { headers: { 'x-country-id': countryId } }) };
    } catch (e) {
      last = e;
      if (!(e instanceof ApiError) || e.status !== 404) throw e;
    }
  }
  throw last;
}

function Notes({ household, countryId, canEdit, onChanged }: { household: HouseholdData; countryId: string; canEdit: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const [body, setBody] = useState('');
  const [personId, setPersonId] = useState('');
  const [err, setErr] = useState<string | undefined>();
  const [failure, setFailure] = useState<string | null>(null);
  const submit = async () => {
    setFailure(null);
    const payload = { body, ...(personId ? { personId } : {}) };
    const r = check(AddNoteSchema, payload);
    if (!r.ok) { setErr(r.errors.body ?? 'beneficiaries.err.invalid'); return; }
    setErr(undefined);
    try {
      await api(`/api/households/${encodeURIComponent(household.id)}/notes`, { headers: { 'x-country-id': countryId }, json: r.data });
      setBody('');
      onChanged();
    } catch (e) { setFailure(errorKey(e)); }
  };
  return (
    <div>
      {household.notes.length === 0 && <p>{t('beneficiaries.notes.none')}</p>}
      <ul>
        {household.notes.map((n) => (
          <li key={n.id}>
            <Ltr>{n.createdAt.slice(0, 10)}</Ltr>
            {n.personId ? <> · <span dir="auto">{nameOf(household.members.find((m) => m.id === n.personId), i18n.language)}</span></> : null}
            <p dir="auto" style={{ whiteSpace: 'pre-wrap' }}>{n.body}</p>
          </li>
        ))}
      </ul>
      {canEdit && (
        <form noValidate aria-label={t('beneficiaries.notes.add')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <EField id="nt-body" label={t('beneficiaries.notes.add')} err={err}>{(i, a) => <textarea id={i} {...a} dir="auto" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />}</EField>
          <EField id="nt-person" label={t('beneficiaries.notes.about')}>
            {(i) => (
              <select id={i} value={personId} onChange={(e) => setPersonId(e.target.value)}>
                <option value="">{t('beneficiaries.notes.wholeFamily')}</option>
                {household.members.map((m) => <option key={m.id} value={m.id}>{nameOf(m, i18n.language)}</option>)}
              </select>
            )}
          </EField>
          <Problem k={failure} />
          <button type="submit" className="primary">{t('beneficiaries.notes.save')}</button>
        </form>
      )}
    </div>
  );
}

function ChangeHead({ household, countryId, onChanged }: { household: HouseholdData; countryId: string; onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const [personId, setPersonId] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const candidates = household.members.filter((m) => m.roleInHousehold !== 'head' && !m.deceased);
  if (candidates.length === 0) return null;
  const submit = async () => {
    setFailure(null);
    const r = check(ChangeHeadSchema, { personId, reason });
    if (!r.ok) { setErrors(r.errors); return; }
    setErrors({});
    try {
      await api(`/api/households/${encodeURIComponent(household.id)}/head`, { headers: { 'x-country-id': countryId }, json: r.data });
      setPersonId(''); setReason('');
      onChanged();
    } catch (e) { setFailure(errorKey(e)); }
  };
  return (
    <form className="card" noValidate aria-label={t('beneficiaries.head.change')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h3>{t('beneficiaries.head.change')}</h3>
      <div className="grid">
        <EField id="hd-person" label={t('beneficiaries.head.newHead')} err={errors.personId}>
          {(i, a) => (
            <select id={i} {...a} value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="">{t('intake.choose')}</option>
              {candidates.map((m) => <option key={m.id} value={m.id}>{nameOf(m, i18n.language)}</option>)}
            </select>
          )}
        </EField>
        <EField id="hd-reason" label={t('common.reason')} err={errors.reason}>{(i, a) => <TextInput id={i} {...a} value={reason} onValueChange={setReason} />}</EField>
      </div>
      <Problem k={failure} />
      <button type="submit">{t('beneficiaries.head.save')}</button>
    </form>
  );
}

export function Household() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { id = '' } = useParams();
  const [sp] = useSearchParams();
  const me = useMe().data;
  const countries = useCountries().data?.items;
  const qc = useQueryClient();
  const readable = countriesWith(me, 'records').map((c) => c.countryId);
  // `?country=` is used only when the user may read records there; a foreign id is never sent and the page probes instead.
  // A held one has already switched the workspace (WorkspaceProvider).
  const linked = sp.get('country');
  const param = linked && readable.includes(linked) ? linked : null;
  const validId = uuidSchema.safeParse(id).success;
  const candidates = param ? [param] : readable;
  const q = useQuery({
    queryKey: ['household', id, param],
    enabled: Boolean(me) && validId,
    queryFn: () => loadHousehold(id, candidates),
    retry: false,
  });
  const [tab, setTab] = useState<Tab>('family');
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  if (!validId) {
    return (
      <section>
        <h1>{t('beneficiaries.household')}</h1>
        <Notice kind="error">{t('beneficiaries.err.notFound')}</Notice>
        <Link to="/beneficiaries" className="back-link"><Chevron back />{t('nav.beneficiaries')}</Link>
      </section>
    );
  }
  if (q.isError) {
    return (
      <section>
        <h1>{t('beneficiaries.household')}</h1>
        <Notice kind="error">{t(errorKey(q.error))}</Notice>
        <Link to="/beneficiaries" className="back-link"><Chevron back />{t('nav.beneficiaries')}</Link>
      </section>
    );
  }
  if (!q.data) return <p>{t('common.loading')}</p>;

  const { countryId, household: h } = q.data;
  const perms = me?.countries.find((c) => c.countryId === countryId)?.permissions ?? [];
  const canEdit = perms.includes('records_edit');
  const canAssess = perms.includes('zakat_assessment');
  const canReadAssessments = canAssess || perms.includes('zakat_review');
  const currency = countries?.find((c) => c.id === countryId)?.currency ?? 'USD';
  const phoneCode = countries?.find((c) => c.id === countryId)?.phoneCode;
  const changed = () => void qc.invalidateQueries({ queryKey: ['household', id] });
  const head = h.members.find((m) => m.roleInHousehold === 'head');
  const sel = h.members.find((m) => m.id === selected);
  const tabs: Tab[] = ['family', 'notes', 'documents', ...(h.medicalNeeds !== undefined ? (['medical'] as const) : [])];

  return (
    <section>
      <p><Link to={`/beneficiaries?country=${countryId}`} className="back-link"><Chevron back />{t('nav.beneficiaries')}</Link></p>
      <h1 dir="auto">{nameOf(head, lang) || t('beneficiaries.noHead')}</h1>
      <p>
        {h.refCode ? <Ltr>{h.refCode}</Ltr> : t('beneficiaries.noRef')} · {t(`beneficiaries.statuses.${h.status}`, { defaultValue: t('beneficiaries.other') })}
        {h.familyType ? ` · ${t(`intake.familyType.${h.familyType}`, { defaultValue: t('beneficiaries.other') })}` : ''}
        {' · '}{t('beneficiaries.col.zakat')}: <ZakatStatus status={head?.determination?.status} expired={head?.determination?.expired ?? false} />
      </p>

      <div role="tablist" aria-label={t('beneficiaries.household')}>
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls="tabpanel" onClick={() => setTab(k)}>{t(`beneficiaries.tabs.${k}`)}</button>
        ))}
      </div>
      <div role="tabpanel" id="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'family' && (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>{t('beneficiaries.col.name')}</th><th>{t('beneficiaries.member.role')}</th><th>{t('intake.person.dob')}</th><th>{t('intake.person.idNumber')}</th>
                  <th>{t('intake.person.phone')}</th><th>{t('beneficiaries.col.zakat')}</th><th>{t('beneficiaries.wakalah.title')}</th><th />
                </tr>
              </thead>
              <tbody>
                {h.members.map((m) => (
                  <tr key={m.id}>
                    <td dir="auto">{nameOf(m, lang)}{m.deceased ? ` (${t('beneficiaries.person.deceasedTag')})` : ''}</td>
                    <td>{t(`beneficiaries.roles.${m.roleInHousehold}`, { defaultValue: t('beneficiaries.other') })}</td>
                    <td>{m.dob ? <Ltr>{m.dob}</Ltr> : ''}</td>
                    <td>{m.idLast4 ? <Ltr>{`••••${m.idLast4}`}</Ltr> : ''}</td>
                    <td>{m.phones.map((p) => <div key={p}><Ltr>{p}</Ltr></div>)}</td>
                    <td><ZakatStatus status={m.determination?.status} expired={m.determination?.expired ?? false} /></td>
                    <td data-testid="wakalah-scopes">{m.wakalahScopes.map((s) => t(`intake.wakalah.scope.${s}`, { defaultValue: t('beneficiaries.other') })).join(', ') || t('beneficiaries.wakalah.none')}</td>
                    <td><button type="button" onClick={() => setSelected(m.id)}>{t('beneficiaries.person.open')}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {sel && <PersonPanel key={sel.id} member={sel} members={h.members} countryId={countryId} phoneCode={phoneCode} currency={currency} canEdit={canEdit} canAssess={canAssess} canReadAssessments={canReadAssessments} onChanged={changed} onClose={() => setSelected(null)} />}
            {canEdit && !adding && <button type="button" onClick={() => setAdding(true)}>{t('beneficiaries.member.add')}</button>}
            {canEdit && adding && <PersonEditor mode="add" countryId={countryId} phoneCode={phoneCode} householdId={h.id} onDone={() => { setAdding(false); changed(); }} onCancel={() => setAdding(false)} />}
            {canEdit && <ChangeHead household={h} countryId={countryId} onChanged={changed} />}
            <h2>{t('beneficiaries.links.title')}</h2>
            {h.links.length === 0 ? <p>{t('beneficiaries.links.none')}</p> : (
              <ul>
                {h.links.map((l) => (
                  <li key={l.id}>
                    <Link to={`/beneficiaries/${l.householdId}?country=${countryId}`}>{l.refCode ? <Ltr>{l.refCode}</Ltr> : <span dir="auto">{nameOf(l.head, lang) || t('beneficiaries.noHead')}</span>}</Link>
                    {' · '}{t(`beneficiaries.links.${l.direction}`, { defaultValue: t('beneficiaries.other') })}
                    {' · '}{t(`intake.unit.${l.reason}`, { n: '', defaultValue: t('beneficiaries.other') })}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {tab === 'notes' && <Notes household={h} countryId={countryId} canEdit={canEdit} onChanged={changed} />}
        {tab === 'documents' && <Documents household={h} countryId={countryId} canEdit={canEdit} onChanged={changed} />}
        {tab === 'medical' && h.medicalNeeds !== undefined && <Medical household={h} />}
      </div>
    </section>
  );
}
