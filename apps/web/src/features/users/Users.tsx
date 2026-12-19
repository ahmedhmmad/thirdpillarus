import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { PERMISSIONS, ROLES } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { nameFor, useCountries, useList, type CountryRow } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { TextInput } from '../../ui/inputs';
import { useMe } from '../auth/me';
import { DevicesTab } from './DevicesTab';
import { canSeeDevices } from './devices-model';
import { userErrorKey } from './errors';
import { isPolicyPassword, newTemporaryPassword } from './password';
import './users.css';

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
      <div className="us-actions">
        <button type="submit" className="primary" disabled={m.isPending}>{t('users.inviteButton')}</button>
      </div>
      {m.isSuccess && <Notice kind="ok">{t('users.invited')}</Notice>}
      {m.isError && <Notice kind="error">{t('common.error')}</Notice>}
    </form>
  );
}

type Grant = { countryId: string; role: string };
type CreateError = 'weak' | 'exists' | 'noRoles' | 'other';

/**
 * Direct creation with a temporary password. The password lives only in this component's state: it is not put in the
 * query or mutation cache or in storage, and it is cleared once the form is sent. After success it is shown once.
 */
function CreateUser({ countries }: { countries: CountryRow[] }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [locale, setLocale] = useState<'ar' | 'en'>('ar');
  const [countryId, setCountryId] = useState(countries[0]?.id ?? '');
  const [role, setRole] = useState<string>(ROLES[0]);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [systemAdmin, setSystemAdmin] = useState(false);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<CreateError | null>(null);
  const [shown, setShown] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const cname = (id: string) => nameFor(countries.find((c) => c.id === id) ?? { nameAr: id, nameEn: id }, i18n.language);

  const addGrant = () => {
    const c = countryId || countries[0]?.id;
    if (!c || grants.some((g) => g.countryId === c && g.role === role)) return;
    setGrants([...grants, { countryId: c, role }]);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!systemAdmin && !grants.length) return setError('noRoles');
    if (!isPolicyPassword(password)) return setError('weak');
    setPending(true);
    try {
      await api('/api/users/create', {
        headers: { 'Idempotency-Key': globalThis.crypto.randomUUID() },
        json: { email, nameEn, locale, roles: systemAdmin ? [] : grants, ...(systemAdmin ? { systemAdmin: true } : {}), temporaryPassword: password, ...(nameAr.trim() ? { nameAr } : {}) },
      });
      setShown({ email: email.trim().toLowerCase(), password });
      setCopied(false);
      setEmail(''); setNameEn(''); setNameAr(''); setGrants([]); setSystemAdmin(false); setPassword('');
      await qc.invalidateQueries({ queryKey: ['users'] });
    } catch (x) {
      const body = x instanceof ApiError ? (x.body as { error?: string } | null) : null;
      setError(x instanceof ApiError && x.status === 409 ? 'exists' : body?.error === 'weak_password' ? 'weak' : 'other');
    } finally {
      setPending(false);
    }
  };
  const copy = async () => {
    if (!shown) return;
    await navigator.clipboard.writeText(shown.password);
    setCopied(true);
  };

  if (shown) {
    return (
      <div className="card emphasis" role="region" aria-labelledby="created-title">
        <h2 id="created-title">{t('users.created')}</h2>
        <p className="us-created-email"><Ltr>{shown.email}</Ltr></p>
        <Field id="created-pw" label={t('users.passwordOnce')}>
          {(id) => <input id={id} className="us-password" readOnly dir="ltr" value={shown.password} onFocus={(e) => e.currentTarget.select()} autoComplete="off" spellCheck={false} />}
        </Field>
        <div className="us-actions">
          <button type="button" onClick={() => void copy()}>{copied ? t('users.copied') : t('users.copy')}</button>
          <button type="button" className="primary" onClick={() => setShown(null)}>{t('users.hidePassword')}</button>
        </div>
        <Notice kind="ok">{t('users.mustChange')}</Notice>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="card" autoComplete="off">
      <h2>{t('users.createTitle')}</h2>
      <div className="grid">
        <Field id="cr-email" label={t('users.email')}>{(id) => <input id={id} type="email" dir="ltr" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field id="cr-en" label={t('users.nameEn')}>{(id) => <TextInput id={id} required value={nameEn} onValueChange={setNameEn} />}</Field>
        <Field id="cr-ar" label={t('users.nameAr')}>{(id) => <TextInput id={id} value={nameAr} onValueChange={setNameAr} />}</Field>
        <Field id="cr-lang" label={t('users.language')}>
          {(id) => (
            <select id={id} value={locale} onChange={(e) => setLocale(e.target.value as 'ar' | 'en')}>
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          )}
        </Field>
      </div>

      <div className="us-admin-all">
        <label className="us-check">
          <input type="checkbox" checked={systemAdmin} onChange={(e) => setSystemAdmin(e.target.checked)} aria-describedby="cr-admin-hint" />
          <span>{t('users.systemAdminAll')}</span>
        </label>
        <p id="cr-admin-hint" className="us-hint">{t('users.systemAdminAllHint')}</p>
      </div>

      {!systemAdmin && (
      <div className="tile">
      <h3>{t('users.roles')}</h3>
      <ul className="chips">
        {grants.map((g) => (
          <li key={`${g.countryId}-${g.role}`} className="chip">
            {cname(g.countryId)} · {t(`roles.${g.role}`)}{' '}
            <button type="button" aria-label={t('users.removeGrantAria', { role: t(`roles.${g.role}`), country: cname(g.countryId) })}
              onClick={() => setGrants(grants.filter((x) => x !== g))}>{t('users.removeGrant')}</button>
          </li>
        ))}
      </ul>
      <div className="grid">
        <Field id="cr-country" label={t('common.country')}>
          {(id) => <select id={id} value={countryId} onChange={(e) => setCountryId(e.target.value)}>{countries.map((c) => <option key={c.id} value={c.id}>{nameFor(c, i18n.language)}</option>)}</select>}
        </Field>
        <Field id="cr-role" label={t('common.role')}>
          {(id) => <select id={id} value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}</select>}
        </Field>
      </div>
      <div className="us-actions"><button type="button" className="compact" onClick={addGrant}>{t('users.addGrant')}</button></div>
      </div>
      )}

      <div className="grid">
        <Field id="cr-pw" label={t('users.tempPassword')}>
          {(id) => <input id={id} type="text" dir="ltr" required autoComplete="off" spellCheck={false} value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="cr-pw-hint" />}
        </Field>
      </div>
      <p id="cr-pw-hint" className="us-hint">{t('users.passwordPolicy')}</p>
      <div className="us-actions">
        <button type="button" onClick={() => setPassword(newTemporaryPassword())}>{t('users.generate')}</button>
        <button type="submit" className="primary" disabled={pending}>{t('users.createButton')}</button>
      </div>
      {error === 'noRoles' && <Notice kind="error">{t('users.needGrant')}</Notice>}
      {error === 'weak' && <Notice kind="error">{t('users.weakPassword')}</Notice>}
      {error === 'exists' && <Notice kind="error">{t('users.exists')}</Notice>}
      {error === 'other' && <Notice kind="error">{t('common.error')}</Notice>}
    </form>
  );
}

