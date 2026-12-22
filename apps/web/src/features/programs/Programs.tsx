import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { nameFor, useCountries, useList } from '../../api/hooks';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { countriesWith, useMe } from '../auth/me';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { TextInput } from '../../ui/inputs';
import { ProgramRules } from './ProgramRules';
import './programs.css';

interface PartnerRef { id: string; name: string; status: string; programIds: string[] }
interface ProgramRow { id: string; code: string; nameAr: string; nameEn: string; active: boolean; oneOff?: boolean; chooseChildren?: boolean; extraCashDetails?: boolean; countryIds?: string[] }

/** A refused program write (create, switch frequency, attach): its own text by the API's error code, never its English message. */
export const programError = (e: unknown, action: 'create' | 'patch' | 'attach'): { key: string; vars: Record<string, string> } => {
  if (!(e instanceof ApiError)) return { key: 'programs.err.network', vars: {} };
  const b = (e.body && typeof e.body === 'object' ? e.body : {}) as { error?: string; code?: string };
  if (b.error === 'program_code_exists') return { key: 'programs.err.codeExists', vars: { code: b.code ?? '' } };
  if (b.error === 'program_not_found') return { key: 'programs.err.notFound', vars: {} };
  if (e.status === 403) return { key: 'programs.err.forbidden', vars: {} };
  if (e.status === 404) return { key: 'programs.err.attachNotFound', vars: {} };
  if (e.status === 422) return { key: action === 'create' ? 'programs.err.invalid' : 'programs.err.unknown', vars: {} };
  return { key: 'programs.err.unknown', vars: {} };
};

