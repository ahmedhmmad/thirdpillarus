import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { PERMISSIONS, ROLES } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, useCountries, useList, type CountryRow } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';

interface UserRow {
  id: string; email: string; nameEn: string; nameAr: string | null; locale: 'ar' | 'en'; deactivatedAt: string | null;
  roles?: Array<{ countryId: string; role: string }>;
}

function Invite() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [locale, setLocale] = useState<'ar' | 'en'>('ar');
  const m = useMutation({
    mutationFn: () => api('/api/users', { json: { email, nameEn, locale, ...(nameAr.trim() ? { nameAr } : {}) } }),
    onSuccess: async () => {
      setEmail(''); setNameEn(''); setNameAr('');
      await qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <form onSubmit={submit} className="card">
      <h2>{t('users.invite')}</h2>
      <div className="grid">
        <Field id="inv-email" label={t('users.email')}>{(id) => <input id={id} type="email" dir="ltr" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field id="inv-en" label={t('users.nameEn')}>{(id) => <TextInput id={id} required value={nameEn} onValueChange={setNameEn} />}</Field>
        <Field id="inv-ar" label={t('users.nameAr')}>{(id) => <TextInput id={id} value={nameAr} onValueChange={setNameAr} />}</Field>
        <Field id="inv-lang" label={t('users.language')}>
          {(id) => (
            <select id={id} value={locale} onChange={(e) => setLocale(e.target.value as 'ar' | 'en')}>
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          )}
        </Field>
      </div>
      <button type="submit" className="primary" disabled={m.isPending}>{t('users.inviteButton')}</button>
      {m.isSuccess && <Notice kind="ok">{t('users.invited')}</Notice>}
      {m.isError && <Notice kind="error">{t('common.error')}</Notice>}
    </form>
  );
}

/** Role/override/deactivate actions for one user; every action needs a reason, recorded server-side. */
function Manage({ user, countries }: { user: UserRow; countries: CountryRow[] }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [countryId, setCountryId] = useState(countries[0]?.id ?? '');
  const [role, setRole] = useState<string>(ROLES[0]);
  const [ovCountry, setOvCountry] = useState(countries[0]?.id ?? '');
  const [permission, setPermission] = useState<string>(PERMISSIONS[0]);
  const [effect, setEffect] = useState<'grant' | 'revoke'>('grant');
  const [missing, setMissing] = useState(false);
  const [done, setDone] = useState(false);

  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: async () => {
      setDone(true);
      await qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const guarded = (fn: () => Promise<unknown>) => {
    setDone(false);
    if (!reason.trim()) return setMissing(true);
    setMissing(false);
    run.mutate(fn);
  };
  const base = `/api/users/${user.id}`;
  const cname = (id: string) => countries.find((c) => c.id === id)?.code ?? id;
  return (
    <div className="card manage">
      <Field id={`reason-${user.id}`} label={t('common.reason')}>
        {(id) => <TextInput id={id} value={reason} onValueChange={setReason} />}
      </Field>
      {missing && <Notice kind="error">{t('common.reasonRequired')}</Notice>}

      <ul className="chips">
        {(user.roles ?? []).map((r) => (
          <li key={`${r.countryId}-${r.role}`}>
            {cname(r.countryId)} · {t(`roles.${r.role}`)}{' '}
            <button type="button" aria-label={t('users.revokeAria', { role: t(`roles.${r.role}`), country: cname(r.countryId) })}
              onClick={() => guarded(() => api(`${base}/roles/${r.countryId}/${r.role}`, { method: 'DELETE', json: { reason } }))}>
              {t('users.revoke')}
            </button>
          </li>
        ))}
      </ul>

      <h3>{t('users.grantTitle')}</h3>
      <div className="grid">
        <Field id={`gc-${user.id}`} label={t('common.country')}>
          {(id) => <select id={id} value={countryId} onChange={(e) => setCountryId(e.target.value)}>{countries.map((c) => <option key={c.id} value={c.id}>{nameFor(c, i18n.language)}</option>)}</select>}
        </Field>
        <Field id={`gr-${user.id}`} label={t('common.role')}>
          {(id) => <select id={id} value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}</select>}
        </Field>
      </div>
      <button type="button" onClick={() => guarded(() => api(`${base}/roles`, { json: { countryId, role, reason } }))}>{t('users.grantButton')}</button>

      <h3>{t('users.overrideTitle')}</h3>
      <div className="grid">
        <Field id={`oc-${user.id}`} label={t('users.overrideCountry')}>
          {(id) => <select id={id} value={ovCountry} onChange={(e) => setOvCountry(e.target.value)}>{countries.map((c) => <option key={c.id} value={c.id}>{nameFor(c, i18n.language)}</option>)}</select>}
        </Field>
        <Field id={`op-${user.id}`} label={t('users.permission')}>
          {(id) => <select id={id} dir="ltr" value={permission} onChange={(e) => setPermission(e.target.value)}>{PERMISSIONS.map((p) => <option key={p} value={p}>{p}</option>)}</select>}
        </Field>
        <Field id={`oe-${user.id}`} label={t('users.effect')}>
          {(id) => (
            <select id={id} value={effect} onChange={(e) => setEffect(e.target.value as 'grant' | 'revoke')}>
              <option value="grant">{t('users.grant')}</option>
              <option value="revoke">{t('users.revokeEffect')}</option>
            </select>
          )}
        </Field>
      </div>
      <button type="button" onClick={() => guarded(() => api(`${base}/overrides`, { json: { countryId: ovCountry, permission, effect, reason } }))}>{t('users.overrideButton')}</button>

      {!user.deactivatedAt && (
        <p><button type="button" className="danger" onClick={() => guarded(() => api(`${base}/deactivate`, { json: { reason } }))}>{t('users.deactivate')}</button></p>
      )}
      {run.isError && <Notice kind="error">{t('common.error')}</Notice>}
      {done && !run.isError && <Notice kind="ok">{t('users.done')}</Notice>}
    </div>
  );
}

export function Users() {
  const { t, i18n } = useTranslation();
  const users = useList<UserRow>('users', '/api/users');
  const countries = useCountries();
  const [open, setOpen] = useState<string | null>(null);
  const cs = countries.data?.items ?? [];
  const code = (id: string) => cs.find((c) => c.id === id)?.code ?? '';
  return (
    <section>
      <h1>{t('users.title')}</h1>
      <Invite />
      {users.isPending ? <p>{t('common.loading')}</p> : users.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <table className="table">
          <thead><tr><th>{t('users.name')}</th><th>{t('users.email')}</th><th>{t('users.roles')}</th><th>{t('users.status')}</th><th /></tr></thead>
          <tbody>
            {users.data.items.map((u) => (
              <Fragment key={u.id}>
                <tr>
                  <td dir="auto">{i18n.language === 'ar' && u.nameAr ? u.nameAr : u.nameEn}</td>
                  <td><Ltr>{u.email}</Ltr></td>
                  <td>{u.roles?.length ? u.roles.map((r) => `${code(r.countryId)} ${t(`roles.${r.role}`)}`).join('، ') : t('users.noRoles')}</td>
                  <td>{u.deactivatedAt ? t('users.deactivated') : t('common.active')}</td>
                  <td><button type="button" onClick={() => setOpen(open === u.id ? null : u.id)}>{open === u.id ? t('users.close') : t('users.manage')}</button></td>
                </tr>
                {open === u.id && <tr><td colSpan={5}><Manage user={u} countries={cs} /></td></tr>}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