/** Invite by email, or create directly with a temporary password. */
function AddUser({ countries }: { countries: CountryRow[] }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'invite' | 'create'>('invite');
  return (
    <div className="us-add">
      <div role="tablist" className="tabs-pills" aria-label={t('users.addUser')}>
        <button type="button" role="tab" aria-selected={mode === 'invite'} onClick={() => setMode('invite')}>{t('users.inviteTab')}</button>
        <button type="button" role="tab" aria-selected={mode === 'create'} onClick={() => setMode('create')}>{t('users.createTab')}</button>
      </div>
      {mode === 'invite' ? <Invite /> : <CreateUser countries={countries} />}
    </div>
  );
}

/** Role/override/deactivate actions for one user; every action needs a reason, recorded server-side. */
function Manage({ user, countries }: { user: UserRow; countries: CountryRow[] }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const base = `/api/users/${user.id}`;
  const [countryId, setCountryId] = useState(countries[0]?.id ?? '');
  const [role, setRole] = useState<string>(ROLES[0]);
  const [ovCountry, setOvCountry] = useState(countries[0]?.id ?? '');
  const [permission, setPermission] = useState<string>(PERMISSIONS[0]);
  const [effect, setEffect] = useState<'grant' | 'revoke'>('grant');
  const [missing, setMissing] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  const [confirmCred, setConfirmCred] = useState(false);
  // Whether the person has not signed in yet decides Resend invite or Reset password. Not for a user without a native sign-in.
  const status = useQuery({ queryKey: ['users', user.id, 'sign-in-status'], queryFn: () => api<{ applicable: boolean; firstSignInPending: boolean }>(`${base}/sign-in-status`) });
  const pending = status.data?.applicable ? status.data.firstSignInPending : null;

  /** Each action may return its own success text; otherwise "Saved." */
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: async (msg) => {
      setDone(typeof msg === 'string' ? msg : t('users.done'));
      await qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const guarded = (fn: () => Promise<unknown>) => {
    setDone(null);
    if (!reason.trim()) return setMissing(true);
    setMissing(false);
    run.mutate(fn);
  };
  const makeSystemAdmin = async () => {
    const r = await api<{ ok: true; added: number }>(`${base}/system-admin`, { json: { reason } });
    return t('users.systemAdminAdded', { count: r.added });
  };
  const credential = async () => {
    await api(`${base}/${pending ? 'resend-invite' : 'reset-password'}`, { headers: { 'Idempotency-Key': globalThis.crypto.randomUUID() }, json: { reason } });
    await qc.invalidateQueries({ queryKey: ['users', user.id, 'sign-in-status'] });
    return t(pending ? 'users.resendInviteDone' : 'users.resetPasswordDone', { email: user.email });
  };
  const resetMfa = async () => {
    await api(`${base}/mfa-reset`, { json: { reason } });
    return t('users.resetMfaDone');
  };
  const cname = (id: string) => countries.find((c) => c.id === id)?.code ?? id;
  return (
    <div className="card manage">
      <Field id={`reason-${user.id}`} label={t('common.reason')}>
        {(id) => <TextInput id={id} value={reason} onValueChange={setReason} />}
      </Field>
      {missing && <Notice kind="error">{t('common.reasonRequired')}</Notice>}

      <ul className="chips">
        {(user.roles ?? []).map((r) => (
          <li key={`${r.countryId}-${r.role}`} className="chip">
            {cname(r.countryId)} · {t(`roles.${r.role}`)}{' '}
            <button type="button" aria-label={t('users.revokeAria', { role: t(`roles.${r.role}`), country: cname(r.countryId) })}
              onClick={() => guarded(() => api(`${base}/roles/${r.countryId}/${r.role}`, { method: 'DELETE', json: { reason } }))}>
              {t('users.revoke')}
            </button>
          </li>
        ))}
      </ul>

      <div className="tile">
      <h3>{t('users.grantTitle')}</h3>
      <div className="grid">
        <Field id={`gc-${user.id}`} label={t('common.country')}>
          {(id) => <select id={id} value={countryId} onChange={(e) => setCountryId(e.target.value)}>{countries.map((c) => <option key={c.id} value={c.id}>{nameFor(c, i18n.language)}</option>)}</select>}
        </Field>
        <Field id={`gr-${user.id}`} label={t('common.role')}>
          {(id) => <select id={id} value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}</select>}
        </Field>
      </div>
      <div className="us-actions"><button type="button" onClick={() => guarded(() => api(`${base}/roles`, { json: { countryId, role, reason } }))}>{t('users.grantButton')}</button></div>
      </div>

      <div className="tile">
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
      <div className="us-actions"><button type="button" onClick={() => guarded(() => api(`${base}/overrides`, { json: { countryId: ovCountry, permission, effect, reason } }))}>{t('users.overrideButton')}</button></div>
      </div>

      <div className="tile">
      <h3>{t('users.accessTitle')}</h3>
      <div className="us-actions">
        {pending !== null && !user.deactivatedAt && !confirmCred && (
          <button type="button" disabled={run.isPending} onClick={() => { setDone(null); setConfirmReset(false); setConfirmAdmin(false); setConfirmCred(true); }}>
            {t(pending ? 'users.resendInvite' : 'users.resetPassword')}
          </button>
        )}
        {!confirmAdmin && <button type="button" disabled={run.isPending} onClick={() => { setDone(null); setConfirmReset(false); setConfirmCred(false); setConfirmAdmin(true); }}>{t('users.makeSystemAdmin')}</button>}
        {!confirmReset && <button type="button" disabled={run.isPending} onClick={() => { setDone(null); setConfirmAdmin(false); setConfirmCred(false); setConfirmReset(true); }}>{t('users.resetMfa')}</button>}
      </div>
      {confirmCred && pending !== null && (
        <div role="group" aria-labelledby={`cred-q-${user.id}`} className="us-confirm">
          <p id={`cred-q-${user.id}`} className="us-hint">{t(pending ? 'users.resendInviteConfirm' : 'users.resetPasswordConfirm', { email: user.email })}</p>
          <div className="us-actions">
            <button type="button" className="primary" disabled={run.isPending} onClick={() => { setConfirmCred(false); guarded(credential); }}>{t(pending ? 'users.resendInviteYes' : 'users.resetPasswordYes')}</button>
            <button type="button" onClick={() => setConfirmCred(false)}>{t('common.cancel')}</button>
          </div>
        </div>
      )}
      {confirmAdmin && (
        <div role="group" aria-labelledby={`admin-q-${user.id}`} className="us-confirm">
          <p id={`admin-q-${user.id}`} className="us-hint">{t('users.makeSystemAdminConfirm', { email: user.email })}</p>
          <div className="us-actions">
            <button type="button" className="primary" disabled={run.isPending} onClick={() => { setConfirmAdmin(false); guarded(makeSystemAdmin); }}>{t('users.makeSystemAdminYes')}</button>
            <button type="button" onClick={() => setConfirmAdmin(false)}>{t('common.cancel')}</button>
          </div>
        </div>
      )}
      {confirmReset && (
        <div role="group" aria-labelledby={`reset-q-${user.id}`} className="us-confirm">
          <p id={`reset-q-${user.id}`} className="us-hint">{t('users.resetMfaConfirm', { email: user.email })}</p>
          <div className="us-actions">
            <button type="button" className="danger" disabled={run.isPending} onClick={() => { setConfirmReset(false); guarded(resetMfa); }}>{t('users.resetMfaYes')}</button>
            <button type="button" onClick={() => setConfirmReset(false)}>{t('common.cancel')}</button>
          </div>
        </div>
      )}
      </div>

      {!user.deactivatedAt && (
        <div className="us-actions"><button type="button" className="danger" onClick={() => guarded(() => api(`${base}/deactivate`, { json: { reason } }))}>{t('users.deactivate')}</button></div>
      )}
      {run.isError && <Notice kind="error">{t(userErrorKey(run.error))}</Notice>}
      {done && !run.isError && <Notice kind="ok">{done}</Notice>}
    </div>
  );
}

