import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { nameFor, useCountries, useList } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';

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
  const codeOf = (id: string) => cs.find((c) => c.id === id)?.code ?? id;
  return (
    <section>
      <h1>{t('programs.title')}</h1>
      <form onSubmit={submit} className="card">
        <h2>{t('programs.create')}</h2>
        <div className="grid">
          <Field id="p-code" label={t('programs.code')}>{(id) => <input id={id} dir="ltr" required pattern="[a-z0-9_]+" value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
          <Field id="p-en" label={t('programs.nameEn')}>{(id) => <TextInput id={id} required value={nameEn} onValueChange={setNameEn} />}</Field>
          <Field id="p-ar" label={t('programs.nameAr')}>{(id) => <TextInput id={id} required value={nameAr} onValueChange={setNameAr} />}</Field>
        </div>
        <button type="submit" className="primary" disabled={create.isPending}>{t('programs.createButton')}</button>
        {create.isError && <Notice kind="error">{t('common.error')}</Notice>}
      </form>
      {programs.isPending ? <p>{t('common.loading')}</p> : programs.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <table className="table">
          <thead><tr><th>{t('programs.code')}</th><th>{t('users.name')}</th><th>{t('programs.countries')}</th><th>{t('users.status')}</th><th>{t('programs.attach')}</th></tr></thead>
          <tbody>
            {programs.data.items.map((p) => (
              <tr key={p.id}>
                <td><Ltr>{p.code}</Ltr></td>
                <td dir="auto">{nameFor(p, i18n.language)}</td>
                <td>{p.countryIds?.length ? p.countryIds.map(codeOf).join(', ') : t('programs.none')}</td>
                <td>{p.active ? t('common.active') : t('common.inactive')}</td>
                <td>
                  <select aria-label={t('common.country')} value={attach[p.id] ?? cs[0]?.id ?? ''} onChange={(e) => setAttach({ ...attach, [p.id]: e.target.value })}>
                    {cs.map((c) => <option key={c.id} value={c.id}>{nameFor(c, i18n.language)}</option>)}
                  </select>{' '}
                  <button type="button" onClick={() => link.mutate({ id: p.id, countryId: attach[p.id] ?? cs[0]?.id ?? '' })}>{t('programs.attachButton')}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
