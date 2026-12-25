import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ZakatSettingsInputSchema } from '@bms/shared';
import { api } from '../../api/client';
import { useCountries, nameFor } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { NumberInput, TextInput } from '../../ui/inputs';
import { initialScope } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { countriesWith, useMe } from '../auth/me';
import { EField, errorKey, issueKey, Problem } from '../beneficiaries/errors';
import { WakalahWordingSettings } from './WakalahWordingSettings';
import './zakat.css';

interface Version {
  id: string;
  countryId: string | null;
  goldNisabGrams: string;
  silverNisabGrams: string;
  thresholdMetal: 'gold' | 'silver';
  priceSource: 'global' | 'local';
  banuHashimMayReceive: boolean;
  reassessMonths: 6 | 12 | 24 | null;
  childRule: 'follow_guardian' | 'own_wealth_only';
  reason: string;
  reference: string;
  effectiveFrom: string;
}
interface Preview { becomeEligible: number; becomeIneligible: number; ineligibleWithBalance: number }

/** Every field starts empty: zakat settings have no defaults. */
const EMPTY = { scope: 'global', gold: '', silver: '', metal: '', source: '', banu: '', reassess: '', childRule: '', reason: '', reference: '' };
type Form = typeof EMPTY;

/** The request body, or null while a choice is still unmade. `reassess` 'adhoc' is the explicit null; the key must always be sent. */
export function settingsBody(f: Form): Record<string, unknown> | null {
  if (!f.metal || !f.source || !f.banu || !f.reassess || !f.childRule) return null;
  return {
    countryId: f.scope === 'global' ? null : f.scope,
    goldNisabGrams: f.gold.trim(), silverNisabGrams: f.silver.trim(), thresholdMetal: f.metal, priceSource: f.source,
    banuHashimMayReceive: f.banu === 'yes', reassessMonths: f.reassess === 'adhoc' ? null : Number(f.reassess), childRule: f.childRule,
    reason: f.reason.trim(), reference: f.reference.trim(),
  };
}

/** The zakat settings page: the rules, and beside them the wakalah wording. Both stay mounted once opened, so typed text survives a tab switch. */
export function ZakatSettings() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'rules' | 'wakalah'>('rules');
  const [opened, setOpened] = useState(false);
  const pick = (k: 'rules' | 'wakalah') => { setTab(k); if (k === 'wakalah') setOpened(true); };
  return (
    <section className="page zs-page">
      <PageHeader title={t('zakat.settings.title')} />
      <div role="tablist" aria-label={t('zakat.wording.tabs')} className="tabs-pills">
        {(['rules', 'wakalah'] as const).map((k) => (
          <button key={k} type="button" role="tab" id={`zs-tab-${k}`} aria-selected={tab === k} aria-controls={`zs-panel-${k}`} tabIndex={tab === k ? 0 : -1}
            onClick={() => pick(k)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              const next = k === 'rules' ? 'wakalah' : 'rules';
              pick(next);
              document.getElementById(`zs-tab-${next}`)?.focus();
            }}>
            {t(k === 'rules' ? 'zakat.wording.tabRules' : 'zakat.wording.tab')}
          </button>
        ))}
      </div>
      <div id="zs-panel-rules" role="tabpanel" aria-labelledby="zs-tab-rules" hidden={tab !== 'rules'}><ZakatRules /></div>
      <div id="zs-panel-wakalah" role="tabpanel" aria-labelledby="zs-tab-wakalah" hidden={tab !== 'wakalah'}>{opened && <WakalahWordingSettings />}</div>
    </section>
  );
}

