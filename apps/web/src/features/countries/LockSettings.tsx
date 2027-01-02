import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import type { CountryRow } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { FieldSettings } from './FieldSettings';

/** The offline rules and the lock, which share one reason. `settings` and `lock`: what the person may do here; a Country Manager can hold the lock without the settings. */
export function LockSettings({ country, settings, lock }: { country: CountryRow; settings: boolean; lock: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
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
    <section className="card">
      <h2>{t(settings ? 'countries.one.offlineAndLock' : 'countries.one.lockOnly')}</h2>
      {(settings || !country.lockedAt) && <Field id={`cl-${country.id}`} label={t('common.reason')}>{(id) => <TextInput id={id} value={reason} onValueChange={setReason} />}</Field>}
      {missing && <Notice kind="error">{t('common.reasonRequired')}</Notice>}
      {settings && <FieldSettings code={country.code} settings={country.settings} pending={m.isPending}
        save={(patch) => guarded(() => api(`${base}/settings`, { method: 'PATCH', json: { settings: patch, reason } }))} />}
      {lock && <div>
        {country.lockedAt
          ? <button type="button" disabled={m.isPending} onClick={() => guarded(() => api<{ unlocked: boolean }>(`${base}/unlock`, { method: 'POST', json: {} }), false)}>{t('countries.unlock')}</button>
          : <button type="button" className="danger compact" disabled={m.isPending} onClick={() => guarded(() => api(`${base}/lock`, { json: { reason } }))}>{t('countries.lock')}</button>}
      </div>}
      {m.isError && <Notice kind="error">{apiErrorText(m.error, t)}</Notice>}
      {msg && <Notice kind="ok">{msg}</Notice>}
    </section>
  );
}
