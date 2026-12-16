import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Money } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { apiErrorText, refusal } from '../../api/error-text';
import { errorText, isCountryLocked } from '../../api/locked';
import { nameFor, type Page } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { formatDay, formatMoney, formatNumber, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Field, Notice } from '../../ui/Field';
import { IconPlus } from '../../ui/icons';
import { Ltr, DateText } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { TextInput } from '../../ui/inputs';
import { countriesWith, useMe } from '../auth/me';
import {
  docTypeField, draftReady, EMPTY_PARTNER, initials, isDriveUrl, MAX_UPLOAD_BYTES, PARTNER_DOC_TYPES, PARTNER_TYPES, partnerBody, partnerReady,
  UPLOAD_TYPES, type PartnerForm,
} from './partner-model';
import './partners.css';

interface PartnerRow extends PartnerForm { id: string; status: 'draft' | 'active'; programIds: string[]; registrationId: string; country: string }
interface ApiPartner {
  id: string; name: string; type: string; registrationId: string | null; country: string | null; address: string | null; mediaUrl: string | null;
  contactName: string | null; contactEmail: string | null; contactPhone: string | null; status: 'draft' | 'active'; programIds: string[];
}
interface PartnerDoc { id: string; docType: string; documentId: string; signedOn: string | null; state: 'active' | 'previous' }
interface ProgramRef { id: string; code: string; nameAr: string; nameEn: string }
interface PartnerDetail extends ApiPartner { programs: ProgramRef[]; documents: PartnerDoc[] }
interface Snapshot { programs: ProgramRef[]; distributions: Array<{ id: string; reference: string; date: string; families: number; people: number; usdTotal: string }>; families: number; people: number; usdTotal: string }
interface DocType { id: string; defaultFor: string[]; active: boolean }

const COUNTRY_CHOICES = [['us', 'United States'], ['ca', 'Canada'], ['uk', 'United Kingdom'], ['eg', 'Egypt'], ['ps', 'Palestine'], ['other', 'Other']] as const;

const toForm = (p: ApiPartner): PartnerRow => ({
  id: p.id, name: p.name, type: p.type, registrationId: p.registrationId ?? '', country: p.country ?? '', address: p.address ?? '', mediaUrl: p.mediaUrl ?? '',
  contactName: p.contactName ?? '', contactEmail: p.contactEmail ?? '', contactPhone: p.contactPhone ?? '', status: p.status, programIds: p.programIds,
});

/** A refusal in the user's language; `partner_incomplete` names the fields in the user's language instead of the API's field codes. */
function partnerError(e: unknown, t: TFunction): string {
  const r = refusal(e);
  const fields = r.code === 'partner_incomplete' ? (r.vars.fields ?? '').split(/,\s*/).filter(Boolean).map((f) => t(`partners.fieldNames.${f}`)).join(', ') : '';
  return apiErrorText(e, t, fields ? { fields } : {});
}

