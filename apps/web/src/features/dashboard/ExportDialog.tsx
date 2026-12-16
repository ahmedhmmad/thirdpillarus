import { EXPORT_SECTIONS, ExportSchema, type ExportSection, type Period } from '@bms/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isCountryLocked, errorText } from '../../api/locked';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { localeFor, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { PillGroup } from '../../ui/PillGroup';
import { asOfText, STANDARD_PERIODS } from './dashboard-model';
import { downloadExport, useExport, type ExportPage } from './use-export';

export interface ExportCountry { id: string; name: string }

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/** Tab and Shift+Tab stay inside the panel; Escape closes it. */
function trapKeys(e: KeyboardEvent<HTMLElement>, onClose: () => void) {
  if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
  if (e.key !== 'Tab') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (items.length === 0) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !e.currentTarget.contains(active))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (active === last || !e.currentTarget.contains(active))) { e.preventDefault(); first.focus(); }
}

/**
 * Export metrics as PDF (Main.dc.html): Period pills, Countries pills, the four sections, Download PDF and the audit note.
 * The mockup draws it as a panel under the header; it is also a dialog for keyboard users: focus moves in and stays in,
 * Escape closes it, and the page returns focus to the Export button. Nothing is requested until Download PDF.
 */
export function ExportDialog({ options, initialIds, initialPeriod, page, lang, rangeText, onClose, onStale }: {
  options: ExportCountry[]; initialIds: string[]; initialPeriod: Period; page: ExportPage; lang: Lang; rangeText?: string | undefined;
  onClose: () => void; onStale: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const root = useRef<HTMLElement>(null);
  const [period, setPeriod] = useState<Period>(initialPeriod);
  const [ids, setIds] = useState<string[]>(initialIds);
  const [sections, setSections] = useState<ExportSection[]>([...EXPORT_SECTIONS]);
  const exp = useExport();
  const n = (iso: string) => asOfText(iso, lang);

  useEffect(() => {
    root.current?.querySelector<HTMLElement>('h2')?.focus();
    // The panel is a modal dialog: everything else on the page is inert (no clicks, no focus, hidden from assistive
    // technology) until it closes. Every sibling along the path from the panel up to <body> is marked.
    const marked: HTMLElement[] = [];
    for (let node: HTMLElement | null = root.current; node && node !== document.body; node = node.parentElement) {
      for (const sib of Array.from(node.parentElement?.children ?? [])) {
        if (sib !== node && sib instanceof HTMLElement && !sib.inert) { sib.inert = true; marked.push(sib); }
      }
    }
    // A click on inert content lands on the page behind it and would drop focus to <body>; focus goes back into the panel.
    const keepFocus = () => setTimeout(() => {
      if (root.current && !root.current.contains(document.activeElement)) root.current.querySelector<HTMLElement>('h2')?.focus();
    }, 0);
    const panel = root.current;
    panel?.addEventListener('focusout', keepFocus);
    return () => { panel?.removeEventListener('focusout', keepFocus); for (const el of marked) el.inert = false; };
  }, []);

  // The recent exports load only now that the panel is open.
  const recent = useQuery({
    queryKey: ['exports-recent'],
    retry: false,
    queryFn: async () => {
      const parsed = ExportSchema.array().safeParse(await api<unknown>('/api/reports/exports'));
      if (!parsed.success) throw new Error('exports response shape');
      return parsed.data;
    },
  });
  const settled = exp.state === 'ready' || exp.state === 'failed' || exp.state === 'slow';
  useEffect(() => { if (settled) void qc.invalidateQueries({ queryKey: ['exports-recent'] }); }, [settled, qc]);
  const errCode = exp.error instanceof ApiError && exp.error.body && typeof exp.error.body === 'object' ? (exp.error.body as { error?: unknown }).error : undefined;
  useEffect(() => { if (errCode === 'snapshot_stale') onStale(); }, [errCode, exp.error]);

  const working = exp.state === 'working';
  const valid = ids.length > 0 && sections.length > 0;
  const chosen = options.filter((o) => ids.includes(o.id));
  const sep = lang === 'ar' ? '، ' : ', ';
  const pills: ReadonlyArray<readonly [string, string]> = [
    ...STANDARD_PERIODS.map((k) => [k, t(`dashboard.pills.${k}`)] as const),
    ...(period.kind === 'custom' ? [['custom', t('dashboard.periods.custom')] as const] : []),
  ];
  const submit = () => {
    if (!valid || working) return;
    void exp.start({
      countryId: ids[0]!,
      body: { kind: 'dashboard', countryIds: ids, period, sections: EXPORT_SECTIONS.filter((s) => sections.includes(s)), lang },
      page,
    });
  };
  const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const sameAsPage = rangeText && JSON.stringify(period) === JSON.stringify(page.period) && ids.length === page.countryIds.length;
  const [recentError, setRecentError] = useState('');

  return (
    <section ref={root} className="card exp-dialog" role="dialog" aria-modal="true" aria-labelledby="exp-title" onKeyDown={(e) => trapKeys(e, onClose)}>
      <div className="exp-head">
        <span className="exp-titles">
          <h2 id="exp-title" tabIndex={-1}>{t('exports.title')}</h2>
          <span className="exp-sub">{t('exports.subtitle')}</span>
        </span>
        <button type="button" className="exp-close" aria-label={t('exports.close')} onClick={onClose}>×</button>
      </div>
      <form className="exp-body" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="exp-cols">
          <div className="exp-col">
            <PillGroup
              name="exp-period" legend={t('exports.period')} value={period.kind}
              options={pills}
              onChange={(v) => { if (v !== 'custom') setPeriod({ kind: v as (typeof STANDARD_PERIODS)[number] }); }}
            />
            {sameAsPage && <span className="exp-range">{rangeText}</span>}
          </div>
          <fieldset className="pill-group">
            <legend>{t('exports.countries')}</legend>
            <div className="pill-choices">
              {options.map((o) => (
                <label key={o.id} className="pill-choice">
                  <input type="checkbox" checked={ids.includes(o.id)} onChange={() => setIds(toggle(ids, o.id))} />
                  <span>{o.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="exp-include">
            <legend>{t('exports.include')}</legend>
            {EXPORT_SECTIONS.map((s) => (
              <label key={s} className="exp-check">
                <input type="checkbox" checked={sections.includes(s)} onChange={() => setSections(toggle(sections, s))} />
                {t(`exports.sections.${s}`)}
              </label>
            ))}
          </fieldset>
        </div>
        <div className="exp-actions">
          <button type="submit" className="primary" disabled={!valid || working} aria-describedby={valid ? undefined : 'exp-hint'}>{t('exports.create')}</button>
          {!valid && <span id="exp-hint" className="exp-hint">{t('exports.pickOne')}</span>}
          {working && <span role="status" className="exp-status">{t(exp.exportRow ? `exports.status.${exp.exportRow.status}` : 'exports.working')}</span>}
          {exp.state === 'ready' && exp.exportRow && (
            <span role="status" className="exp-ready">
              {t('exports.ready', { file: exp.exportRow.fileName, countries: chosen.map((c) => c.name).join(sep) })}
              {' · '}{t('dashboard.asOf', { time: n(exp.exportRow.dataAsOf) })}
              {' '}<button type="button" className="compact" onClick={() => void exp.download()}>{t('exports.download')}</button>
            </span>
          )}
          {exp.state === 'slow' && <span role="status" className="exp-status">{t('exports.slow')}</span>}
        </div>
        {exp.pollFailed && working && <Notice kind="error">{t('exports.pollFailed')}</Notice>}
        {exp.error && !isCountryLocked(exp.error) && exp.state !== 'working' && <Notice kind="error">{apiErrorText(exp.error, t)}</Notice>}
        <span className="exp-note">{t('exports.audit')}</span>
      </form>
      <section className="exp-recent" aria-label={t('exports.list')}>
        <h3>{t('exports.list')}</h3>
        {recent.isError && <p className="exp-hint" role="status">{t('exports.recentFailed')}</p>}
        {recent.data && recent.data.length === 0 && <p className="exp-hint">{t('exports.recentEmpty')}</p>}
        {recentError && <Notice kind="error">{recentError}</Notice>}
        {recent.data && recent.data.length > 0 && (
          <ul className="exp-list">
            {recent.data.map((r) => (
              <li key={r.id}>
                <span className="exp-file" dir="ltr">{r.fileName}</span>
                <span className="exp-when">{t('exports.createdAt', { time: new Intl.DateTimeFormat(localeFor(lang), { dateStyle: 'medium', timeStyle: 'short', numberingSystem: 'latn' }).format(new Date(r.createdAt)) })}</span>
                <span className="exp-state">{t(`exports.status.${r.status}`)}</span>
                {r.status === 'done' && (
                  <button type="button" className="compact" onClick={() => { setRecentError(''); downloadExport(r.id).catch((e) => setRecentError(e instanceof ApiError ? errorText(e, t) ?? '' : t('exports.downloadFailed'))); }}>
                    {t('exports.download')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
