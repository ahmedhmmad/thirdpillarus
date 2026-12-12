import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { nameFor, useCountries, useList } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { TextInput } from '../../ui/inputs';
import './programs.css';

interface ProgramRow { id: string; code: string; nameAr: string; nameEn: string; active: boolean; countryIds?: string[] }

export function Programs() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const programs = useList<ProgramRow>('programs', '/api/programs');
  const countries = useCountries();
  const cs = countries.data?.items ?? [];
  const [code, setCode] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [attach, setAttach] = useState<Record<string, string>>({});
  const refresh = () => qc.invalidateQueries({ queryKey: ['programs'] });
  const create = useMutation({
    mutationFn: () => api('/api/programs', { json: { code: code.trim(), nameEn, nameAr } }),
    onSuccess: async () => { setCode(''); setNameEn(''); setNameAr(''); await refresh(); },
  });
  const link = useMutation({
    mutationFn: (p: { id: string; countryId: string }) => api(`/api/programs/${p.id}/countries`, { json: { countryId: p.countryId } }),
    onSuccess: refresh,
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <section className="page">
      <PageHeader eyebrow={t('nav.admin')} title={t('programs.title')} />
      <form onSubmit={submit} className="card pg-create">
        <h2>{t('programs.create')}</h2>
        <div className="grid pg-grid">
          <Field id="p-code" label={t('programs.code')}>{(id) => <input id={id} dir="ltr" required pattern="[a-z0-9_]+" value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
          <Field id="p-en" label={t('programs.nameEn')}>{(id) => <TextInput id={id} required value={nameEn} onValueChange={setNameEn} />}</Field>
          <Field id="p-ar" label={t('programs.nameAr')}>{(id) => <TextInput id={id} required value={nameAr} onValueChange={setNameAr} />}</Field>
        </div>
        <div className="pg-actions"><button type="submit" className="primary" disabled={create.isPending}>{t('programs.createButton')}</button></div>
        {create.isError && <Notice kind="error">{t('common.error')}</Notice>}
      </form>
      {programs.isPending ? <p>{t('common.loading')}</p> : programs.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <div className="card pg-list">
          <TableWrap>
            <table className="table pg-table">
              <thead><tr><th>{t('programs.code')}</th><th>{t('users.name')}</th><th>{t('programs.countries')}</th><th>{t('users.status')}</th><th>{t('programs.attach')}</th></tr></thead>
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
                    <td><Badge tone={p.active ? 'solid' : 'muted'}>{p.active ? t('common.active') : t('common.inactive')}</Badge></td>
                    <td>
                      <div className="pg-attach">
                        <select aria-label={t('common.country')} value={attach[p.id] ?? cs[0]?.id ?? ''} onChange={(e) => setAttach({ ...attach, [p.id]: e.target.value })}>
                          {cs.map((c) => <option key={c.id} value={c.id}>{nameFor(c, i18n.language)}</option>)}
                        </select>
                        <button type="button" className="neutral compact" onClick={() => link.mutate({ id: p.id, countryId: attach[p.id] ?? cs[0]?.id ?? '' })}>{t('programs.attachButton')}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
    </section>
  );
}
