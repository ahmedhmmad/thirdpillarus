import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IMPORT_FIELDS, type ImportField } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, useCountries } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { formatNumber, type Lang } from '../../i18n/format';
import { useMe } from '../auth/me';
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
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const qc = useQueryClient();
  const countries = useCountries().data?.items;
  // An import creates households that skip the intake form, so it needs both permissions in the same country.
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('beneficiaries') && c.permissions.includes('approve_applications'));
  const [pick, setPick] = useState('');
  const country = allowed.find((c) => c.countryId === pick) ?? allowed[0];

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
    if (!f || !country) return;
    const problem = csvProblem(f);
    if (problem) return setFileError(problem);
    const hs = parseHeader(await f.slice(0, 64 * 1024).text());
    if (hs.length === 0) return setFileError('import.err.empty_file');
    setFile(f);
    setHeaders(hs);
    setColumns({ ...guessMapping(hs), ...loadMapping(country.countryId, hs) });
  };

  const hdr = { 'x-country-id': country?.countryId ?? '' };
  const mapping = mappingBody(columns, includeDuplicates);
  const upload = useMutation({
    mutationFn: () => {
      const q = new URLSearchParams({ fileName: file!.name, mapping: JSON.stringify(mapping) });
      return api<View>(`/api/imports?${q}`, { method: 'POST', body: file!, headers: { ...hdr, 'content-type': 'text/csv' } });
    },
    onSuccess: (v) => {
      if (country) saveMapping(country.countryId, columns);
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

  if (!country) {
    return (
      <section>
        <h1>{t('import.title')}</h1>
        <p role="alert">{t('import.forbidden')}</p>
      </section>
    );
  }
  const step = !headers && !batch ? 'upload' : !batch ? 'mapping' : view?.commitRequested ? 'commit' : 'report';
  const STEPS = ['upload', 'mapping', 'report', 'commit'] as const;
  const clean = view !== null && view.report.errors.length === 0 && (view.status === 'validated' || view.status === 'failed');
  const num = (n: number) => formatNumber(n, lang);

  return (
    <section>
      <h1>{t('import.title')}</h1>
      <p>{t('import.intro')}</p>
      <ol className="chips" aria-label={t('import.title')}>
        {STEPS.map((s) => <li key={s} aria-current={s === step ? 'step' : undefined}>{s === step ? <strong>{t(`import.steps.${s}`)}</strong> : t(`import.steps.${s}`)}</li>)}
      </ol>

      {step === 'upload' && (
        <div className="card">
          {allowed.length > 1 && (
            <div className="field">
              <label className="label" htmlFor="im-country">{t('import.country')}</label>
              <select id="im-country" value={country.countryId} onChange={(e) => setPick(e.target.value)}>
                {allowed.map((c) => {
                  const row = countries?.find((x) => x.id === c.countryId);
                  return <option key={c.countryId} value={c.countryId}>{row ? nameFor(row, lang) : c.code}</option>;
                })}
              </select>
            </div>
          )}
          <div className="field">
            <label className="label" htmlFor="im-file">{t('import.file')}</label>
            <input id="im-file" type="file" accept=".csv,text/csv" onChange={(e) => void choose(e.target.files?.[0])} aria-invalid={fileError ? true : undefined} />
            <p>{t('import.fileHelp')}</p>
          </div>
          {fileError && <Notice kind="error">{t(fileError)}</Notice>}
        </div>
      )}

      {step === 'mapping' && headers && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); if (mapping && file && !upload.isPending) upload.mutate(); }}>
          <h2>{t('import.mappingTitle')}</h2>
          <p>{t('import.mappingHelp')}</p>
          <div className="grid">
            {IMPORT_FIELDS.map((f: ImportField) => (
              <div className="field" key={f}>
                <label className="label" htmlFor={`im-map-${f}`}>{t(`import.fields.${f}`)}</label>
                <select id={`im-map-${f}`} value={columns[f] ?? ''} onChange={(e) => setColumns((c) => ({ ...c, [f]: e.target.value }))}>
                  <option value="">{t('import.notMapped')}</option>
                  {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
              </div>
            ))}
          </div>
          {!mapping && <p role="alert" className="error">{t('import.required')}</p>}
          <label style={{ display: 'block' }}>
            <input type="checkbox" checked={includeDuplicates} onChange={(e) => setIncludeDuplicates(e.target.checked)} /> {t('import.includeDuplicates')}
          </label>
          <p>{t('import.includeDuplicatesHelp')}</p>
          {upload.isError && <Notice kind="error">{t(importErrorKey(upload.error))}</Notice>}
          <p>
            <button type="submit" className="primary" disabled={!mapping || upload.isPending}>{upload.isPending ? t('import.uploading') : t('import.upload')}</button>{' '}
            <button type="button" onClick={reset}>{t('review.cancel')}</button>
          </p>
        </form>
      )}

      {step === 'report' && view && (
        <div className="card">
          <p role="status">{t('import.uploaded', { count: view.rowCount })}</p>
          {view.status === 'uploaded' ? (
            <p>
              <button type="button" className="primary" disabled={validate.isPending} onClick={() => validate.mutate()}>{validate.isPending ? t('import.validating') : t('import.validate')}</button>{' '}
              <button type="button" onClick={reset}>{t('import.startOver')}</button>
            </p>
          ) : (
            <Report view={view} countryId={country.countryId} />
          )}
          {validate.isError && <Notice kind="error">{t(importErrorKey(validate.error))}</Notice>}
          {view.status !== 'uploaded' && (
            <>
              {!clean && <Notice kind="error">{t('import.commitBlocked')}</Notice>}
              {commit.isError && <Notice kind="error">{t(importErrorKey(commit.error))}</Notice>}
              <p>
                <button type="button" className="primary" disabled={!clean || commit.isPending} onClick={() => commit.mutate()}>{t('import.commit')}</button>{' '}
                <button type="button" disabled={validate.isPending} onClick={() => validate.mutate()}>{t('import.validate')}</button>{' '}
                <button type="button" onClick={reset}>{t('import.startOver')}</button>
              </p>
            </>
          )}
        </div>
      )}

      {step === 'commit' && view && (
        <div className="card" aria-live="polite">
          {view.status === 'committed' ? (
            <Notice kind="ok">{t('import.done')}</Notice>
          ) : view.status === 'failed' ? (
            <Notice kind="error">{t('import.failed')}</Notice>
          ) : (
            <p>{t('import.committing')}</p>
          )}
          <p>
            <label htmlFor="im-progress">{t('import.progressLabel')}</label>{' '}
            <progress id="im-progress" max={view.progress.total} value={view.progress.total - view.progress.ok} />
          </p>
          <p>{t('import.progress', { done: num(view.progress.total - view.progress.ok), total: num(view.progress.total) })}</p>
          <p>{t('import.summary', { imported: num(view.progress.imported), skipped: num(view.progress.skipped), duplicate: num(view.progress.duplicate), error: num(view.progress.error) })}</p>
          {polled.isError && <Notice kind="error">{t(importErrorKey(polled.error))}</Notice>}
          {(view.status === 'committed' || view.status === 'failed') && (
            <p>
              {view.status === 'failed' && <><button type="button" className="primary" disabled={commit.isPending} onClick={() => commit.mutate()}>{t('import.commit')}</button>{' '}</>}
              <button type="button" onClick={reset}>{t('import.startOver')}</button>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** The dry-run result: every row with its row number. The API never echoes ID numbers, and nothing here shows or stores them. */
function Report({ view, countryId }: { view: View; countryId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  return (
    <div>
      <h2>{t('import.reportTitle')}</h2>
      <p>{t('import.okRows', { count: view.report.ok })}</p>
      <h3>{t('import.errorsTitle')}</h3>
      {view.report.errors.length === 0 ? <p>{t('import.errorsNone')}</p> : (
        <ul data-testid="report-errors">
          {view.report.errors.map((e) => (
            <li key={e.row}>
              <strong>{t('import.rowNo', { row: formatNumber(e.row, lang) })}</strong>: {e.messages.map((m) => { const r = rowMessageKey(m); return t(r.key, { code: r.code }); }).join(' ')}
            </li>
          ))}
        </ul>
      )}
      <h3>{t('import.duplicatesTitle')}</h3>
      {view.report.duplicates.length === 0 ? <p>{t('import.duplicatesNone')}</p> : (
        <ul data-testid="report-duplicates">
          {view.report.duplicates.map((d, i) => (
            <li key={`${d.row}-${d.matchedOn}-${i}`}>
              <strong>{t('import.rowNo', { row: formatNumber(d.row, lang) })}</strong>: {t(DUP_KEY[d.matchedOn])}{' '}
              {d.otherRow !== undefined ? t('import.dupOtherRow', { row: formatNumber(d.otherRow, lang) }) : d.householdId ? <Link to={`/beneficiaries/${d.householdId}?country=${countryId}`}>{d.refCode ? <Ltr>{d.refCode}</Ltr> : t('import.dupHousehold')}</Link> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
