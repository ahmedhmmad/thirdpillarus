import { esc } from './esc';
import { documentShell, footerLine } from './layout';
import type { StatementExportData } from './pdf-fixtures';
import { fmtInstant, pdfT } from './pdf-strings';

/**
 * Shape of `report_data` for a statement export (ExportDataSchema, kind 'statement'): the family reference, the person's
 * name, and the ledger columns and rows exactly as the CSV has them. The rows were frozen by the API at request time.
 */
export type StatementInput = StatementExportData;

export function statementHtml(d: StatementInput): string {
  const lang = d.lang;
  const t = (k: string) => pdfT(lang, k);
  const head = `<header class="head"><div class="brand">${esc(t('brand'))}</div><h1>${esc(t('statementTitle'))}</h1>`
    + `<p class="meta">${esc(t('family'))}: ${esc(d.familyRef)}</p><p class="meta">${esc(t('person'))}: ${esc(d.personName)}</p>`
    + `<p class="meta">${esc(pdfT(lang, 'asOf', { time: fmtInstant(lang, d.asOf, d.displayTimeZone) }))}</p></header>`;
  const table = `<section data-section="statement"><table class="data"><thead><tr>${d.columns.map((c) => `<th class="wrap">${esc(c)}</th>`).join('')}</tr></thead><tbody>`
    + d.rows.map((r) => `<tr class="row">${r.map((c) => `<td class="wrap">${esc(c)}</td>`).join('')}</tr>`).join('')
    + `</tbody></table>${d.rows.length === 0 ? `<p class="empty">${esc(t('empty'))}</p>` : ''}</section>`;
  return documentShell(lang, t('statementTitle'), `${head}${table}${footerLine(lang)}`);
}