export function Programs() {
  const { t, i18n } = useTranslation();
  const me = useMe().data;
  const qc = useQueryClient();
  const programs = useList<ProgramRow>('programs', '/api/programs');
  const countries = useCountries();
  const cs = countries.data?.items ?? [];
  const [code, setCode] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [oneOff, setOneOff] = useState(false);
  const [attach, setAttach] = useState<Record<string, string>>({});
  // "Funded by" (EligibilityRules.dc.html): active partners, as pills a program can be linked to. Needs the partners or distributions permission.
  const partnerCountry = [...countriesWith(me, 'partners'), ...countriesWith(me, 'distributions')][0]?.countryId;
  const partners = useQuery({
    queryKey: ['partners', partnerCountry],
    queryFn: () => api<{ items: PartnerRef[] }>('/api/partners?limit=200', { headers: { 'x-country-id': partnerCountry ?? '' } }),
    enabled: Boolean(partnerCountry),
  });
  const partnerList = (partners.data?.items ?? []).filter((x) => x.status === 'active' || x.programIds.length > 0);
  const funders = useMutation({
    mutationFn: (p: { id: string; partnerIds: string[] }) => api(`/api/programs/${p.id}/partners`, { method: 'PUT', json: { partnerIds: p.partnerIds } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['partners'] }),
  });
  const hasPartnerWrite = countriesWith(me, 'programs').length > 0;
  const refresh = () => qc.invalidateQueries({ queryKey: ['programs'] });
  const create = useMutation({
    mutationFn: () => api('/api/programs', { json: { code: code.trim(), nameEn, nameAr, oneOff } }),
    onSuccess: async () => { setCode(''); setNameEn(''); setNameAr(''); setOneOff(false); await refresh(); },
  });
  const link = useMutation({
    mutationFn: (p: { id: string; countryId: string }) => api(`/api/programs/${p.id}/countries`, { json: { countryId: p.countryId } }),
    onSuccess: refresh,
  });
  // One time or monthly (plan call 4): System Admin flips existing programs here.
  const frequency = useMutation({
    // also the program fit settings (choose children, extra cash details); the API audits every change
    mutationFn: ({ id, ...change }: { id: string; oneOff?: boolean; chooseChildren?: boolean; extraCashDetails?: boolean }) => api(`/api/programs/${id}`, { method: 'PATCH', json: change }),
    onSuccess: refresh,
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  // View only (Case Worker's programs_view): the programs and their rules, with no create, toggle, link or attach control.
  const readOnly = countriesWith(me, 'programs').length === 0;
  const yesNo = (on: boolean | undefined) => t(on ? 'common.yes' : 'common.no');
  return (
    <section className="page">
      <PageHeader eyebrow={readOnly ? undefined : t('nav.admin')} title={t('programs.title')} />
      {readOnly && <p className="pg-view-only">{t('programs.viewOnly')}</p>}
      {!readOnly && <form onSubmit={submit} className="card pg-create">
        <h2>{t('programs.create')}</h2>
        <div className="grid pg-grid">
          <Field id="p-code" label={t('programs.code')}>{(id) => <input id={id} dir="ltr" required pattern="[a-z0-9_]+" value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
          <Field id="p-en" label={t('programs.nameEn')}>{(id) => <TextInput id={id} required value={nameEn} onValueChange={setNameEn} />}</Field>
          <Field id="p-ar" label={t('programs.nameAr')}>{(id) => <TextInput id={id} required value={nameAr} onValueChange={setNameAr} />}</Field>
        </div>
        <label className="pg-check"><input type="checkbox" checked={oneOff} onChange={(e) => setOneOff(e.target.checked)} /> <span>{t('programs.oneOffField')}</span></label>
        <div className="pg-actions"><button type="submit" className="primary" disabled={create.isPending}>{t('programs.createButton')}</button></div>
        {create.isError && <Notice kind="error">{t(programError(create.error, 'create').key, programError(create.error, 'create').vars)}</Notice>}
      </form>}
      {programs.isPending ? <p>{t('common.loading')}</p> : programs.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <div className="card pg-list">
          {frequency.isError && <Notice kind="error">{t(programError(frequency.error, 'patch').key, programError(frequency.error, 'patch').vars)}</Notice>}
          {funders.isError && !isCountryLocked(funders.error) && <Notice kind="error">{apiErrorText(funders.error, t)}</Notice>}
          {link.isError && <Notice kind="error">{t(programError(link.error, 'attach').key, programError(link.error, 'attach').vars)}</Notice>}
          <TableWrap>
            <table className="table pg-table">
              <thead><tr><th>{t('programs.code')}</th><th>{t('users.name')}</th><th>{t('programs.countries')}</th><th>{t('programs.frequency')}</th><th>{t('programs.fitSettings')}</th><th>{t('programs.fundedBy')}</th><th>{t('users.status')}</th>{!readOnly && <th>{t('programs.attach')}</th>}</tr></thead>
              <tbody>
                {programs.data.items.map((p) => (
                  <tr key={p.id}>
                    <td><Ltr>{p.code}</Ltr></td>
                    <td>
                      <span dir="auto" className="pg-name">{p.nameAr}</span>
                      <span dir="auto" className="pg-name-sub">{p.nameEn}</span>
                    </td>
                    <td>
                      <div className="pg-countries">
                        {cs.length ? cs.map((c) => { const on = p.countryIds?.includes(c.id) ?? false; return <Badge key={c.id} tone={on ? 'solid' : 'muted'} compact><Ltr>{c.code}</Ltr>{' '}{t(on ? 'programs.running' : 'programs.notOffered')}</Badge>; }) : <Badge tone="muted" compact>{t('programs.none')}</Badge>}
                      </div>
                    </td>
                    <td>
                      {readOnly ? <span>{t(p.oneOff ? 'programs.oneOff' : 'programs.monthly')}</span> : <select aria-label={t('programs.frequencyOf', { name: nameFor(p, i18n.language) })} value={p.oneOff ? 'one' : 'monthly'} disabled={frequency.isPending}
                        onChange={(e) => frequency.mutate({ id: p.id, oneOff: e.target.value === 'one' })}>
                        <option value="monthly">{t('programs.monthly')}</option>
                        <option value="one">{t('programs.oneOff')}</option>
                      </select>}
                    </td>
                    <td>
                      {(['chooseChildren', 'extraCashDetails'] as const).map((k) => readOnly ? (
                        <span key={k} className="pg-setting">{t(`programs.${k}`)}: {yesNo(p[k])}</span>
                      ) : (
                        <label key={k} className="pg-check pg-freq" title={t(`programs.${k}Help`)}>
                          <input type="checkbox" aria-label={`${t(`programs.${k}`)} – ${nameFor(p, i18n.language)}`} checked={p[k] ?? false} disabled={frequency.isPending}
                            onChange={(e) => frequency.mutate({ id: p.id, [k]: e.target.checked })} />
                          <span>{t(`programs.${k}`)}</span>
                        </label>
                      ))}
                    </td>
                    <td>
                      <div className="pg-funders" role="group" aria-label={t('programs.fundedGroup', { name: nameFor(p, i18n.language) })}>
                        <span className="pg-funder-default">{t('programs.fundedDefault')}</span>
                        {readOnly ? partnerList.filter((x) => x.programIds.includes(p.id)).map((x) => <span key={x.id} className="pill" dir="auto">{x.name}</span>) : partnerList.map((x) => { const on = x.programIds.includes(p.id); return (
                          <button key={x.id} type="button" className="pill" aria-pressed={on} disabled={funders.isPending || !hasPartnerWrite}
                            onClick={() => funders.mutate({ id: p.id, partnerIds: partnerList.filter((y) => (y.id === x.id ? !on : y.programIds.includes(p.id))).map((y) => y.id) })}><span dir="auto">{on ? '✓ ' : ''}{x.name}</span></button>
                        ); })}
                      </div>
                      <span className="pg-funder-note">{partnerList.length === 0 ? t('programs.fundedNoPartners') : t(partnerList.some((x) => x.programIds.includes(p.id)) ? 'programs.fundedSome' : 'programs.fundedNone')}</span>
                    </td>
                    <td><Badge tone={p.active ? 'solid' : 'muted'}>{p.active ? t('common.active') : t('common.inactive')}</Badge></td>
                    {!readOnly && <td>
                      <div className="pg-attach">
                        <select aria-label={t('common.country')} value={attach[p.id] ?? cs[0]?.id ?? ''} onChange={(e) => setAttach({ ...attach, [p.id]: e.target.value })}>
                          {cs.map((c) => <option key={c.id} value={c.id}>{nameFor(c, i18n.language)}</option>)}
                        </select>
                        <button type="button" className="neutral compact" onClick={() => link.mutate({ id: p.id, countryId: attach[p.id] ?? cs[0]?.id ?? '' })}>{t('programs.attachButton')}</button>
                      </div>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {programs.data && programs.data.items.length > 0 && <ProgramRules programs={programs.data.items} readOnly={readOnly} />}
    </section>
  );
}
