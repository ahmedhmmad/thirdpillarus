import { WithLanguages } from '../../i18n/WithLanguages';
import { useQuery } from '@tanstack/react-query';
import { isCountryLocked } from '../../api/locked';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { formatDay } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { useMe } from '../auth/me';
import { isLtrColumn, sheetCell, sheetColumns, sheetPlace, sheetWhen, type PrintSheetData, type SheetColumn } from './print-model';
import './print.css';

/** The i18n key (under distributions.print.sheet) of each column heading. */
const COLUMN_KEY: Record<SheetColumn, string> = {
  n: 'colN', ref: 'colRef', name: 'colName', guardian: 'colGuardian', beneficiary: 'colBeneficiary', phone: 'colPhone', signature: 'colSignature',
};
const COL_CLASS: Partial<Record<SheetColumn, string>> = { n: 'ps-col-n', ref: 'ps-col-ref', phone: 'ps-col-phone', signature: 'ps-col-sign' };

/** The A4 sign sheet (PrintSheet.dc.html): Arabic, neutral person columns, header row repeated on every page. */
export function PrintSheet() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('distributions'));
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="page pr-page" title={t('distributions.print.title')} kind={at.kind} />;
  return <WithLanguages langs={['ar']}><Screen key={`${at.country.countryId}:${id}`} id={id} countryId={at.country.countryId} /></WithLanguages>;
}

function Screen({ id, countryId }: { id: string; countryId: string }) {
  const { t, i18n } = useTranslation();
  const ar = i18n.getFixedT('ar');
  // One open is one print: the API writes `sheet_printed` on each call, so the sheet is fetched once and never refetched.
  const q = useQuery({
    queryKey: ['dist', countryId, id, 'print-sheet'], retry: false, staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: () => api<PrintSheetData>(`/api/distributions/${id}/sheet`, { headers: { 'x-country-id': countryId } }),
  });
  const back = <Link to={`/distributions/${id}`} className="dl-link noprint">{t('distributions.print.back')}</Link>;
  if (q.isPending) return <section className="page pr-page"><p>{t('common.loading')}</p></section>;
  if (q.isError) return <section className="page pr-page">{back}{!isCountryLocked(q.error) && <Notice kind="error">{apiErrorText(q.error, t)}</Notice>}</section>;
  const { distribution: d, kind, rows } = q.data;
  const cols = sheetColumns(kind);
  const s = (k: string, vars?: Record<string, unknown>) => ar(`distributions.print.sheet.${k}`, vars);
  const today = formatDay(new Date().toISOString(), 'ar');
  return (
    <section className="page pr-page">
      <div className="pr-toolbar noprint">
        {back}
        <div className="pr-toolbar-actions">
          <button type="button" className="primary" onClick={() => window.print()}>{t('distributions.print.print')}</button>
        </div>
      </div>
      <p className="pr-note-small noprint">{t('distributions.print.auditNote')}</p>
      <div className="ps-paper">
        <article className="ps-sheet" dir="rtl" lang="ar" data-testid="print-sheet">
          <header className="ps-head">
            <div className="ps-head-text">
              <span className="ps-eyebrow">{s('eyebrow')}</span>
              <h1 className="ps-title" dir="auto">{d.title}</h1>
              <span className="ps-program">{s('program')}: <strong dir="auto">{d.programNameAr || d.programNameEn}</strong></span>
            </div>
            <img className="ps-logo" src="/brand/logo-352.webp" alt="Third Pillar" />
          </header>
          <div className="ps-facts">
            <span className="ps-fact"><span>{s('when')}</span><strong>{sheetWhen(d, 'ar')}</strong></span>
            <span className="ps-fact"><span>{s('place')}</span><strong dir="auto">{sheetPlace(d)}</strong></span>
            <span className="ps-fact"><span>{s('count')}</span><strong>{s(d.count.unit === 'person' ? 'countPeople' : 'countHouseholds', { n: d.count.number })}</strong></span>
          </div>
          <div className="ps-table-wrap">
            <table className="ps-table">
              <thead>
                <tr>{cols.map((c) => <th key={c} scope="col" className={COL_CLASS[c]}>{c === 'n' ? '#' : s(COLUMN_KEY[c])}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.n}-${r.ref}`}>
                    {cols.map((c) => {
                      const v = sheetCell(c, r);
                      if (isLtrColumn(c)) return <td key={c} className={`ps-ltr${c === 'ref' ? ' ps-ref' : ''}`}><bdi dir="ltr">{v}</bdi></td>;
                      // Names are typed text (Arabic with Latin digits in it): isolated, so their order never changes with the page direction.
                      return <td key={c} className={c === 'n' ? 'ps-n' : undefined}>{c === 'name' || c === 'guardian' || c === 'beneficiary' ? <bdi dir="auto">{v}</bdi> : v}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && <p className="pr-note">{s('empty')}</p>}
          <div className="ps-sign">
            <span>{s('staffName')}<span className="ps-line" /></span>
            <span>{s('staffSign')}<span className="ps-line" /></span>
          </div>
          <footer className="ps-foot">
            <span>{s('printed', { date: today, ref: d.ref })}</span>
            <span>{s('footer')}</span>
          </footer>
        </article>
      </div>
    </section>
  );
}