/** The expanded row: role and access actions, and (for those who may) the user's phones. */
function UserPanel({ user, countries }: { user: UserRow; countries: CountryRow[] }) {
  const { t } = useTranslation();
  const devices = canSeeDevices(useMe().data);
  const [tab, setTab] = useState<'manage' | 'devices'>('manage');
  return (
    <>
      {devices && (
        <div role="tablist" className="tabs-pills" aria-label={user.email}>
          <button type="button" role="tab" aria-selected={tab === 'manage'} onClick={() => setTab('manage')}>{t('users.manageTab')}</button>
          <button type="button" role="tab" aria-selected={tab === 'devices'} onClick={() => setTab('devices')}>{t('users.devicesTab')}</button>
        </div>
      )}
      {devices && tab === 'devices' ? <DevicesTab userId={user.id} /> : <Manage user={user} countries={countries} />}
    </>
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
    <section className="page">
      <PageHeader eyebrow={t('nav.admin')} title={t('users.title')} />
      <AddUser countries={cs} />
      {users.isPending ? <p>{t('common.loading')}</p> : users.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <div className="card us-list">
          <TableWrap>
            <table className="table us-table">
              <thead><tr><th>{t('users.name')}</th><th>{t('users.roles')}</th><th>{t('users.status')}</th><th /></tr></thead>
              <tbody>
                {users.data.items.map((u) => (
                  <Fragment key={u.id}>
                    <tr>
                      <td>
                        <span className="us-user-name" dir="auto">{i18n.language === 'ar' && u.nameAr ? u.nameAr : u.nameEn}</span>
                        <span className="us-user-email"><Ltr>{u.email}</Ltr></span>
                      </td>
                      <td>
                        {u.roles?.length ? (
                          <span className="us-roles">
                            {u.roles.map((r) => <Badge key={`${r.countryId}-${r.role}`} tone="info">{code(r.countryId)} {t(`roles.${r.role}`)}</Badge>)}
                          </span>
                        ) : t('users.noRoles')}
                      </td>
                      <td><Badge tone={u.deactivatedAt ? 'neutral' : 'success'}>{u.deactivatedAt ? t('users.deactivated') : t('common.active')}</Badge></td>
                      <td className="us-manage-cell"><button type="button" className="compact" onClick={() => setOpen(open === u.id ? null : u.id)}>{open === u.id ? t('users.close') : t('users.manage')}</button></td>
                    </tr>
                    {open === u.id && <tr><td colSpan={4}><UserPanel user={u} countries={cs} /></td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
    </section>
  );
}