/** True once the element has scrolled into view (and stays true): a section below the fold loads its data when it is reached. */
function useSeen<T extends Element>(): [React.RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return undefined;
    const io = new IntersectionObserver((entries) => { if (entries.some((x) => x.isIntersecting)) { setSeen(true); io.disconnect(); } });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** Partners (Partners.dc.html): one tab per partner. Partners belong to the organisation, so the calls carry any country the user holds `partners` in. */
export function Partners() {
  const { t } = useTranslation();
  const me = useMe().data;
  const ws = useWorkspace().value;
  const held = countriesWith(me, 'partners');
  const countryId = (held.find((c) => c.countryId === ws) ?? held[0])?.countryId ?? '';
  const headers = { 'x-country-id': countryId };
  const qc = useQueryClient();

  const list = useQuery({
    queryKey: ['partners', countryId],
    queryFn: () => api<Page<ApiPartner>>('/api/partners?limit=200', { headers }),
    enabled: countryId !== '',
  });
  const partners = list.data?.items ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const selectedId = adding ? 'new' : chosen && partners.some((p) => p.id === chosen) ? chosen : (partners[0]?.id ?? null);
  const selected = partners.find((p) => p.id === selectedId);

  const add = () => { setAdding(true); };
  const pick = (id: string) => { setAdding(false); setChosen(id); };
  const saved = async (id: string) => {
    await qc.invalidateQueries({ queryKey: ['partners'] });
    setAdding(false);
    setChosen(id);
  };

  return (
    <section className="page pt-page">
      <PageHeader eyebrow={t('nav.admin')} title={t('partners.title')} actions={<button type="button" className="primary" onClick={add}><IconPlus />{t('partners.add')}</button>} />
      <p className="pt-intro">{t('partners.intro')}</p>
      {list.isPending ? <p>{t('common.loading')}</p> : list.isError ? (isCountryLocked(list.error) ? null : <Notice kind="error">{partnerError(list.error, t)}</Notice>) : (
        <>
          <div role="tablist" aria-label={t('partners.tabsLabel')} className="tabs-pills pt-tabs">
            {partners.map((p) => (
              <button key={p.id} type="button" role="tab" id={`pt-tab-${p.id}`} aria-selected={selectedId === p.id} aria-controls="pt-panel" onClick={() => pick(p.id)}>
                <span className="pt-ini" aria-hidden="true">{initials(p.name)}</span><span dir="auto">{p.name}</span>
              </button>
            ))}
            {adding && (
              <button type="button" role="tab" id="pt-tab-new" aria-selected="true" aria-controls="pt-panel">
                <span className="pt-ini" aria-hidden="true">?</span>{t('partners.newName')}
              </button>
            )}
          </div>
          <div id="pt-panel" role="tabpanel" aria-labelledby={selectedId ? `pt-tab-${selectedId}` : undefined} className="page pt-page">
            {selectedId === 'new' ? <PartnerEditor key="new" partner={null} headers={headers} onSaved={saved} />
              : selected ? <PartnerEditor key={selected.id} partner={toForm(selected)} headers={headers} onSaved={saved} />
              : <EmptyState>{t('partners.docs.none')}</EmptyState>}
            {selected && !adding && <PartnerDocs key={`docs-${selected.id}`} id={selected.id} headers={headers} />}
            {selected && !adding && <PartnerSnapshot key={`snap-${selected.id}`} id={selected.id} headers={headers} />}
          </div>
        </>
      )}
    </section>
  );
}

function PartnerEditor({ partner, headers, onSaved }: { partner: PartnerRow | null; headers: Record<string, string>; onSaved: (id: string) => Promise<void> }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState<PartnerForm>(() => (partner ? Object.fromEntries(Object.keys(EMPTY_PARTNER).map((k) => [k, partner[k as keyof PartnerForm]])) as unknown as PartnerForm : EMPTY_PARTNER));
  const [done, setDone] = useState(false);
  const set = (k: keyof PartnerForm) => (v: string) => { setDone(false); setForm((f) => ({ ...f, [k]: v })); };
  const status = partner?.status ?? 'draft';
  const ready = partnerReady(form);
  const media = form.mediaUrl.trim();
  const mediaOk = media !== '' && isDriveUrl(media);
  const mediaBad = media !== '' && !mediaOk;
  const countryKnown = !form.country || COUNTRY_CHOICES.some(([, v]) => v === form.country);

  const save = useMutation({
    mutationFn: (next: 'draft' | 'active') => {
      const body = partnerBody(form, next, partner !== null);
      return partner ? api<ApiPartner>(`/api/partners/${partner.id}`, { method: 'PATCH', headers, json: body }) : api<ApiPartner>('/api/partners', { headers, json: body });
    },
    onSuccess: async (p) => {
      setDone(true);
      await qc.invalidateQueries({ queryKey: ['partner', p.id] });
      await onSaved(p.id);
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready.ok && !mediaBad) save.mutate('active'); };
  const fieldList = ready.missing.map((f) => t(`partners.fieldNames.${f}`)).join(', ');

  return (
    <form className="card pt-card" onSubmit={submit} noValidate>
      <div className="pt-title-row">
        <span className="pt-title">
          <span className="pt-logo" aria-hidden="true">{initials(form.name)}</span>
          <h2 dir="auto">{form.name.trim() || t('partners.newName')}</h2>
        </span>
        <Badge tone={status === 'active' ? 'success' : 'warn'}>{t(`partners.status.${status}`)}</Badge>
      </div>
      <span className="pt-group">{t('partners.organisation')}</span>
      <div className="grid pt-grid">
        <Field id="pt-name" label={t('partners.f.name')} required>{(id, a) => <TextInput id={id} {...a} value={form.name} onValueChange={set('name')} />}</Field>
        <Field id="pt-type" label={t('partners.f.type')} required>
          {(id, a) => (
            <select id={id} {...a} value={form.type} onChange={(e) => set('type')(e.target.value)}>
              <option value="">{t('partners.choose')}</option>
              {PARTNER_TYPES.map((v) => <option key={v} value={v}>{t(`partners.types.${v}`)}</option>)}
            </select>
          )}
        </Field>
        <Field id="pt-reg" label={t('partners.f.registrationId')}>{(id) => <input id={id} dir="ltr" value={form.registrationId} onChange={(e) => set('registrationId')(e.target.value)} />}</Field>
        <Field id="pt-country" label={t('partners.f.country')} required>
          {(id, a) => (
            <select id={id} {...a} value={form.country} onChange={(e) => set('country')(e.target.value)}>
              <option value="">{t('partners.choose')}</option>
              {!countryKnown && <option value={form.country}>{form.country}</option>}
              {COUNTRY_CHOICES.map(([k, v]) => <option key={k} value={v}>{t(`partners.countries.${k}`)}</option>)}
            </select>
          )}
        </Field>
        <Field id="pt-address" label={t('partners.f.address')} required>{(id, a) => <TextInput id={id} {...a} value={form.address} onValueChange={set('address')} />}</Field>
        <div className="field">
          <label htmlFor="pt-media" className="label">{t('partners.f.media')}</label>
          <input id="pt-media" type="url" dir="ltr" aria-invalid={mediaBad ? true : undefined} aria-describedby="pt-media-hint" value={form.mediaUrl} placeholder={t('partners.mediaPlaceholder')} onChange={(e) => set('mediaUrl')(e.target.value)} />
          <span id="pt-media-hint" className={`pt-hint${mediaBad ? ' bad' : ''}`}>{t(!media ? 'partners.mediaEmpty' : mediaOk ? 'partners.mediaOk' : 'partners.mediaBad')}</span>
          {mediaOk && <a className="pt-link" href={media} target="_blank" rel="noopener noreferrer">{t('partners.openMedia')}</a>}
        </div>
      </div>
      <span className="pt-group">{t('partners.contactPerson')}</span>
      <div className="grid pt-grid">
        <Field id="pt-cname" label={t('partners.f.contactName')} required>{(id, a) => <TextInput id={id} {...a} value={form.contactName} onValueChange={set('contactName')} />}</Field>
        <Field id="pt-cemail" label={t('partners.f.contactEmail')} required>{(id, a) => <input id={id} {...a} type="email" dir="ltr" value={form.contactEmail} onChange={(e) => set('contactEmail')(e.target.value)} />}</Field>
        <Field id="pt-cphone" label={t('partners.f.contactPhone')} required>{(id, a) => <input id={id} {...a} type="tel" dir="ltr" value={form.contactPhone} onChange={(e) => set('contactPhone')(e.target.value)} />}</Field>
      </div>
      {!ready.ok && <p className="pt-need">{t('partners.needs', { fields: fieldList })}</p>}
      <div className="pt-actions">
        <button type="submit" className="primary" disabled={!ready.ok || mediaBad || save.isPending}>{t('partners.save')}</button>
        {status === 'draft' && <button type="button" className="neutral" disabled={!draftReady(form) || mediaBad || save.isPending} onClick={() => save.mutate('draft')}>{t('partners.saveDraft')}</button>}
        {done && !save.isPending && !save.isError && <span role="status" className="ok">{t('partners.saved')}</span>}
      </div>
      {mediaBad && <p className="pt-need">{t('partners.err.mediaBad')}</p>}
      {save.isError && !isCountryLocked(save.error) && <Notice kind="error">{partnerError(save.error, t)}</Notice>}
    </form>
  );
}

/** A problem the page found before asking the server (a file that would be refused). */
class UploadProblem extends Error {
  constructor(readonly key: string) { super(key); }
}

function PartnerDocs({ id, headers }: { id: string; headers: Record<string, string> }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['partner', id], queryFn: () => api<PartnerDetail>(`/api/partners/${id}`, { headers }) });
  const docs = detail.data?.documents ?? [];
  const [type, setType] = useState('');
  const [date, setDate] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);

  const upload = useMutation({
    mutationFn: async () => {
      if (!file) return;
      if (!(UPLOAD_TYPES as readonly string[]).includes(file.type)) throw new UploadProblem('partners.err.fileType');
      if (file.size > MAX_UPLOAD_BYTES) throw new UploadProblem('partners.err.fileSize');
      const types = await qc.fetchQuery({ queryKey: ['document-types'], queryFn: () => api<Page<DocType>>('/api/document-types'), staleTime: 30 * 60_000 });
      const typeId = types.items.find((d) => d.active && d.defaultFor.includes(docTypeField(type)))?.id;
      if (!typeId) throw new UploadProblem('partners.err.typesMissing');
      const r = await api<{ documentId: string; uploadUrl: string }>(`/api/partners/${id}/documents/upload`, { headers, json: { documentTypeId: typeId, contentType: file.type, size: file.size } });
      let put: Response;
      try {
        put = await fetch(r.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file, credentials: 'omit' });
      } catch {
        throw new UploadProblem('partners.err.uploadFailed');
      }
      if (!put.ok) throw new UploadProblem('partners.err.uploadFailed');
      await api(`/api/documents/${encodeURIComponent(r.documentId)}/confirm`, { headers, json: {} });
      await api(`/api/partners/${id}/documents`, { headers, json: { docType: type, documentId: r.documentId, ...(date ? { signedOn: date } : {}) } });
    },
    onSuccess: async () => { setType(''); setDate(''); setFile(null); setFileKey((k) => k + 1); await qc.invalidateQueries({ queryKey: ['partner', id] }); },
  });
  const [opening, setOpening] = useState<string | null>(null);
  const open = async (documentId: string, download: boolean) => {
    setOpening(null);
    try {
      const r = await api<{ url: string }>(`/api/partners/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}/url`, { headers, cache: 'no-store' });
      if (download) {
        const a = document.createElement('a');
        a.href = r.url; a.download = ''; a.rel = 'noopener noreferrer'; a.target = '_blank';
        a.click();
      } else window.open(r.url, '_blank', 'noopener,noreferrer');
    } catch (e) { setOpening(e instanceof ApiError && !refusal(e).code ? t('partners.err.docOpen') : errorText(e, t)); }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); if (type && file) upload.mutate(); };
  const chip = (d: PartnerDoc): { tone: 'solid' | 'muted' | 'success'; key: string } =>
    d.state === 'previous' ? { tone: 'muted', key: 'partners.state.previous' }
      : d.docType === 'mou' ? { tone: 'solid', key: 'partners.state.active' } : { tone: 'success', key: 'partners.state.onFile' };

  return (
    <div className="card pt-card">
      <span className="pt-head">
        <h2>{t('partners.docs.title')}</h2>
        <span className="pt-sub">{t('partners.docs.intro')}</span>
      </span>
      {detail.isError && !isCountryLocked(detail.error) && <Notice kind="error">{partnerError(detail.error, t)}</Notice>}
      {docs.map((d) => {
        const c = chip(d);
        return (
          <div key={d.id} className="pt-doc">
            <span className="pt-doc-main">
              <span className="pt-doc-icon" aria-hidden="true"><span /><span /><span /><span /></span>
              <span className="pt-doc-text">
                <strong>{t(`partners.docTypes.${d.docType}`)}</strong>
                {d.signedOn && <span className="pt-doc-meta">{t('partners.signedOn', { date: formatDay(d.signedOn, lang) })}</span>}
              </span>
            </span>
            <span className="pt-doc-side">
              <Badge tone={c.tone} compact>{t(c.key)}</Badge>
              <button type="button" className="quiet" onClick={() => void open(d.documentId, false)}>{t('partners.view')}</button>
              <button type="button" className="quiet" onClick={() => void open(d.documentId, true)}>{t('partners.download')}</button>
            </span>
          </div>
        );
      })}
      {detail.isSuccess && docs.length === 0 && <span className="pt-note">{t('partners.docs.none')}</span>}
      {opening && <Notice kind="error">{opening}</Notice>}
      <form className="pt-upload" onSubmit={submit} noValidate>
        <Field id="pt-up-type" label={t('partners.upType')}>
          {(fid) => (
            <select id={fid} value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">{t('partners.choose')}</option>
              {PARTNER_DOC_TYPES.map((v) => <option key={v} value={v}>{t(`partners.docTypes.${v}`)}</option>)}
            </select>
          )}
        </Field>
        <Field id="pt-up-date" label={t('partners.upDate')}>{(fid) => <input id={fid} type="date" dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field id="pt-up-file" label={t('partners.upFile')}>
          {(fid) => <input key={fileKey} id={fid} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
        <button type="submit" className="primary" disabled={!type || !file || upload.isPending}>{t(upload.isPending ? 'partners.uploading' : 'partners.upload')}</button>
      </form>
      <span className="pt-note">{t('partners.uploadNote')} {t('partners.uploadFormats')}</span>
      {upload.isError && !isCountryLocked(upload.error) && <Notice kind="error">{upload.error instanceof UploadProblem ? t(upload.error.key) : partnerError(upload.error, t)}</Notice>}
    </div>
  );
}

function PartnerSnapshot({ id, headers }: { id: string; headers: Record<string, string> }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const [ref, seen] = useSeen<HTMLDivElement>();
  const snap = useQuery({ queryKey: ['partner-snapshot', id], queryFn: () => api<Snapshot>(`/api/partners/${id}/snapshot`, { headers }), enabled: seen });
  const s = snap.data;
  const usd = (minor: string) => formatMoney(Money.fromMinor(BigInt(minor), 'USD'), lang);
  const programs = s?.programs ?? [];
  const kpis = s ? [
    { k: 'programs', value: formatNumber(programs.length, lang) },
    { k: 'distributions', value: formatNumber(s.distributions.length, lang) },
    { k: 'families', value: formatNumber(s.families, lang) },
    { k: 'people', value: formatNumber(s.people, lang) },
    { k: 'total', value: usd(s.usdTotal) },
  ] : [];
  return (
    <div className="card pt-card" ref={ref}>
      <h2>{t('partners.snapshot.title')}</h2>
      {snap.isError && <Notice kind="error">{t('partners.snapshot.load')}</Notice>}
      {!s && !snap.isError && <p>{t('common.loading')}</p>}
      {s && (
        <>
          <div className="pt-kpis">
            {kpis.map((k) => (
              <div key={k.k} className="pt-kpi">
                <span className="pt-kpi-label">{t(`partners.snapshot.${k.k}`)}</span>
                <span className="pt-kpi-value">{k.k === 'total' ? <Ltr>{k.value}</Ltr> : k.value}</span>
                <span className="pt-kpi-sub">{t(`partners.snapshot.${k.k}Sub`)}</span>
              </div>
            ))}
          </div>
          <span className="pt-group">{t('partners.snapshot.programsFunded')}</span>
          {programs.map((p) => (
            <div key={p.id} className="pt-prog">
              <span><Link to="/programs" dir="auto">{nameFor(p, i18n.language)}</Link><span className="pt-prog-sub"><Ltr>{p.code}</Ltr></span></span>
            </div>
          ))}
          {programs.length === 0 && <span className="pt-note">{t('partners.snapshot.noPrograms')}</span>}
          <span className="pt-group">{t('partners.snapshot.covered')}</span>
          {s.distributions.length === 0 ? <span className="pt-note">{t('partners.snapshot.noDistributions')}</span> : (
            <TableWrap>
              <table className="table pt-dists">
                <thead><tr><th>{t('partners.snapshot.colDistribution')}</th><th>{t('partners.snapshot.colDate')}</th><th>{t('partners.snapshot.colServed')}</th><th className="num">{t('partners.snapshot.colAid')}</th></tr></thead>
                <tbody>
                  {s.distributions.map((d) => (
                    <tr key={d.id}>
                      <td><Ltr>{d.reference}</Ltr></td>
                      <td><DateText>{formatDay(d.date, lang)}</DateText></td>
                      <td>{formatNumber(d.families, lang)} · {formatNumber(d.people, lang)}</td>
                      <td className="num"><Ltr>{usd(d.usdTotal)}</Ltr></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </>
      )}
    </div>
  );
}
