import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_MIGRATION_PURPOSES, MIGRATION_PURPOSES, type MigrationPurpose } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { Badge, type Tone } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { formatNumber, type Lang } from '../../i18n/format';
import { useMe } from '../auth/me';
import { BATCHES_KEY, downloadCsv, LISTS, ROWS, useBatches, whenText, type Batch, type DryRun } from './consent-migration-api';
import './consent-migration.css';

const today = () => new Date().toISOString().slice(0, 10);
const STATUS_TONE: Record<Batch['status'], Tone> = { dry_run: 'neutral', queued: 'warn', applied: 'success', superseded: 'muted' };

/** Legacy consent migration (System Admin): dry run, authorize, batches with undo. No prototype page exists; it follows the staff screens (cards, tables, chips). */
export function ConsentMigrationPage() {
  const { t } = useTranslation();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('consent_migration'));
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="page cm-page" title={t('consentMigration.title')} kind={at.kind} forbidden={t('consentMigration.forbidden')} />;
  // Keyed by country: switching the workspace drops the dry run, so nothing is authorized under another country.
  return <Screen key={at.country.countryId} countryId={at.country.countryId} />;
}

function Screen({ countryId }: { countryId: string }) {
  const { t, i18n } = useTranslation();
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'en';
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const qc = useQueryClient();

  const [cutoff, setCutoff] = useState(today());
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [evidenceDate, setEvidenceDate] = useState('');
  const [purposes, setPurposes] = useState<MigrationPurpose[]>([...DEFAULT_MIGRATION_PURPOSES]);
  const [result, setResult] = useState<DryRun | null>(null);
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const [queued, setQueued] = useState(false);

  const dry = useMutation({
    mutationFn: () => api<DryRun>('/api/consent-migration/dry-run', {
      json: {
        countryId, cutoff, purposes,
        ...(description.trim() ? { evidence: { description: description.trim(), ...(reference.trim() ? { reference: reference.trim() } : {}), ...(evidenceDate ? { date: evidenceDate } : {}) } } : {}),
      },
    }),
    onSuccess: (r) => { setResult(r); setConfirm(''); setQueued(false); void qc.invalidateQueries({ queryKey: BATCHES_KEY }); },
  });
  const phrase = result ? `RUN ${result.summary.toGrant}` : '';
  const run = useMutation({
    mutationFn: () => api<Batch>('/api/consent-migration/run', { json: { dryRunId: result!.dryRunId, confirm, ...(reason.trim() ? { reason: reason.trim() } : {}) } }),
    onSuccess: () => { setQueued(true); void qc.invalidateQueries({ queryKey: BATCHES_KEY }); },
  });
  const toggle = (p: MigrationPurpose) => setPurposes((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
  const submitDry = (e: FormEvent) => { e.preventDefault(); if (purposes.length > 0 && cutoff) dry.mutate(); };
  const num = (n: number) => formatNumber(n, lang);
  const reviewable = result ? result.summary.toGrant + result.summary.sharedAcrossHouseholds + result.summary.relativeNumber + result.summary.ambiguous : 0;

  const download = useMutation({
    mutationFn: async (category: string) => {
      const r = await api<{ csv: string }>(`/api/consent-migration/dry-runs/${result!.dryRunId}/list?category=${category}`);
      downloadCsv(`consent-migration-${category}.csv`, r.csv);
    },
  });

  return (
    <section className="page cm-page">
      <PageHeader eyebrow={country ? nameFor(country, i18n.language) : undefined} title={t('consentMigration.title')} />
      <p className="cm-help">{t('consentMigration.intro')}</p>
      <p className="cm-help">{t('consentMigration.scopeNote')}</p>

      <form className="card cm-stack" onSubmit={submitDry} aria-labelledby="cm-dry-h">
        <h2 id="cm-dry-h">{t('consentMigration.dry.title')}</h2>
        <div className="cm-fields">
          <Field id="cm-cutoff" label={t('consentMigration.dry.cutoff')} required>
            {(id, a11y) => <input id={id} type="date" max={today()} value={cutoff} onChange={(e) => setCutoff(e.target.value)} required {...a11y} />}
          </Field>
          <Field id="cm-evidence-date" label={t('consentMigration.dry.evidenceDate')}>
            {(id, a11y) => <input id={id} type="date" max={cutoff || today()} value={evidenceDate} onChange={(e) => setEvidenceDate(e.target.value)} {...a11y} />}
          </Field>
        </div>
        <p className="cm-help">{t('consentMigration.dry.cutoffHelp')} {t('consentMigration.dry.evidenceDateHelp')}</p>
        <Field id="cm-evidence" label={t('consentMigration.dry.evidence')}>
          {(id, a11y) => <textarea id={id} rows={3} dir="auto" maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} {...a11y} />}
        </Field>
        <p className="cm-help">{t('consentMigration.dry.evidenceHelp')}</p>
        <Field id="cm-reference" label={t('consentMigration.dry.reference')}>
          {(id, a11y) => <input id={id} dir="auto" maxLength={200} value={reference} onChange={(e) => setReference(e.target.value)} {...a11y} />}
        </Field>
        <fieldset className="cm-purposes">
          <legend className="label">{t('consentMigration.dry.purposes')}</legend>
          {MIGRATION_PURPOSES.map((p) => (
            <label key={p} className="cm-check">
              <input type="checkbox" checked={purposes.includes(p)} onChange={() => toggle(p)} /> {t(`consentMigration.purposes.${p}`)}
            </label>
          ))}
        </fieldset>
        {dry.isError && <Notice kind="error">{apiErrorText(dry.error, t)}</Notice>}
        <div className="cm-actions">
          <button type="submit" className="primary" disabled={dry.isPending || purposes.length === 0 || !cutoff}>{dry.isPending ? t('consentMigration.dry.running') : t('consentMigration.dry.run')}</button>
        </div>
      </form>

      {result && (
        <section className="card cm-stack" aria-labelledby="cm-result-h">
          <h2 id="cm-result-h">{t('consentMigration.result.title')}</h2>
          <Notice kind="ok">{t('consentMigration.result.saved')}</Notice>
          <TableWrap>
            <table className="table cm-table">
              <thead>
                <tr><th scope="col">{t('consentMigration.result.count')}</th><th scope="col" className="cm-num">#</th><th scope="col"><span className="cm-sr">{t('consentMigration.result.list')}</span></th></tr>
              </thead>
              <tbody>
                {ROWS.map(({ key, strong }) => (
                  <tr key={key} className={strong ? 'cm-strong' : undefined} data-row={key}>
                    <th scope="row">{t(`consentMigration.cat.${key}`)}</th>
                    <td className="cm-num"><bdi>{num(result.summary[key])}</bdi></td>
                    <td className="cm-list">
                      {LISTS[key] && result.summary[key] > 0 ? (
                        <button type="button" className="neutral" disabled={download.isPending} onClick={() => download.mutate(LISTS[key]!)}>{t('consentMigration.result.list')}</button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <p className="cm-help">{t('consentMigration.result.masked')}</p>
          <div className="cm-actions">
            <button type="button" className="neutral" onClick={() => downloadCsv('consent-migration-samples.csv', result.csv)}>{t('consentMigration.result.samples')}</button>
          </div>
          {download.isError && <Notice kind="error">{apiErrorText(download.error, t)}</Notice>}
        </section>
      )}

      {result && (
        <form className="card cm-stack" aria-labelledby="cm-run-h" onSubmit={(e) => { e.preventDefault(); if (confirm.trim().toUpperCase() === phrase && !run.isPending) run.mutate(); }}>
          <h2 id="cm-run-h">{t('consentMigration.run.title')}</h2>
          {reviewable === 0 ? <Notice kind="error">{t('consentMigration.run.nothing')}</Notice> : (
            <>
              <p className="cm-help">{t('consentMigration.run.help', { count: result.summary.toGrant, phrase })}</p>
              <p className="cm-phrase"><Ltr>{phrase}</Ltr></p>
              <Field id="cm-confirm" label={t('consentMigration.run.confirm')}>
                {(id, a11y) => <input id={id} dir="ltr" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} {...a11y} />}
              </Field>
              <Field id="cm-reason" label={t('consentMigration.run.reason')}>
                {(id, a11y) => <input id={id} dir="auto" maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} {...a11y} />}
              </Field>
              {run.isError && <Notice kind="error">{apiErrorText(run.error, t)}</Notice>}
              {queued && <Notice kind="ok">{t('consentMigration.run.queued')}</Notice>}
              <div className="cm-actions">
                <button type="submit" className="primary" disabled={run.isPending || queued || confirm.trim().toUpperCase() !== phrase}>{run.isPending ? t('consentMigration.run.submitting') : t('consentMigration.run.submit')}</button>
              </div>
            </>
          )}
        </form>
      )}

      <Batches lang={lang} />
    </section>
  );
}

function Batches({ lang }: { lang: Lang }) {
  const { t } = useTranslation();
  const q = useBatches();
  const qc = useQueryClient();
  const [undoing, setUndoing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [done, setDone] = useState<{ id: string; count: number } | null>(null);
  const undo = useMutation({
    mutationFn: (id: string) => api<{ withdrawn: number }>(`/api/consent-migration/batches/${id}/undo`, { json: { reason: reason.trim() } }),
    onSuccess: (r, id) => { setDone({ id, count: r.withdrawn }); setUndoing(null); setReason(''); void qc.invalidateQueries({ queryKey: BATCHES_KEY }); },
  });
  const shown = (q.data ?? []).filter((b) => b.status !== 'superseded');
  return (
    <section className="card cm-stack" aria-labelledby="cm-batches-h">
      <div className="cm-head">
        <h2 id="cm-batches-h">{t('consentMigration.batches.title')}</h2>
        <button type="button" className="neutral" onClick={() => void q.refetch()}>{t('consentMigration.batches.refresh')}</button>
      </div>
      {q.isPending ? <p aria-busy="true">{t('common.loading')}</p> : q.isError ? <Notice kind="error">{apiErrorText(q.error, t)}</Notice> : shown.length === 0 ? (
        <p className="cm-help">{t('consentMigration.batches.empty')}</p>
      ) : (
        <TableWrap>
          <table className="table cm-table">
            <thead>
              <tr>
                <th scope="col">{t('consentMigration.batches.cutoff')}</th><th scope="col">{t('consentMigration.batches.status')}</th>
                <th scope="col" className="cm-num">{t('consentMigration.batches.granted')}</th><th scope="col" className="cm-num">{t('consentMigration.batches.withdrawn')}</th>
                <th scope="col">{t('consentMigration.batches.created')}</th><th scope="col"><span className="cm-sr">{t('consentMigration.batches.undo')}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((b) => (
                <tr key={b.id} data-batch={b.id}>
                  <th scope="row"><Ltr>{b.cutoff}</Ltr></th>
                  <td>
                    <Badge tone={STATUS_TONE[b.status]}>{t(`consentMigration.batches.status_${b.status}`)}</Badge>{' '}
                    {b.undone && <Badge tone="danger">{t('consentMigration.batches.undone')}</Badge>}
                  </td>
                  <td className="cm-num"><bdi>{formatNumber(b.events.granted, lang)}</bdi></td>
                  <td className="cm-num"><bdi>{formatNumber(b.events.withdrawn, lang)}</bdi></td>
                  <td><DateText>{whenText(b.createdAt, lang)}</DateText></td>
                  <td>
                    {b.status === 'applied' && !b.undone && undoing !== b.id && (
                      <button type="button" className="neutral" onClick={() => { setUndoing(b.id); undo.reset(); setDone(null); }}>{t('consentMigration.batches.undo')}</button>
                    )}
                    {done?.id === b.id && <span role="status">{t('consentMigration.batches.undoDone', { count: done.count })}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {undoing && (
        <form className="cm-undo" onSubmit={(e) => { e.preventDefault(); if (reason.trim() && !undo.isPending) undo.mutate(undoing); }}>
          <p className="cm-help">{t('consentMigration.batches.undoHelp')}</p>
          <Field id="cm-undo-reason" label={t('consentMigration.batches.undoReason')} required>
            {(id, a11y) => <input id={id} dir="auto" maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} {...a11y} />}
          </Field>
          {undo.isError && <Notice kind="error">{apiErrorText(undo.error, t)}</Notice>}
          <div className="cm-actions">
            <button type="submit" className="primary" disabled={undo.isPending || !reason.trim()}>{t('consentMigration.batches.undoSubmit')}</button>
            <button type="button" className="neutral" onClick={() => setUndoing(null)}>{t('common.cancel')}</button>
          </div>
        </form>
      )}
      <p className="cm-help"><Link to="/consent-exceptions">{t('consentMigration.batches.followUp')}</Link></p>
    </section>
  );
}
