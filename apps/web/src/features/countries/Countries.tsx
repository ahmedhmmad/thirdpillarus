import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries, type CountryRow } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TextInput } from '../../ui/inputs';
import { countriesWith, useMe } from '../auth/me';
import { AlertSettings } from './AlertSettings';
import { CountryMessagingSettings } from './CountryMessagingSettings';
import './countries.css';
import { FieldSettings } from './FieldSettings';
import { RetentionSettings } from './RetentionSettings';

/** `settings` and `lock`: what the person may do here; a Country Manager can hold the lock without the settings. */
function Editor({ country, settings, lock }: { country: CountryRow; settings: boolean; lock: boolean }) {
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
      setMsg(r && 'unlocked' in r ? t('countries.unlocked') : null);
      // `me` too: locking a country takes it out of what a Country Manager can open, and unlocking brings it back.
      await Promise.all([qc.invalidateQueries({ queryKey: ['countries'] }), qc.invalidateQueries({ queryKey: ['me'] })]);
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
    <div className="tile ct-editor">
      {(settings || !country.lockedAt) && <Field id={`cr-${country.id}`} label={t('common.reason')}>{(id) => <TextInput id={id} value={reason} onValueChange={setReason} />}</Field>}
      {missing && <Notice kind="error">{t('common.reasonRequired')}</Notice>}
      {settings && <><FieldSettings code={country.code} settings={country.settings} pending={m.isPending}
        save={(settings) => guarded(() => api(base + '/settings', { method: 'PATCH', json: { settings, reason } }))} />
      <div className="grid">
        <Field id={`ck-${country.id}`} label={t('countries.settingKey')}>{(id) => <input id={id} dir="ltr" value={key} onChange={(e) => setKey(e.target.value)} />}</Field>
        <Field id={`cv-${country.id}`} label={t('countries.settingValue')}>{(id) => <TextInput id={id} value={value} onValueChange={setValue} />}</Field>
      </div>
      <button type="button" className="neutral compact" disabled={!key.trim()} onClick={() => guarded(() => api(base + '/settings', { method: 'PATCH', json: { settings: { [key.trim()]: value }, reason } }))}>{t('countries.saveSetting')}</button></>}
      {lock && <p>
        {country.lockedAt
          ? <button type="button" onClick={() => guarded(() => api<{ unlocked: boolean }>(`${base}/unlock`, { method: 'POST', json: {} }), false)}>{t('countries.unlock')}</button>
          : <button type="button" className="danger compact" onClick={() => guarded(() => api(`${base}/lock`, { json: { reason } }))}>{t('countries.lock')}</button>}
      </p>}
      {m.isError && <Notice kind="error">{apiErrorText(m.error, t)}</Notice>}
      {msg && <Notice kind="ok">{msg}</Notice>}
      {settings && <CountryMessagingSettings country={country} />}
      {settings && <AlertSettings country={country} />}
      {settings && <RetentionSettings country={country} />}
    </div>
  );
}

export function Countries() {
  const { t, i18n } = useTranslation();
  const q = useCountries();
  const me = useMe().data;
  const [open, setOpen] = useState<string | null>(null);
  const editable = new Set(countriesWith(me, 'country_settings').map((c) => c.countryId));
  const lockable = new Set([...countriesWith(me, 'country_lock').map((c) => c.countryId), ...(me?.lockedCountries ?? [])]);
  return (
    <section>
      <PageHeader eyebrow={t('nav.admin')} title={t('countries.title')} />
      {q.isPending ? <p>{t('common.loading')}</p> : q.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <div className="ct-grid">
          {q.data.items.map((c) => {
            const entries = Object.entries(c.settings);
            return (
              <article key={c.id} className="card ct-card">
                <div className="ct-head">
                  <h2>{nameFor(c, i18n.language)}</h2>
                  {c.lockedAt && <Badge tone="neutral">{t('common.locked')}</Badge>}
                </div>
                <dl className="ct-pairs">
                  <div><dt>{t('countries.code')}</dt><dd><Ltr>{c.code}</Ltr></dd></div>
                  <div><dt>{t('countries.currency')}</dt><dd><Ltr>{c.currency}</Ltr></dd></div>
                  <div><dt>{t('countries.phoneCode')}</dt><dd><Ltr>{c.phoneCode}</Ltr></dd></div>
                  <div><dt>{t('countries.timeZone')}</dt><dd><Ltr>{c.timeZone}</Ltr></dd></div>
                  <div className="ct-wide">
                    <dt>{t('countries.settings')}</dt>
                    <dd className="ct-settings">
                      {entries.length
                        ? entries.map(([k, v]) => <Badge key={k} tone="info"><Ltr>{k}: {JSON.stringify(v)}</Ltr></Badge>)
                        : <Badge tone="muted">{t('countries.noSettings')}</Badge>}
                    </dd>
                  </div>
                </dl>
                {(editable.has(c.id) || lockable.has(c.id)) && (
                  <div className="ct-actions">
                    <button type="button" className="neutral compact" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>{t(editable.has(c.id) ? 'countries.edit' : 'countries.lockActions')}</button>
                  </div>
                )}
                {open === c.id && <Editor country={c} settings={editable.has(c.id)} lock={lockable.has(c.id)} />}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
