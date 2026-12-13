import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IMPORT_FIELDS, type ImportField } from '@bms/shared';
import { api } from '../../api/client';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { formatNumber, type Lang } from '../../i18n/format';
import { useMe } from '../auth/me';
import './import.css';
import { csvProblem, guessMapping, importErrorKey, loadMapping, mappingBody, parseHeader, rowMessageKey, saveMapping, type Columns } from './import-model';

type Matched = 'id' | 'phone' | 'name_dob';
interface View {
  id: string;
  fileName: string;
  status: 'uploaded' | 'validated' | 'committed' | 'failed';
  rowCount: number;
  commitRequested: boolean;
  progress: { total: number; ok: number; error: number; duplicate: number; skipped: number; imported: number };
  report: {
    ok: number;
    errors: Array<{ row: number; messages: string[] }>;
    duplicates: Array<{ row: number; matchedOn: Matched; householdId?: string; refCode?: string; otherRow?: number }>;
  };
}

export const POLL_MS = 2000;
const DUP_KEY: Record<Matched, string> = { id: 'import.dupId', phone: 'import.dupPhone', name_dob: 'import.dupNameDob' };

export function Import() {
  const { t } = useTranslation();
  const me = useMe().data;
  // An import creates households that skip the intake form, so it needs both permissions in the same country.
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('beneficiaries') && c.permissions.includes('approve_applications'));
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') {
    return (
      <section className="im-page">
        <PageHeader title={t('import.title')} />
        {at.kind === 'pick' ? <EmptyState>{t('shell.pickCountry')}</EmptyState> : <p role="alert">{t('import.forbidden')}</p>}
      </section>
    );
  }
  // Keyed by country: a workspace switch drops the chosen file, the mapping and the batch, so nothing is sent under the new country.
  return <ImportFlow key={at.country.countryId} country={at.country} />;
}

