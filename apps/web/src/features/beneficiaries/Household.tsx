import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AddNoteSchema, ChangeHeadSchema, uuidSchema } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { useCountries } from '../../api/hooks';
import { Badge, householdTone } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Chevron, IconPlus } from '../../ui/icons';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { TextInput } from '../../ui/inputs';
import { canAnswerReplies, countriesWith, useMe } from '../auth/me';
import type { CurrencyCode } from '@bms/shared';
import type { Lang } from '../../i18n/format';
import { canRequestReversal } from '../assistance/money-model';
import { ApplicationNeeded } from './ApplicationNeeded';
import { AssistanceHistory } from './AssistanceHistory';
import { ProfileCaseWorker } from './CaseWorkerSelect';
import { ConsentBlock } from './ConsentBlock';
import { DigitalIdBlock } from './DigitalIdBlock';
import { Documents } from './Documents';
import { HomeAnswers } from './FormAnswers';
import { ErasureNotice, ErasureRequest } from './ErasureBlock';
import { check, EField, errorKey, Problem } from './errors';
import { Medical } from './Medical';
import { WouldRent } from './WouldRent';
import { TagChips, TagsChangedNote } from './TagChips';
import { MessagingBlock } from './MessagingBlock';
import { OutsideAid } from './OutsideAid';
import { PersonEditor, PersonPanel } from './PersonPanel';
import { useReach } from './reach-api';
import { fitPath } from '../review/review-model';
import { nameOf, type Household as HouseholdData } from './types';
import { Totals } from './Totals';
import { PendingReviewSteps } from './PendingReviewSteps';
import { WaitingListReview } from './WaitingListReview';
import { ZakatStatus } from './zakat';
import './household.css';

