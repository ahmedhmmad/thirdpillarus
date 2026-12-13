import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ageOn, AssessmentInputSchema, CURRENCY_CODES, isChildPerson, WealthAnswersSchema } from '@bms/shared';
import { api } from '../../api/client';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { NumberInput, TextInput } from '../../ui/inputs';
import { check, EField, errorKey, Problem } from '../beneficiaries/errors';
import type { Member } from '../beneficiaries/types';
import { zakatKey } from '../beneficiaries/zakat';
import { ZakatBadge } from '../intake/PersonFields';
import { newPerson, WEALTH_FIELDS, wealthPayload } from '../intake/model';
import { adultBadge, useZakatInputs } from '../intake/zakat';
import './zakat.css';

type TriAnswer = '' | 'yes' | 'no' | 'unsure';
type Wealth = Record<(typeof WEALTH_FIELDS)[number], string>;
const emptyWealth = (): Wealth => ({ monthlyIncome: '', cash: '', gold: '', silver: '', otherAssets: '', owedToThem: '', debts: '' });

interface StoredAnswers { muslim: 'yes' | 'no' | 'unsure'; sayyid: 'yes' | 'no' | 'unsure'; wealth: ({ currency: string } & Wealth) | null }
export interface AssessmentRow {
  id: string;
  answers: StoredAnswers;
  outcome: string;
  closeToNisab: boolean;
  kind: string;
  detail: string | null;
  createdAt: string;
}
interface History { current: unknown; items: AssessmentRow[] }

/**
 * Assessment history (readable with `zakat_assessment` or `zakat_review`) and, with `zakat_assessment`, the form to record a new one.
 * The live outcome comes from the shared engine with the intake rules: an unsure or unanswered question, missing settings or a missing
 * rate is never shown as eligible, and a user who cannot read the settings or rates sees a neutral state. The saved outcome is the server's.
 */