function ZakatRules() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const me = useMe().data;
  const countries = useCountries().data?.items ?? [];
  const mine = countriesWith(me, 'zakat_settings');
  // The scope describes the data being saved; it starts at the workspace country only as ruling A allows (initialScope).
  const start = initialScope(me, useWorkspace().value, mine);
  const [f, setF] = useState<Form>(() => ({ ...EMPTY, scope: start }));
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const [previewed, setPreviewed] = useState<{ key: string; counts: Preview } | null>(null);
  const [saved, setSaved] = useState(false);

  const history = useQuery({
    queryKey: ['zakat-settings', f.scope],
    queryFn: () => api<{ current: Version | null; versions: Version[] }>(f.scope === 'global' ? '/api/zakat/settings' : `/api/zakat/settings?countryId=${encodeURIComponent(f.scope)}`),
    retry: false,
  });

  const body = settingsBody(f);
  const parsed = body ? ZakatSettingsInputSchema.safeParse(body) : null;
  const valid = Boolean(parsed?.success);
  const key = body ? JSON.stringify(body) : '';
  const fresh = previewed !== null && previewed.key === key;

  // Numbers that are typed but malformed get their message under the field.
  const grams = (v: string) => (v.trim() && !/^\d+(\.\d+)?$/.test(v.trim()) ? issueKey(['x'], 'expected a decimal') : v.trim() && Number(v) <= 0 ? issueKey(['x'], 'must be > 0') : undefined);

  const previewM = useMutation({
    mutationFn: () => api<Preview>('/api/zakat/settings?preview=true', { json: body }),
    onSuccess: (counts) => setPreviewed({ key, counts }),
  });
  const saveM = useMutation({
    mutationFn: () => api('/api/zakat/settings', { json: body }),
    onSuccess: async () => {
      setF({ ...EMPTY, scope: start });
      setPreviewed(null);
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['zakat-settings'] });
    },
  });

  const edit = (p: Partial<Form>) => { set(p); setSaved(false); previewM.reset(); saveM.reset(); };
  const id = (k: string) => `zs-${k}`;
  const choose = <T extends string>(k: keyof Form, label: string, options: Array<[T, string]>) => (
    <EField id={id(k)} label={label}>
      {(i, a) => (
        <select id={i} {...a} value={f[k]} onChange={(e) => edit({ [k]: e.target.value })}>
          <option value="">{t('intake.choose')}</option>
          {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      )}
    </EField>
  );

  const versions = history.data?.versions ?? [];
  const current = history.data?.current;
  return (
    <>
      <p className="zs-help">{t('zakat.settings.help')}</p>
      <form className="zs-form" noValidate aria-label={t('zakat.settings.title')} onSubmit={(e) => { e.preventDefault(); if (valid && fresh) saveM.mutate(); }}>
        <div className="card">
          <h2>{t('zakat.settings.nisabTitle')}</h2>
          <div className="grid">
          <EField id={id('scope')} label={t('zakat.settings.scope')}>
            {(i, a) => (
              <select id={i} {...a} value={f.scope} onChange={(e) => edit({ scope: e.target.value })}>
                <option value="global">{t('zakat.settings.scopeGlobal')}</option>
                {mine.map((c) => {
                  const row = countries.find((x) => x.id === c.countryId);
                  return <option key={c.countryId} value={c.countryId}>{row ? nameFor(row, i18n.language) : c.code}</option>;
                })}
              </select>
            )}
          </EField>
          <EField id={id('gold')} label={t('zakat.settings.goldGrams')} err={grams(f.gold)}>{(i, a) => <NumberInput id={i} {...a} value={f.gold} onValueChange={(v) => edit({ gold: v })} />}</EField>
          <EField id={id('silver')} label={t('zakat.settings.silverGrams')} err={grams(f.silver)}>{(i, a) => <NumberInput id={i} {...a} value={f.silver} onValueChange={(v) => edit({ silver: v })} />}</EField>
          {choose('metal', t('zakat.settings.metal'), [['gold', t('zakat.settings.metals.gold')], ['silver', t('zakat.settings.metals.silver')]])}
          {choose('source', t('zakat.settings.priceSource'), [['global', t('zakat.settings.sources.global')], ['local', t('zakat.settings.sources.local')]])}
          </div>
        </div>
        <div className="card">
          <h2>{t('zakat.settings.rulesTitle')}</h2>
          <div className="grid">
          {choose('banu', t('zakat.settings.banu'), [['yes', t('zakat.settings.banuYes')], ['no', t('zakat.settings.banuNo')]])}
          {choose('reassess', t('zakat.settings.reassess'), [['adhoc', t('zakat.settings.adhoc')], ...([6, 12, 24] as const).map((n): [string, string] => [String(n), t('zakat.settings.months', { n })])])}
          {choose('childRule', t('zakat.settings.childRule'), [['follow_guardian', t('zakat.settings.childRules.follow_guardian')], ['own_wealth_only', t('zakat.settings.childRules.own_wealth_only')]])}
          </div>
          <p className="zs-note">{t('zakat.settings.localHelp')}</p>
          <div className="grid">
            <EField id={id('reason')} label={t('zakat.settings.reason')}>{(i, a) => <TextInput id={i} {...a} value={f.reason} onValueChange={(v) => edit({ reason: v })} />}</EField>
            <EField id={id('reference')} label={t('zakat.settings.reference')}>{(i, a) => <TextInput id={i} {...a} value={f.reference} onValueChange={(v) => edit({ reference: v })} />}</EField>
          </div>
        </div>

        <div className="zs-actions">
          <button type="button" disabled={!valid || previewM.isPending} onClick={() => previewM.mutate()}>
            {previewM.isPending ? t('zakat.settings.previewing') : t('zakat.settings.preview')}
          </button>
        </div>
        <Problem k={previewM.isError ? errorKey(previewM.error) : null} />
        {fresh && previewed && (
          <div className="card emphasis" data-testid="settings-preview" role="status">
            <h2>{t('zakat.settings.previewTitle')}</h2>
            <ul>
              <li>{t('zakat.settings.becomeEligible', { count: previewed.counts.becomeEligible })}</li>
              <li>{t('zakat.settings.becomeIneligible', { count: previewed.counts.becomeIneligible })}</li>
              {previewed.counts.ineligibleWithBalance > 0 && <li>{t('zakat.settings.withBalance', { count: previewed.counts.ineligibleWithBalance })}</li>}
            </ul>
          </div>
        )}
        {!fresh && <p className="zs-note">{previewed ? t('zakat.settings.previewStale') : t('zakat.settings.previewFirst')}</p>}
        <Problem k={saveM.isError ? errorKey(saveM.error) : null} />
        {saved && <Notice kind="ok">{t('zakat.settings.saved')}</Notice>}
        <button type="submit" className="primary" disabled={!valid || !fresh || saveM.isPending}>{t('zakat.settings.save')}</button>
      </form>

      <h2 className="zs-history">{t('zakat.settings.history')}</h2>
      {history.isError && <Notice kind="error">{t(errorKey(history.error))}</Notice>}
      {history.isSuccess && versions.length === 0 && <p>{t('zakat.settings.none')}</p>}
      {versions.length > 0 && (
        <TableWrap><table className="table" aria-label={t('zakat.settings.history')}>
          <thead>
            <tr>
              {['date', 'gold', 'silver', 'metal', 'source', 'banu', 'reassess', 'childRule', 'reason', 'reference'].map((c) => <th key={c}>{t(`zakat.settings.col.${c}`)}</th>)}
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.id}>
                <td><Ltr>{v.effectiveFrom.slice(0, 10)}</Ltr>{current?.id === v.id ? ` · ${t('zakat.settings.current')}` : ''}</td>
                <td><Ltr>{v.goldNisabGrams}</Ltr></td>
                <td><Ltr>{v.silverNisabGrams}</Ltr></td>
                <td>{t(`zakat.settings.metals.${v.thresholdMetal}`)}</td>
                <td>{t(`zakat.settings.sources.${v.priceSource}`)}</td>
                <td>{v.banuHashimMayReceive ? t('zakat.settings.yes') : t('zakat.settings.no')}</td>
                <td>{v.reassessMonths === null ? t('zakat.settings.adhoc') : t('zakat.settings.months', { n: v.reassessMonths })}</td>
                <td>{t(`zakat.settings.childRules.${v.childRule}`)}</td>
                <td dir="auto">{v.reason}</td>
                <td dir="auto">{v.reference}</td>
              </tr>
            ))}
          </tbody>
        </table></TableWrap>
      )}
    </>
  );
}
