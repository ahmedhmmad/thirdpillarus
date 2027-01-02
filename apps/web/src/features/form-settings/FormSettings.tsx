import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { countryForms, type FormOverrides, type FormSettings as FormSettingsData, type FormVersion } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries } from '../../api/hooks';
import { formatDay } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { useMe } from '../auth/me';
import './form-settings.css';
import { changedIds, clean, EDITABLE, rowOf, SECTIONS } from './model';
import { Preview } from './Preview';

const SAVE_DEBOUNCE_MS = 800;
const qk = (countryId: string) => ['form-settings', countryId];
/** A label is as tall as its text needs, so a long question is never cut off in its box. */
const rowsFor = (s: string): number => Math.max(1, Math.ceil(s.length / 26));
const load = (countryId: string) => api<FormSettingsData>(`/api/form-settings/${countryId}`);

/** Intake form settings (FormSettings.dc.html): per location, re-word the questions, choose what is required, publish. */
export function FormSettings() {
  const { t } = useTranslation();
  const me = useMe().data;
  const editable = (me?.countries ?? []).filter((c) => c.permissions.includes('form_editor'));
  const [picked, setPicked] = useState<string | null>(null);
  const at = editable.find((c) => c.countryId === picked) ?? editable[0];
  // Each tab shows its published version, so every location's settings are read (a handful of small calls).
  const versions = useQueries({ queries: editable.map((c) => ({ queryKey: qk(c.countryId), queryFn: () => load(c.countryId) })) });

  return (
    <section className="page fs-page">
      <PageHeader eyebrow={t('formSettings.eyebrow')} title={t('formSettings.title')} />
      <p className="fs-intro">{t('formSettings.intro')}</p>
      {!at ? <Notice kind="error">{t('common.forbidden')}</Notice> : (
        <>
          <div role="tablist" aria-label={t('formSettings.locations')} className="fs-tabs">
            {editable.map((c, i) => {
              const v = versions[i]?.data?.published?.version;
              return (
                <button key={c.countryId} type="button" role="tab" aria-selected={c.countryId === at.countryId} className="fs-tab" onClick={() => setPicked(c.countryId)}>
                  {c.code}{' '}<Badge tone={v ? 'info' : 'muted'} compact>{v ? t('formSettings.version', { n: v }) : '–'}</Badge>
                </button>
              );
            })}
          </div>
          {/* Keyed by location: another tab starts from its own draft. */}
          <FormFields key={at.countryId} countryId={at.countryId} code={at.code} />
        </>
      )}
    </section>
  );
}

type Saved = 'idle' | 'saving' | 'saved';