export function Assessment({ member, countryId, currency, canAssess, onChanged }: { member: Member; countryId: string; currency: string; canAssess: boolean; onChanged: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const hist = useQuery({
    queryKey: ['assessments', member.id, countryId],
    queryFn: () => api<History>(`/api/persons/${encodeURIComponent(member.id)}/assessments`, { headers: { 'x-country-id': countryId } }),
    retry: false,
  });
  const latest = hist.data?.items[0];

  const [muslim, setMuslim] = useState<TriAnswer>('');
  const [sayyid, setSayyid] = useState<TriAnswer>('');
  const [hasWealth, setHasWealth] = useState<'' | 'yes' | 'no'>('');
  const [wealth, setWealth] = useState<Wealth>(emptyWealth());
  const [cur, setCur] = useState(currency);
  const [kind, setKind] = useState('');
  const [detail, setDetail] = useState('');
  const [seeded, setSeeded] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Prefill from the last answers (and again after a save, which becomes the newest).
  useEffect(() => {
    if (!latest || seeded === latest.id) return;
    setSeeded(latest.id);
    setMuslim(latest.answers.muslim);
    setSayyid(latest.answers.sayyid);
    const w = latest.answers.wealth;
    if (w) {
      setCur(w.currency);
      setWealth(Object.fromEntries(WEALTH_FIELDS.map((k) => [k, w[k] ?? ''])) as Wealth);
      setHasWealth(WEALTH_FIELDS.every((k) => Number(w[k] || '0') === 0) ? 'no' : 'yes');
    } else {
      setHasWealth('');
      setWealth(emptyWealth());
    }
  }, [latest, seeded]);

  const isChild = isChildPerson(member.roleInHousehold, member.dob ? ageOn(member.dob, new Date()) : null);
  const answered = muslim !== '' && sayyid !== '';
  const inputs = useZakatInputs(countryId, cur, canAssess && answered && !isChild);
  const person = newPerson('as', { muslim, sayyid, hasWealth, wealth });
  const live = adultBadge(person, inputs, cur).badge;

  const id = (k: string) => `as-${member.id}-${k}`;
  const set = (p: Partial<Wealth>) => setWealth((w) => ({ ...w, ...p }));

  const submit = async () => {
    setFailure(null);
    setSaved(null);
    const found: Record<string, string> = {};
    if (!muslim) found.muslim = 'beneficiaries.err.required';
    if (!sayyid) found.sayyid = 'beneficiaries.err.required';
    if (!kind) found.kind = 'beneficiaries.err.required';
    if (!detail.trim()) found.detail = 'beneficiaries.err.required';
    const w = wealthPayload(person, cur);
    if (hasWealth === 'yes') {
      for (const k of ['monthlyIncome', 'cash'] as const) if (!wealth[k].trim()) found[k] = 'beneficiaries.err.required';
    }
    if (w) {
      const r = WealthAnswersSchema.safeParse(w);
      if (!r.success) for (const i of r.error.issues) found[String(i.path[0] ?? 'wealth')] ??= 'intake.err.amount';
    }
    if (Object.keys(found).length > 0) { setErrors(found); return; }
    const body = { answers: { muslim, sayyid, ...(w ? { wealth: w } : {}) }, kind, detail: detail.trim() };
    const r = check(AssessmentInputSchema, body);
    if (!r.ok) { setErrors(r.errors); return; }
    setErrors({});
    setBusy(true);
    try {
      const out = await api<{ outcome: string }>(`/api/persons/${encodeURIComponent(member.id)}/assessments`, { method: 'POST', headers: { 'x-country-id': countryId }, json: body });
      setSaved(out.outcome);
      setDetail('');
      setKind('');
      await qc.invalidateQueries({ queryKey: ['assessments', member.id] });
      onChanged();
    } catch (e) {
      setFailure(errorKey(e));
    } finally {
      setBusy(false);
    }
  };

  const triSelect = (key: 'muslim' | 'sayyid', value: TriAnswer, onChange: (v: TriAnswer) => void, label: string) => (
    <EField id={id(key)} label={label} err={errors[key]}>
      {(i, a) => (
        <select id={i} {...a} value={value} onChange={(e) => onChange(e.target.value as TriAnswer)}>
          <option value="">{t('intake.choose')}</option>
          {['yes', 'no', 'unsure'].map((v) => <option key={v} value={v}>{t(`intake.tri.${v}`)}</option>)}
        </select>
      )}
    </EField>
  );

  const items = hist.data?.items ?? [];
  return (
    <div className="zk-assess" data-testid="assessment">
      <h4>{t('zakat.assess.title')}</h4>
      {hist.isError && <Notice kind="error">{t(errorKey(hist.error))}</Notice>}
      {canAssess && (
        <form className="zk-form" noValidate aria-label={t('zakat.assess.title')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <p>{t('zakat.assess.help')}</p>
          <div className="grid">
            {triSelect('muslim', muslim, setMuslim, t('zakat.assess.muslim'))}
            {triSelect('sayyid', sayyid, setSayyid, t('zakat.assess.sayyid'))}
            <EField id={id('cur')} label={t('zakat.assess.currency')}>
              {(i, a) => (
                <select id={i} {...a} value={cur} onChange={(e) => setCur(e.target.value)}>
                  {[...new Set([currency, ...CURRENCY_CODES.filter((c) => c === 'USD')])].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              )}
            </EField>
            <EField id={id('has')} label={isChild ? t('intake.wealth.askChild') : t('intake.wealth.ask')}>
              {(i, a) => (
                <select id={i} {...a} value={hasWealth} onChange={(e) => setHasWealth(e.target.value as typeof hasWealth)}>
                  <option value="">{t('intake.choose')}</option>
                  <option value="yes">{t('common.yes')}</option>
                  <option value="no">{t('common.no')}</option>
                </select>
              )}
            </EField>
          </div>
          {hasWealth === 'yes' && (
            <div className="grid">
              {WEALTH_FIELDS.map((k) => (
                <EField key={k} id={id(k)} label={t(`intake.wealth.${k}`)} err={errors[k]}>
                  {(i, a) => <NumberInput id={i} {...a} value={wealth[k]} onValueChange={(v) => set({ [k]: v })} />}
                </EField>
              ))}
            </div>
          )}
          <h5 className="zk-label">{t('zakat.assess.live')}</h5>
          {isChild ? <p className="preview zk-outcome" data-testid="zakat-badge" data-state="neutral">{t('zakat.assess.childNote')}</p> : <ZakatBadge badge={live} className="zk-outcome" />}
          <div className="grid">
            <EField id={id('kind')} label={t('zakat.assess.kind')} err={errors.kind}>
              {(i, a) => (
                <select id={i} {...a} value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="">{t('intake.choose')}</option>
                  {['change', 'correction'].map((k) => <option key={k} value={k}>{t(`zakat.assess.kinds.${k}`)}</option>)}
                </select>
              )}
            </EField>
            <EField id={id('detail')} label={t('zakat.assess.detail')} err={errors.detail}>{(i, a) => <TextInput id={i} {...a} value={detail} onValueChange={setDetail} />}</EField>
          </div>
          <Problem k={failure} />
          {saved && <Notice kind="ok">{t('zakat.assess.saved')} {t(zakatKey(saved))}</Notice>}
          <button type="submit" className="primary" disabled={busy}>{t('zakat.assess.save')}</button>
        </form>
      )}
      <h5 className="zk-label">{t('zakat.assess.history')}</h5>
      {hist.isSuccess && items.length === 0 && <p>{t('zakat.assess.historyEmpty')}</p>}
      {items.length > 0 && (
        <TableWrap><table className="table" aria-label={t('zakat.assess.history')}>
          <thead><tr><th>{t('zakat.assess.col.date')}</th><th>{t('zakat.assess.col.outcome')}</th><th>{t('zakat.assess.col.kind')}</th><th>{t('zakat.assess.col.detail')}</th></tr></thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id}>
                <td><Ltr>{a.createdAt.slice(0, 10)}</Ltr></td>
                <td>{t(zakatKey(a.outcome))}{a.outcome === 'eligible' && a.closeToNisab ? ` · ${t('intake.zakat.close')}` : ''}</td>
                <td>{t(`zakat.assess.kindsAll.${a.kind}`, { defaultValue: t('beneficiaries.other') })}</td>
                <td dir="auto">{a.detail ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
    </div>
  );
}