function ImportFlow({ country }: { country: { countryId: string } }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();

  // The file object lives only here until it is uploaded. Only the header names are read; no row is parsed in the browser.
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[] | null>(null);
  const [columns, setColumns] = useState<Columns>({});
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const [batch, setBatch] = useState<View | null>(null);
  const commitKey = useRef<Record<string, string>>({});

  const reset = () => {
    setFile(null);
    setFileError(null);
    setHeaders(null);
    setColumns({});
    setIncludeDuplicates(false);
    setBatch(null);
  };

  const choose = async (f: File | undefined) => {
    setFileError(null);
    setHeaders(null);
    setFile(null);
    if (!f) return;
    const problem = csvProblem(f);
    if (problem) return setFileError(problem);
    const hs = parseHeader(await f.slice(0, 64 * 1024).text());
    if (hs.length === 0) return setFileError('import.err.empty_file');
    setFile(f);
    setHeaders(hs);
    setColumns({ ...guessMapping(hs), ...loadMapping(country.countryId, hs) });
  };

  const hdr = { 'x-country-id': country.countryId };
  const mapping = mappingBody(columns, includeDuplicates);
  const upload = useMutation({
    mutationFn: () => {
      const q = new URLSearchParams({ fileName: file!.name, mapping: JSON.stringify(mapping) });
      return api<View>(`/api/imports?${q}`, { method: 'POST', body: file!, headers: { ...hdr, 'content-type': 'text/csv' } });
    },
    onSuccess: (v) => {
      saveMapping(country.countryId, columns);
      setFile(null); // the file is not kept once it is on the server
      setBatch(v);
    },
  });
  const validate = useMutation({ mutationFn: () => api<View>(`/api/imports/${batch!.id}/validate`, { method: 'POST', headers: hdr }), onSuccess: setBatch });
  const commit = useMutation({
    mutationFn: () => {
      const id = batch!.id;
      // A retry of a failed batch is a new request: the same key would only replay the first (stored) response and queue nothing.
      if (view?.status === 'failed') delete commitKey.current[id];
      commitKey.current[id] ??= crypto.randomUUID();
      return api<View>(`/api/imports/${id}/commit`, { method: 'POST', headers: { ...hdr, 'Idempotency-Key': commitKey.current[id]! } });
    },
    onSuccess: (v) => {
      // The polled copy still says `failed`, which stopped the polling; drop it so the poll restarts.
      qc.removeQueries({ queryKey: ['import', v.id] });
      setBatch(v);
    },
  });
  // Progress: polled gently, and only until the import is done.
  const polled = useQuery({
    queryKey: ['import', batch?.id],
    enabled: Boolean(batch?.commitRequested) && batch?.status !== 'committed' && batch?.status !== 'failed',
    queryFn: () => api<View>(`/api/imports/${batch!.id}`, { headers: hdr }),
    refetchInterval: (q) => (q.state.data && (q.state.data.status === 'committed' || q.state.data.status === 'failed') ? false : POLL_MS),
    retry: false,
  });
  const view = polled.data && batch && polled.data.id === batch.id && (batch.commitRequested || polled.data.commitRequested) ? { ...polled.data, report: batch.report } : batch;

  const step = !headers && !batch ? 'upload' : !batch ? 'mapping' : view?.commitRequested ? 'commit' : 'report';
  const STEPS = ['upload', 'mapping', 'report', 'commit'] as const;
  const clean = view !== null && view.report.errors.length === 0 && (view.status === 'validated' || view.status === 'failed');
  const num = (n: number) => formatNumber(n, lang);

  return (
    <section className="im-page">
      <PageHeader title={t('import.title')} />
      <p className="im-intro">{t('import.intro')}</p>
      <ol className="chips im-steps" aria-label={t('import.title')}>
        {STEPS.map((s) => <li key={s} aria-current={s === step ? 'step' : undefined}>{s === step ? <strong>{t(`import.steps.${s}`)}</strong> : t(`import.steps.${s}`)}</li>)}
      </ol>

      {step === 'upload' && (
        <div className="card im-upload">
          <div className="field">
            <label className="label" htmlFor="im-file">{t('import.file')}</label>
            <input id="im-file" type="file" accept=".csv,text/csv" onChange={(e) => void choose(e.target.files?.[0])} aria-invalid={fileError ? true : undefined} />
            <p className="im-help">{t('import.fileHelp')}</p>
          </div>
          {fileError && <Notice kind="error">{t(fileError)}</Notice>}
        </div>
      )}

      {step === 'mapping' && headers && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); if (mapping && file && !upload.isPending) upload.mutate(); }}>
          <h2>{t('import.mappingTitle')}</h2>
          <p className="im-help">{t('import.mappingHelp')}</p>
          <TableWrap>
            <table className="table im-mapping">
              <tbody>
                {IMPORT_FIELDS.map((f: ImportField) => (
                  <tr key={f}>
                    <th scope="row"><label className="label" htmlFor={`im-map-${f}`}>{t(`import.fields.${f}`)}</label></th>
                    <td>
                      <select id={`im-map-${f}`} value={columns[f] ?? ''} onChange={(e) => setColumns((c) => ({ ...c, [f]: e.target.value }))}>
                        <option value="">{t('import.notMapped')}</option>
                        {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {!mapping && <Notice kind="error">{t('import.required')}</Notice>}
          <label className="im-check">
            <input type="checkbox" checked={includeDuplicates} onChange={(e) => setIncludeDuplicates(e.target.checked)} /> {t('import.includeDuplicates')}
          </label>
          <p className="im-help">{t('import.includeDuplicatesHelp')}</p>
          {upload.isError && <Notice kind="error">{t(importErrorKey(upload.error))}</Notice>}
          <div className="im-actions">
            <button type="submit" className="primary" disabled={!mapping || upload.isPending}>{upload.isPending ? t('import.uploading') : t('import.upload')}</button>
            <button type="button" className="neutral" onClick={reset}>{t('review.cancel')}</button>
          </div>
        </form>
      )}

      {step === 'report' && view && (
        <div className="card">
          <p role="status">{t('import.uploaded', { count: view.rowCount })}</p>
          {view.status === 'uploaded' ? (
            <div className="im-actions">
              <button type="button" className="primary" disabled={validate.isPending} onClick={() => validate.mutate()}>{validate.isPending ? t('import.validating') : t('import.validate')}</button>
              <button type="button" className="neutral" onClick={reset}>{t('import.startOver')}</button>
            </div>
          ) : (
            <Report view={view} countryId={country.countryId} />
          )}
          {validate.isError && <Notice kind="error">{t(importErrorKey(validate.error))}</Notice>}
          {view.status !== 'uploaded' && (
            <>
              {!clean && <Notice kind="error">{t('import.commitBlocked')}</Notice>}
              {commit.isError && <Notice kind="error">{t(importErrorKey(commit.error))}</Notice>}
              <div className="im-actions">
                <button type="button" className="primary" disabled={!clean || commit.isPending} onClick={() => commit.mutate()}>{t('import.commit')}</button>
                <button type="button" className="neutral" disabled={validate.isPending} onClick={() => validate.mutate()}>{t('import.validate')}</button>
                <button type="button" className="neutral" onClick={reset}>{t('import.startOver')}</button>
              </div>
            </>
          )}
        </div>
      )}

      {step === 'commit' && view && (
        <div className="card im-commit" aria-live="polite">
          {view.status === 'committed' ? (
            <Notice kind="ok">{t('import.done')}</Notice>
          ) : view.status === 'failed' ? (
            <Notice kind="error">{t('import.failed')}</Notice>
          ) : (
            <p>{t('import.committing')}</p>
          )}
          <div className="im-progress">
            <label className="label" htmlFor="im-progress">{t('import.progressLabel')}</label>
            <progress id="im-progress" max={view.progress.total} value={view.progress.total - view.progress.ok} />
          </div>
          <p>{t('import.progress', { done: num(view.progress.total - view.progress.ok), total: num(view.progress.total) })}</p>
          <p>{t('import.summary', { imported: num(view.progress.imported), skipped: num(view.progress.skipped), duplicate: num(view.progress.duplicate), error: num(view.progress.error) })}</p>
          {polled.isError && <Notice kind="error">{t(importErrorKey(polled.error))}</Notice>}
          {(view.status === 'committed' || view.status === 'failed') && (
            <div className="im-actions">
              {view.status === 'failed' && <button type="button" className="primary" disabled={commit.isPending} onClick={() => commit.mutate()}>{t('import.commit')}</button>}
              <button type="button" className="neutral" onClick={reset}>{t('import.startOver')}</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** "Row 4": the number is isolated left to right (digits stay LTR in Arabic), the words around it follow the language. */
function RowNo({ n }: { n: number }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const [before = '', after = ''] = t('import.rowNo', { row: '\u0001' }).split('\u0001');
  return <>{before}<bdi dir="ltr">{formatNumber(n, lang)}</bdi>{after}</>;
}

/** The dry-run result: every row with its row number. The API never echoes ID numbers, and nothing here shows or stores them. */
function Report({ view, countryId }: { view: View; countryId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  return (
    <div className="im-report">
      <h2>{t('import.reportTitle')}</h2>
      <p className="tile im-ok">{t('import.okRows', { count: view.report.ok })}</p>
      <section className="tile im-section">
        <h3>{t('import.errorsTitle')}</h3>
        {view.report.errors.length === 0 ? <p className="im-help">{t('import.errorsNone')}</p> : (
          <ul className="im-errors" data-testid="report-errors">
            {view.report.errors.map((e) => (
              <li key={e.row} className="notice error">
                <strong><RowNo n={e.row} /></strong>: {e.messages.map((m) => { const r = rowMessageKey(m); return t(r.key, { code: r.code }); }).join(' ')}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="tile im-section">
        <h3>{t('import.duplicatesTitle')}</h3>
        {view.report.duplicates.length === 0 ? <p className="im-help">{t('import.duplicatesNone')}</p> : (
          <div data-testid="report-duplicates">
            <TableWrap>
              <table className="table im-dups">
                <tbody>
                  {view.report.duplicates.map((d, i) => (
                    <tr key={`${d.row}-${d.matchedOn}-${i}`}>
                      <th scope="row"><RowNo n={d.row} />{': '}</th>
                      <td>
                        {t(DUP_KEY[d.matchedOn])}{' '}
                        {d.otherRow !== undefined ? t('import.dupOtherRow', { row: formatNumber(d.otherRow, lang) }) : d.householdId ? <Link to={`/beneficiaries/${d.householdId}?country=${countryId}`}>{d.refCode ? <Ltr>{d.refCode}</Ltr> : t('import.dupHousehold')}</Link> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}
      </section>
    </div>
  );
}
