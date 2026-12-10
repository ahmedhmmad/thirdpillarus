import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { nameFor, useCountries, type CountryRow } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import { countriesWith, useMe } from '../auth/me';

function Editor({ country }: { country: CountryRow }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: async (fn: () => Promise<{ unlocked?: boolean } | undefined>) => fn(),
    onSuccess: async (r) => {
      setMsg(r && 'unlocked' in r ? t(r.unlocked ? 'countries.unlocked' : 'countries.unlockPending') : null);
      await qc.invalidateQueries({ queryKey: ['countries'] });
    },
  });
  const guarded = (fn: () => Promise<{ unlocked?: boolean } | undefined>, needsReason = true) => {
    setMsg(null);
    if (needsReason && !reason.trim()) return setMissing(true);
    setMissing(false);
    m.mutate(fn);
  };
  const base = `/api/countries/${country.id}`;
  return (
    <div className="card manage">
      <Field id={`cr-${country.id}`} label={t('common.reason')}>{(id) => <TextInput id={id} value={reason} onValueChange={setReason} />}</Field>
      {missing && <Notice kind="error">{t('common.reasonRequired')}</Notice>}
      <div className="grid">
        <Field id={`ck-${country.id}`} label={t('countries.settingKey')}>{(id) => <input id={id} dir="ltr" value={key} onChange={(e) => setKey(e.target.value)} />}</Field>
        <Field id={`cv-${country.id}`} label={t('countries.settingValue')}>{(id) => <TextInput id={id} value={value} onValueChange={setValue} />}</Field>
      </div>
      <button type="button" disabled={!key.trim()} onClick={() => guarded(() => api(base + '/settings', { method: 'PATCH', json: { settings: { [key.trim()]: value }, reason } }))}>{t('countries.saveSetting')}</button>
      <p>
        {country.lockedAt
          ? <button type="button" onClick={() => guarded(() => api<{ unlocked: boolean }>(`${base}/unlock`, { method: 'POST', json: {} }), false)}>{t('countries.unlock')}</button>
          : <button type="button" className="danger" onClick={() => guarded(() => api(`${base}/lock`, { json: { reason } }))}>{t('countries.lock')}</button>}
      </p>
      {m.isError && <Notice kind="error">{t('common.error')}</Notice>}
      {msg && <Notice kind="ok">{msg}</Notice>}
    </div>
  );
}

export function Countries() {
  const { t, i18n } = useTranslation();
  const q = useCountries();
  const me = useMe().data;
  const [open, setOpen] = useState<string | null>(null);
  const editable = new Set(countriesWith(me, 'country_settings').map((c) => c.countryId));
  return (
    <section>
      <h1>{t('countries.title')}</h1>
      {q.isPending ? <p>{t('common.loading')}</p> : q.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <table className="table">
          <thead><tr><th>{t('countries.code')}</th><th>{t('countries.name')}</th><th>{t('countries.currency')}</th><th>{t('countries.timeZone')}</th><th>{t('countries.settings')}</th><th /></tr></thead>
          <tbody>
            {q.data.items.map((c) => (
              <tr key={c.id}>
                <td><Ltr>{c.code}</Ltr></td>
                <td>{nameFor(c, i18n.language)}{c.lockedAt ? ` (${t('common.locked')})` : ''}</td>
                <td><Ltr>{c.currency}</Ltr></td>
                <td><Ltr>{c.timeZone}</Ltr></td>
                <td>{Object.keys(c.settings).length ? <Ltr>{JSON.stringify(c.settings)}</Ltr> : t('countries.noSettings')}</td>
                <td>
                  {editable.has(c.id) && <button type="button" onClick={() => setOpen(open === c.id ? null : c.id)}>{t('countries.edit')}</button>}
                  {open === c.id && <Editor country={c} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