type Tab = 'family' | 'notes' | 'documents' | 'medical' | 'history' | 'outsideAid' | 'reach';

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
    <div className="hh-stack">
      {household.notes.length === 0 ? <p className="empty">{t('beneficiaries.notes.none')}</p> : (
        <ul className="card hh-notes">
          {household.notes.map((n) => (
            <li key={n.id}>
              <span className="hh-meta">
                <Ltr>{n.createdAt.slice(0, 10)}</Ltr>
                {n.personId ? <> · <span dir="auto">{nameOf(household.members.find((m) => m.id === n.personId), i18n.language)}</span></> : null}
              </span>
              <p dir="auto" className="hh-note-body">{n.body}</p>
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form className="card" noValidate aria-label={t('beneficiaries.notes.add')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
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
          <div className="hh-actions"><button type="submit" className="primary">{t('beneficiaries.notes.save')}</button></div>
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
      <div className="hh-actions"><button type="submit">{t('beneficiaries.head.save')}</button></div>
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
  // The messaging, consent and digital ID blocks: only for staff who may read beneficiaries, and only when the server answers with them.
  const reachCountry = q.data?.countryId;
  const reach = useReach(id, reachCountry ?? '', Boolean(reachCountry) && (me?.countries.find((c) => c.countryId === reachCountry)?.permissions ?? []).includes('beneficiaries'));
  // `?tab=reach`: the "Read the reply" link of Needs review opens the Communications tab.
  const [picked, setTab] = useState<Tab>(sp.get('tab') === 'reach' ? 'reach' : 'family');
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // Profile.dc.html: "← All beneficiaries", 14 px 600, above the header.
  const back = (to: string) => <Link to={to} className="back-link"><Chevron back />{t('nav.allBeneficiaries')}</Link>;

  if (!validId || q.isError) {
    return (
      <section className="page hh-page">
        {back('/beneficiaries')}
        <PageHeader title={t('beneficiaries.household')} />
        <Notice kind="error">{t(validId ? errorKey(q.error) : 'beneficiaries.err.notFound')}</Notice>
      </section>
    );
  }
  if (!q.data) return <p>{t('common.loading')}</p>;

  const { countryId, household: h } = q.data;
  const perms = me?.countries.find((c) => c.countryId === countryId)?.permissions ?? [];
  // Deleted: what is left is the money, so the page shows the history and offers nothing to change.
  const erased = Boolean(h.erasure && h.erasure.status !== 'waiting');
  const tab: Tab = erased ? 'history' : picked;
  const canErase = perms.includes('approve_applications') && perms.includes('records_edit');
  const canEdit = perms.includes('records_edit') && !erased;
  const canAssess = perms.includes('zakat_assessment');
  const canReadAssessments = canAssess || perms.includes('zakat_review');
  const currency = countries?.find((c) => c.id === countryId)?.currency ?? 'USD';
  const phoneCode = countries?.find((c) => c.id === countryId)?.phoneCode;
  const changed = () => void qc.invalidateQueries({ queryKey: ['household', id] });
  const head = h.members.find((m) => m.roleInHousehold === 'head');
  const sel = h.members.find((m) => m.id === selected);
  const wide = !sel;
  const canLog = perms.includes('assistance_log') && !erased;
  const active = h.status === 'active' || h.status === 'active_imported';
  // A family card is for an active household and for staff who may issue it (the API asks for records_edit or distributions).
  const canCard = active && (canEdit || perms.includes('distributions'));
  // Intake staff answer Program fit, under review and once approved (a new program, a changed need); a reader sees it.
  const canFit = (h.status === 'pending_review' || active) && !erased && (perms.includes('intake') || perms.includes('records'));
  const subject = sel ?? head ?? h.members[0];
  const tabs: Tab[] = erased ? ['history'] : ['family', 'notes', 'documents', 'history', 'outsideAid', ...(reach.data ? (['reach'] as const) : []), ...(h.medicalNeeds !== undefined ? (['medical'] as const) : [])];

  return (
    <section className="page hh-page">
      {back(`/beneficiaries?country=${countryId}`)}
      <div className="hh-head">
        <PageHeader eyebrow={t('beneficiaries.household')} title={nameOf(head, lang) || t('beneficiaries.noHead')} titleDir="auto"
          actions={(canLog && subject) || canCard || canFit ? (
            <>
              {canLog && subject && <Link to={`/assistance/new?personId=${encodeURIComponent(subject.id)}`} className="hh-log-link"><IconPlus />{t('profileMoney.logAssistance')}</Link>}
              {canCard && <Link to={`/households/${encodeURIComponent(h.id)}/id-card?country=${countryId}`} className="hh-log-link">{t('idCard.link')}</Link>}
              {canFit && <Link to={fitPath(h.id, countryId)} className="hh-log-link">{t('programBacklog.fit')}</Link>}
            </>
          ) : undefined} />
        <div className="hh-summary">
          <Badge tone="muted">{h.refCode ? <Ltr>{h.refCode}</Ltr> : t('beneficiaries.noRef')}</Badge>
          <Badge tone={householdTone(h.status)}>{t(`beneficiaries.statuses.${h.status}`, { defaultValue: t('beneficiaries.other') })}</Badge>
          {h.collectedTwice ? <Badge tone="warn">{t('beneficiaries.collectedTwice')}</Badge> : null}
          {h.familyType ? <Badge tone="tag">{t(`intake.familyType.${h.familyType}`, { defaultValue: t('beneficiaries.other') })}</Badge> : null}
          <span className="hh-zakat">{t('beneficiaries.col.zakat')}: <ZakatStatus status={head?.determination?.status} expired={head?.determination?.expired ?? false} /></span>
          <ProfileCaseWorker key={h.id} household={h} countryId={countryId} canAssign={perms.includes('approve_applications') && !erased} />
        </div>
      </div>

      {h.erasure && <ErasureNotice erasure={h.erasure} householdId={h.id} countryId={countryId} canErase={canErase} lang={lang === 'ar' ? 'ar' : 'en'} />}

      {h.status === 'pending_review' && !erased && <PendingReviewSteps countryId={countryId} canApprove={perms.includes('beneficiaries') && perms.includes('approve_applications')} />}

      {h.status === 'waiting_list' && <WaitingListReview householdId={h.id} countryId={countryId} canApprove={perms.includes('approve_applications')} />}

      {subject && <Totals person={subject} countryId={countryId} local={currency as CurrencyCode} lang={(lang === 'ar' ? 'ar' : 'en') as Lang} caption={tab !== 'history'} />}

      <div role="tablist" className="hh-tabs" aria-label={t('beneficiaries.household')}>
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls="tabpanel" onClick={() => setTab(k)}>{k === 'outsideAid' ? t('outsideAid.tab') : t(`beneficiaries.tabs.${k}`)}</button>
        ))}
      </div>
      <div role="tabpanel" id="tabpanel" className="hh-panel-body" aria-labelledby={`tab-${tab}`}>
        {tab === 'family' && (
          <>
            {/* HouseholdView.dc.html: the members list, with the selected person's panel beside it (below it on phones).
                The select button leads each row. While a person is open, the list is compact: the ID, zakat and wakalah
                columns are left out because the panel shows them (masked ID, zakat status, the wakalah records). */}
            <div className="split hh-family">
              <div className="card hh-members">
                <TagsChangedNote changed={h.tagsChangedSinceEnrolment} />
                <TableWrap>
                  <table className="table hh-table">
                    <thead>
                      <tr>
                        <th /><th>{t('beneficiaries.col.name')}</th><th>{t('beneficiaries.member.role')}</th><th>{t('intake.person.dob')}</th>
                        {wide && <th>{t('intake.person.idNumber')}</th>}
                        <th>{t('beneficiaries.tags.col')}</th><th>{t('intake.person.phone')}</th>
                        {wide && <><th>{t('beneficiaries.col.zakat')}</th><th>{t('beneficiaries.wakalah.title')}</th></>}
                      </tr>
                    </thead>
                    <tbody>
                      {h.members.map((m) => (
                        <tr key={m.id} aria-current={m.id === selected ? 'true' : undefined}>
                          <td><button type="button" className="compact" onClick={() => setSelected(m.id)}>{t('beneficiaries.person.open')}</button></td>
                          <td dir="auto" className="hh-name">{nameOf(m, lang)}{m.deceased ? ` (${t('beneficiaries.person.deceasedTag')})` : ''}</td>
                          <td>{t(`beneficiaries.roles.${m.roleInHousehold}`, { defaultValue: t('beneficiaries.other') })}</td>
                          <td>{m.dob ? <Ltr>{m.dob}</Ltr> : ''}</td>
                          {wide && <td>{m.idLast4 ? <Ltr>{`••••${m.idLast4}`}</Ltr> : ''}</td>}
                          <td><TagChips tags={m.tags} /></td>
                          <td>{m.phones.map((p) => <div key={p}><Ltr>{p}</Ltr></div>)}</td>
                          {wide && (
                            <>
                              <td><ZakatStatus status={m.determination?.status} expired={m.determination?.expired ?? false} /></td>
                              <td data-testid="wakalah-scopes">{m.wakalahScopes.map((s) => t(`intake.wakalah.scope.${s}`, { defaultValue: t('beneficiaries.other') })).join(', ') || t('beneficiaries.wakalah.none')}</td>
                            </>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
                {canEdit && !adding && <div className="hh-actions"><button type="button" onClick={() => setAdding(true)}>{t('beneficiaries.member.add')}</button></div>}
              </div>
              {sel && <PersonPanel key={sel.id} member={sel} members={h.members} relations={h.relations} countryId={countryId} phoneCode={phoneCode} currency={currency} canEdit={canEdit} canAssess={canAssess} canReadAssessments={canReadAssessments} onChanged={changed} onClose={() => setSelected(null)} />}
            </div>
            {canEdit && adding && <PersonEditor mode="add" countryId={countryId} phoneCode={phoneCode} householdId={h.id} onDone={() => { setAdding(false); changed(); }} onCancel={() => setAdding(false)} />}
            {canEdit && <ChangeHead household={h} countryId={countryId} onChanged={changed} />}
            <WouldRent household={h} countryId={countryId} canEdit={canEdit} onChanged={changed} />
            {canEdit && <ApplicationNeeded household={h} countryId={countryId} />}
            <HomeAnswers household={h} />
            <section className="card" aria-labelledby="hh-links">
              <h2 id="hh-links">{t('beneficiaries.links.title')}</h2>
              {h.links.length === 0 ? <p className="hh-muted">{t('beneficiaries.links.none')}</p> : (
                <ul className="hh-links">
                  {h.links.map((l) => (
                    <li key={l.id} className="tile">
                      <span>
                        <Link to={`/beneficiaries/${l.householdId}?country=${countryId}`}>{l.refCode ? <Ltr>{l.refCode}</Ltr> : <span dir="auto">{nameOf(l.head, lang) || t('beneficiaries.noHead')}</span>}</Link>
                        {' · '}{t(`beneficiaries.links.${l.direction}`, { defaultValue: t('beneficiaries.other') })}
                        {' · '}{t(`intake.unit.${l.reason}`, { n: '', defaultValue: t('beneficiaries.other') })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {canErase && !h.erasure && <ErasureRequest householdId={h.id} refCode={h.refCode} countryId={countryId} lang={lang === 'ar' ? 'ar' : 'en'} />}
          </>
        )}
        {tab === 'notes' && <Notes household={h} countryId={countryId} canEdit={canEdit} onChanged={changed} />}
        {tab === 'documents' && <Documents household={h} countryId={countryId} canEdit={canEdit} onChanged={changed} />}
        {tab === 'history' && <AssistanceHistory householdId={h.id} countryId={countryId} lang={(lang === 'ar' ? 'ar' : 'en') as Lang} canRequest={canRequestReversal(perms)} canOpenDistribution={perms.includes('distributions')} />}
        {tab === 'outsideAid' && <OutsideAid householdId={h.id} countryId={countryId} currency={currency} canEdit={canEdit} lang={(lang === 'ar' ? 'ar' : 'en') as Lang} />}
        {tab === 'reach' && reach.data && (
          <div className="hh-stack">
            <DigitalIdBlock active={active} reach={reach.data} householdId={h.id} countryId={countryId} canEdit={canEdit} />
            <MessagingBlock reach={reach.data} householdId={h.id} countryId={countryId} canReply={canAnswerReplies(perms)} />
            <ConsentBlock reach={reach.data} householdId={h.id} countryId={countryId} canEdit={canEdit} />
          </div>
        )}
        {tab === 'medical' && h.medicalNeeds !== undefined && <Medical household={h} countryId={countryId} canEditEvacuation={perms.includes('medical') && canEdit} onChanged={changed} />}
      </div>
    </section>
  );
}