/** One location's questions, draft and history; Country settings shows it as its "Intake form fields" section. */
export function FormFields({ countryId, code }: { countryId: string; code: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const qc = useQueryClient();
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const me = useMe().data;
  const query = useQuery({ queryKey: qk(countryId), queryFn: () => load(countryId) });
  const data = query.data;

  // What the admin has typed since the last server answer; null means "show the server's draft (or published)".
  const [local, setLocal] = useState<FormOverrides | null>(null);
  const effective: FormOverrides = local ?? data?.draft?.overrides ?? data?.published?.overrides ?? {};
  const usedByRef = useRef(data?.usedBy ?? {});
  usedByRef.current = data?.usedBy ?? {};
  const latest = useRef<FormOverrides>(effective);
  latest.current = effective;
  const stamp = useRef<string | undefined>(undefined);
  useEffect(() => { stamp.current = data?.draft?.updatedAt; }, [data?.draft?.updatedAt]);

  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState<Saved>('idle');
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<'publish' | 'discard' | 'restore' | null>(null);
  const [preview, setPreview] = useState<'en' | 'ar' | null>(null);
  const [copied, setCopied] = useState(false);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const dirty = useRef(false);
  const stopped = useRef(false);

  const flush = useCallback((): Promise<void> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    chain.current = chain.current.then(async () => {
      if (!dirty.current || stopped.current) return;
      dirty.current = false;
      setSaved('saving');
      try {
        const body = { overrides: clean(latest.current, usedByRef.current), ...(stamp.current ? { updatedAt: stamp.current } : {}) };
        const v = await api<FormVersion>(`/api/form-settings/${countryId}/draft`, { method: 'PUT', json: body });
        stamp.current = v.updatedAt;
        qc.setQueryData<FormSettingsData>(qk(countryId), (d) => (d ? { ...d, draft: v } : d));
        setError(null);
        setSaved(dirty.current ? 'saving' : 'saved');
      } catch (e) {
        stopped.current = e instanceof ApiError && e.status === 409 && (e.body as { error?: string } | undefined)?.error === 'form_draft_changed';
        if (stopped.current) setConflict(true); else { dirty.current = true; setError(e); }
        setSaved('idle');
      }
    });
    return chain.current;
  }, [countryId, qc]);

  const edit = (id: string, patch: { labelEn?: string; labelAr?: string; required?: boolean }) => {
    const next = { ...latest.current, [id]: { ...(latest.current[id] ?? {}), ...patch } };
    latest.current = next;
    setLocal(next);
    dirty.current = true;
    setSaved('idle');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, SAVE_DEBOUNCE_MS);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const reload = async () => {
    stopped.current = false;
    dirty.current = false;
    setConflict(false);
    setError(null);
    await qc.invalidateQueries({ queryKey: qk(countryId) });
    setLocal(null);
  };

  const act = async (kind: 'publish' | 'discard' | 'restore', run: () => Promise<unknown>) => {
    setBusy(kind);
    setError(null);
    try {
      if (kind !== 'discard') await flush();
      if (stopped.current) return;
      if (kind === 'discard') { if (timer.current) clearTimeout(timer.current); dirty.current = false; }
      await run();
      dirty.current = false;
      await qc.invalidateQueries({ queryKey: qk(countryId) });
      setLocal(null);
      setSaved('idle');
      if (kind === 'publish') setNote('');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  const base = `/api/form-settings/${countryId}`;
  const publish = () => act('publish', () => api<FormVersion>(`${base}/publish`, { method: 'POST', json: note.trim() ? { note: note.trim() } : {} }));
  const discard = () => act('discard', () => api(`${base}/draft`, { method: 'DELETE' }));
  const restore = (version: number) => act('restore', () => api<FormVersion>(`${base}/restore/${version}`, { method: 'POST' }));

  const link = `${window.location.origin}/apply/${code}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); } catch { setCopied(false); }
  };

  if (query.isPending) return <p>{t('common.loading')}</p>;
  if (query.isError || !data) return <Notice kind="error">{apiErrorText(query.error, t)}</Notice>;

  const published = data.published;
  const hasDraft = data.draft !== null;
  const changes = changedIds(effective, published?.overrides ?? {});
  const changedSet = new Set(changes);
  const needle = text.trim().toLowerCase();
  const asks = countryForms(code, country?.settings ?? {});
  const countryName = country ? nameFor(country, lang) : code;
  const past = data.history.filter((h) => h.status !== 'draft');
  const who = (id: string) => (id === me?.id ? t('formSettings.byYou') : t('formSettings.byOther'));
  const pending = saved === 'saving' || dirty.current || busy !== null;

  const usedBy = data.usedBy ?? {};
  const sections = SECTIONS.map((s) => ({
    id: s,
    rows: EDITABLE.filter((q) => q.section === s).map((q) => ({ q, r: rowOf(q, effective, usedBy) }))
      .filter(({ q, r }) => !needle || [r.labelEn, r.labelAr, q.labelEn, q.labelAr].some((x) => x.toLowerCase().includes(needle))),
  })).filter((s) => s.rows.length > 0);

  return (
    <>
      <div className="card fs-where">
        <span className="fs-where-text"><strong>{countryName}</strong> · {t('formSettings.link')} <span className="fs-link" dir="ltr">/apply/{code}</span> · {published ? t('formSettings.published', { n: published.version }) : t('formSettings.notPublished')}</span>
        <button type="button" className="neutral compact" onClick={() => { void copy(); }}>{copied ? t('formSettings.copied') : t('formSettings.copy')}</button>
      </div>

      <div className="fs-layout">
        <div className="fs-main">
          <input type="search" aria-label={t('formSettings.searchLabel')} placeholder={t('formSettings.searchLabel')} value={text} onChange={(e) => setText(e.target.value)} />
          {sections.length === 0 ? <EmptyState>{t(needle ? 'formSettings.noMatch' : 'formSettings.none')}</EmptyState> : sections.map((s) => (
            <section key={s.id} className="card fs-section" aria-labelledby={`fs-s-${s.id}`}>
              <h2 id={`fs-s-${s.id}`}>{t(`formSettings.sections.${s.id}`)}</h2>
              {s.rows.map(({ q, r }) => {
                const name = lang === 'ar' ? r.labelAr : r.labelEn;
                const conditional = Boolean(q.locked?.conditional);
                return (
                  <div key={q.id} className="fs-row" data-changed={changedSet.has(q.id) ? 'true' : undefined} data-id={q.id}>
                    <div className="fs-labels">
                      <label className="fs-label">{t('formSettings.labelEn')}
                        <textarea rows={rowsFor(r.labelEn)} dir="ltr" value={r.labelEn} onChange={(e) => edit(q.id, { labelEn: e.target.value })} onBlur={() => { void flush(); }} />
                      </label>
                      <label className="fs-label">{t('formSettings.labelAr')}
                        <textarea rows={rowsFor(r.labelAr)} dir="rtl" lang="ar" value={r.labelAr} onChange={(e) => edit(q.id, { labelAr: e.target.value })} onBlur={() => { void flush(); }} />
                      </label>
                    </div>
                    <div className="fs-side">
                      {r.uses.map((u) => (
                        <span key={`${u.kind}-${u.nameEn}`} className="fs-why fs-used" data-testid="used-by">
                          {t(u.kind === 'tag' ? 'formSettings.usedByTag' : 'formSettings.usedByProgram', { name: lang === 'ar' ? u.nameAr : u.nameEn })}
                        </span>
                      ))}
                      {r.uses.length > 0 && !q.locked && <Badge tone="neutral">{t(r.fixed ? 'formSettings.alwaysRequired' : 'formSettings.lockedOptional')}</Badge>}
                      {r.uses.length > 0 && !q.locked && !r.fixed && <span className="fs-why">{t('formSettings.canRequire')}</span>}
                      {q.locked && (
                        <>
                          <Badge tone="neutral">{t(conditional ? 'formSettings.conditionalRequired' : r.fixed ? 'formSettings.alwaysRequired' : 'formSettings.lockedOptional')}</Badge>
                          <span className="fs-why">{q.locked[lang]}</span>
                          {!r.fixed && <span className="fs-why">{t('formSettings.canRequire')}</span>}
                        </>
                      )}
                      <span className="fs-req">
                        <button type="button" role="switch" className="fs-switch" aria-checked={r.required} aria-label={t('formSettings.requiredFor', { name })} disabled={r.fixed}
                          onClick={() => { edit(q.id, { required: !r.required }); void flush(); }} />
                        <span>{t(r.required ? 'formSettings.required' : 'formSettings.optional')}</span>
                      </span>
                      {changedSet.has(q.id) && <span className="fs-changed">{t('formSettings.changed')}</span>}
                    </div>
                  </div>
                );
              })}
            </section>
          ))}
        </div>

        <aside className="fs-aside">
          <section className="fs-draft" aria-label={t('formSettings.draftBar')}>
            <span className="fs-draft-eyebrow">{hasDraft ? t('formSettings.draftBar') : countryName}</span>
            <strong className="fs-draft-count">{changes.length > 0 ? t('formSettings.changes', { count: changes.length }) : t('formSettings.noChanges')}</strong>
            <span className="fs-draft-note">{t('formSettings.barNote')}</span>
            {saved !== 'idle' && <span className="fs-draft-status" role="status">{t(saved === 'saving' ? 'formSettings.saving' : 'formSettings.saved')}</span>}
            <label className="fs-note">{t('formSettings.note')}
              <input type="text" value={note} maxLength={500} placeholder={t('formSettings.notePlaceholder')} onChange={(e) => setNote(e.target.value)} />
            </label>
            <button type="button" className="fs-ghost" aria-expanded={preview !== null} onClick={() => setPreview(preview ? null : lang)}>{t('formSettings.preview')}</button>
            <button type="button" className="fs-publish" disabled={!hasDraft || pending || conflict} onClick={() => { void publish(); }}>{busy === 'publish' ? t('formSettings.publishing') : t('formSettings.publish')}</button>
            <button type="button" className="fs-link-btn" disabled={!hasDraft || busy !== null} onClick={() => { void discard(); }}>{t('formSettings.discard')}</button>
          </section>
          {conflict && (
            <div className="notice error fs-conflict" role="alert">
              <p>{t('errors.form_draft_changed')}</p>
              <button type="button" className="neutral compact" onClick={() => { void reload(); }}>{t('formSettings.reload')}</button>
            </div>
          )}
          {error !== null && !conflict && <Notice kind="error">{apiErrorText(error, t)}</Notice>}

          <section className="card fs-history" aria-labelledby="fs-history-h">
            <h2 id="fs-history-h">{t('formSettings.history')}</h2>
            {past.length === 0 ? <p className="fs-muted">{t('formSettings.historyNone')}</p> : past.map((h) => (
              <div key={h.id} className="fs-hist-row">
                <span className="fs-hist-what">
                  <strong>{t('formSettings.version', { n: h.version })}</strong>{' '}
                  <Badge tone={h.status === 'published' ? 'solid' : 'muted'} compact>{t(h.status === 'published' ? 'formSettings.current' : 'formSettings.archived')}</Badge>
                </span>
                <span className="fs-muted">{who(h.createdBy)} · {formatDay(h.publishedAt ?? h.createdAt, lang)}</span>
                <span className="fs-hist-note" dir="auto">{h.note ?? t('formSettings.noNote')}</span>
                <button type="button" className="neutral compact" aria-label={t('formSettings.restoreVersion', { n: h.version })} disabled={busy !== null} onClick={() => { void restore(h.version); }}>{t('formSettings.restore')}</button>
              </div>
            ))}
          </section>
          <p className="fs-muted">{t('formSettings.submittedNote')}</p>
        </aside>
      </div>

      {preview && (
        <section className="card fs-preview-card" aria-labelledby="fs-pv-h">
          <div className="fs-preview-head">
            <h2 id="fs-pv-h">{t('formSettings.previewTitle', { country: countryName })}</h2>
            <span className="fs-preview-langs">
              <button type="button" className={preview === 'en' ? 'primary compact' : 'neutral compact'} aria-pressed={preview === 'en'} onClick={() => setPreview('en')}>{t('formSettings.previewEn')}</button>
              <button type="button" className={preview === 'ar' ? 'primary compact' : 'neutral compact'} aria-pressed={preview === 'ar'} onClick={() => setPreview('ar')}>{t('formSettings.previewAr')}</button>
              <button type="button" className="neutral compact" onClick={() => setPreview(null)}>{t('formSettings.previewClose')}</button>
            </span>
          </div>
          <p className="fs-muted">{t('formSettings.previewNote')}</p>
          <Preview overrides={clean(effective, usedBy)} lang={preview} form={{ country: code, currency: country?.currency ?? '', gazaArrival: asks.gazaArrival, displacedHousing: asks.displacedHousing }} />
        </section>
      )}
    </>
  );
}
