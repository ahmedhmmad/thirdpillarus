import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { InvitationConsentLevel } from '@bms/shared';
import { apiErrorText } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PillGroup } from '../../ui/PillGroup';
import { TableWrap } from '../../ui/TableWrap';
import { newIdempotencyKey } from '../assistance/log-model';
import { ConsentWording } from './InviteDialog';
import { checkInvitations, MAX_ROWS, parseRows, sendBulk, useAction, type BulkResult, type RowCheck, type RowInput } from './invitations-api';

/** "Many people": paste or load a CSV (up to 200), see each row's check and its own consent level, then send. Each row keeps the level it shows. */
export function BulkInvite({ countryId, onSent }: { countryId: string; onSent: () => void }) {
  const { t, i18n } = useTranslation();
  const ui: 'ar' | 'en' = i18n.language === 'ar' ? 'ar' : 'en';
  const key = useRef(newIdempotencyKey());
  const [text, setText] = useState('');
  const [language, setLanguage] = useState<'ar' | 'en'>(ui);
  const [level, setLevel] = useState<InvitationConsentLevel>('full');
  const [rows, setRows] = useState<RowInput[]>([]);
  const [checks, setChecks] = useState<RowCheck[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BulkResult | null>(null);
  const latest = useRef(0);

  // the pasted text becomes rows (with the batch's defaults); edits to a row's own language or level stay until the text changes
  const load = (next: string, lang = language, lvl = level) => setRows(parseRows(next, { language: lang, consentLevel: lvl }));
  const tooMany = rows.length > MAX_ROWS;
  const sendable = useMemo(() => rows.slice(0, MAX_ROWS), [rows]);

  // each change of the rows is checked by the server (the same checks the send applies), the newest answer wins
  useEffect(() => {
    if (rows.length === 0 || tooMany) { setChecks(null); return; }
    const n = ++latest.current;
    setBusy(true);
    const timer = setTimeout(() => {
      checkInvitations(countryId, sendable).then((c) => { if (n === latest.current) { setChecks(c); setBusy(false); } }).catch(() => { if (n === latest.current) { setChecks(null); setBusy(false); } });
    }, 300);
    return () => clearTimeout(timer);
  }, [rows, tooMany, sendable, countryId]);

  const send = useAction(() => sendBulk(countryId, key.current, sendable), (r) => { setResult(r); onSent(); });
  const problems = checks?.filter((c) => c.problem !== null).length ?? 0;
  const ready = checks ? checks.length - problems : 0;
  const patch = (i: number, p: Partial<RowInput>) => { setChecks(null); setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r))); };
  const remove = (i: number) => { setChecks(null); setRows((rs) => rs.filter((_, j) => j !== i)); };
  const file = async (f: File | undefined) => { if (!f) return; const body = await f.text(); setText(body); load(body); };

  if (result) {
    return (
      <div className="inv-form">
        <Notice kind="ok">{t('invitations.bulk.result', { accepted: result.accepted, refused: result.refused.length })}</Notice>
        {result.refused.length > 0 && (
          <ul className="inv-refused">
            {result.refused.map((r) => <li key={r.row}>{`${t('invitations.bulk.row')} ${r.row}: ${t(`invitations.bulk.problem.${r.reason}`)}`}</li>)}
          </ul>
        )}
        <div className="inv-buttons"><button type="button" className="primary" onClick={() => { key.current = newIdempotencyKey(); setResult(null); setText(''); setRows([]); setChecks(null); send.reset(); }}>{t('invitations.form.another')}</button></div>
      </div>
    );
  }
  return (
    <div className="inv-form">
      <div className="field">
        <label className="label" htmlFor="inv-bulk-text">{t('invitations.bulk.paste')}</label>
        <textarea id="inv-bulk-text" dir="auto" rows={5} value={text} onChange={(e) => { setText(e.target.value); load(e.target.value); }} aria-describedby="inv-bulk-help" />
        <span id="inv-bulk-help" className="inv-sub">{t('invitations.bulk.pasteHelp', { max: MAX_ROWS })}</span>
      </div>
      <div className="field">
        <label className="label" htmlFor="inv-bulk-file">{t('invitations.bulk.upload')}</label>
        <input id="inv-bulk-file" type="file" accept=".csv,.txt,text/csv,text/plain" onChange={(e) => void file(e.target.files?.[0])} />
      </div>
      <fieldset className="inv-defaults">
        <legend>{t('invitations.bulk.defaultsTitle')}</legend>
        <PillGroup name="inv-bulk-language" legend={t('invitations.form.language')} value={language}
          onChange={(v) => { setLanguage(v as 'ar' | 'en'); load(text, v as 'ar' | 'en', level); }}
          options={[['ar', t('invitations.form.ar')], ['en', t('invitations.form.en')]]} />
        <PillGroup name="inv-bulk-consent" legend={t('invitations.form.consent')} value={level} required
          onChange={(v) => { setLevel(v as InvitationConsentLevel); load(text, language, v as InvitationConsentLevel); }}
          options={[['full', t('invitations.form.consentFull')], ['invitation_only', t('invitations.form.consentOnly')]]} />
        <ConsentWording level={level} lang={ui} />
      </fieldset>
      {rows.length === 0 && <p className="inv-sub">{t('invitations.bulk.empty')}</p>}
      {tooMany && <Notice kind="error">{t('invitations.bulk.tooMany', { max: MAX_ROWS })}</Notice>}
      {rows.length > 0 && (
        <div className="card inv-card">
          <TableWrap label={t('invitations.form.many')}>
            <table className="table inv-table inv-bulk-table">
              <thead>
                <tr>
                  <th scope="col">{t('invitations.bulk.row')}</th>
                  <th scope="col">{t('invitations.form.name')}</th>
                  <th scope="col">{t('invitations.bulk.contact')}</th>
                  <th scope="col">{t('invitations.bulk.language')}</th>
                  <th scope="col">{t('invitations.bulk.consent')}</th>
                  <th scope="col">{t('invitations.bulk.check')}</th>
                  <th scope="col"><span className="inv-sr">{t('invitations.cols.actions')}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const c = checks?.[i];
                  return (
                    <tr key={`${i}-${r.name}-${r.phone ?? r.email ?? ''}`} className="inv-row" data-problem={c?.problem ?? undefined}>
                      <td className="num">{i + 1}</td>
                      <td dir="auto">{r.name || '—'}</td>
                      <td><Ltr>{r.phone ?? r.email ?? '—'}</Ltr></td>
                      <td>
                        <select aria-label={`${t('invitations.bulk.language')} ${i + 1}`} value={r.language} onChange={(e) => patch(i, { language: e.target.value as 'ar' | 'en' })}>
                          <option value="ar">{t('invitations.form.ar')}</option>
                          <option value="en">{t('invitations.form.en')}</option>
                        </select>
                      </td>
                      <td>
                        <select aria-label={`${t('invitations.bulk.consent')} ${i + 1}`} value={r.consentLevel} onChange={(e) => patch(i, { consentLevel: e.target.value as InvitationConsentLevel })}>
                          <option value="full">{t('invitations.form.consentFull')}</option>
                          <option value="invitation_only">{t('invitations.form.consentOnly')}</option>
                        </select>
                      </td>
                      <td className={c?.problem ? 'inv-problem' : 'inv-ready'}>{c ? t(`invitations.bulk.problem.${c.problem ?? 'ready'}`) : busy ? t('invitations.bulk.checking') : '—'}</td>
                      <td><button type="button" className="inv-linkbtn inv-danger" aria-label={t('invitations.bulk.removeRow', { n: i + 1 })} onClick={() => remove(i)}>×</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {checks && <p className="inv-sub" role="status">{t('invitations.bulk.summary', { ready, problems })}</p>}
      {send.isError && <Notice kind="error">{apiErrorText(send.error, t)}</Notice>}
      <div className="inv-buttons">
        <button type="button" className="primary" disabled={send.isPending || busy || tooMany || ready === 0} onClick={() => send.mutate()}>
          {t(send.isPending ? 'invitations.bulk.sending' : 'invitations.bulk.send', { count: ready })}
        </button>
      </div>
    </div>
  );
}
