import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { roleName } from '../../i18n/role-name';
import { ROLES, type Role } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { nameFor, useCountries, useList, type CountryRow } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { TextInput } from '../../ui/inputs';
import { useMe } from '../auth/me';
import { accessGroups, dutyCountries, fromRoles, isCustomised, shownPermissions, type CountryAccess } from './access-model';
import { DevicesTab } from './DevicesTab';
import { canSeeDevices } from './devices-model';
import { DutiesWarning, EditUser } from './EditUser';
import { userErrorKey } from './errors';
import { isPolicyPassword, newTemporaryPassword } from './password';
import './users.css';

interface UserRow {
  id: string; email: string; nameEn: string; nameAr: string | null; locale: 'ar' | 'en'; deactivatedAt: string | null;
  roles?: Array<{ countryId: string; role: string }>;
  access?: CountryAccess[];
}

function Invite() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [locale, setLocale] = useState<'ar' | 'en'>('ar');
  const [sentTo, setSentTo] = useState(''); // the email field is cleared on success
  const m = useMutation({
    mutationFn: (to: string) => api<{ email?: string }>('/api/users', { json: { email: to, nameEn, locale, ...(nameAr.trim() ? { nameAr } : {}) } }),
    onSuccess: async (res, to) => {
      setSentTo(res.email ?? to);
      setEmail(''); setNameEn(''); setNameAr('');
      await qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(email); };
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
      {m.isSuccess && <Notice kind="ok">{t('users.inviteDone', { email: sentTo })}</Notice>}
      {m.isError && <Notice kind="error">{m.error instanceof ApiError && m.error.status === 409 ? t('users.exists') : t(userErrorKey(m.error))}</Notice>}
    </form>
  );
}

type Grant = { countryId: string; role: Role };
type CreateError = 'weak' | 'exists' | 'noRoles' | 'duties' | 'other';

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
  const [role, setRole] = useState<Role>(ROLES[0]);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [systemAdmin, setSystemAdmin] = useState(false);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<CreateError | null>(null);
  const [shown, setShown] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const cname = (id: string) => nameFor(countries.find((c) => c.id === id) ?? { nameAr: id, nameEn: id }, i18n.language);
  const chip = (g: { countryId: string; role: Role }) => {
    const [country, name] = [cname(g.countryId), roleName(t, g.role, cname(g.countryId))];
    return name.includes(country) ? name : `${country} · ${name}`;
  };

  // System Admin in one country is System Admin in all of them, so it counts next to a role in another one too.
  const adminRole = grants.filter((g) => g.role === 'system_admin').slice(0, 1).map((g) => g.role);
  const granted = systemAdmin ? [] : [...new Set(grants.map((g) => g.countryId))].map((c) => ({ countryId: c, ...fromRoles([...new Set([...grants.filter((g) => g.countryId === c).map((g) => g.role), ...adminRole])]) }));
  const duties = dutyCountries(granted, []).all;
  const addGrant = () => {
    const c = countryId || countries[0]?.id;
    if (!c || grants.some((g) => g.countryId === c && g.role === role)) return;
    setGrants([...grants, { countryId: c, role }]);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!systemAdmin && !grants.length) return setError('noRoles');
    if (duties.length && !confirmed) return setError('duties');
    if (!isPolicyPassword(password)) return setError('weak');
    setPending(true);
    try {
      await api('/api/users/create', {
        headers: { 'Idempotency-Key': globalThis.crypto.randomUUID() },
        json: { email, nameEn, locale, roles: systemAdmin ? [] : grants, ...(systemAdmin ? { systemAdmin: true } : {}), ...(duties.length ? { confirmDuties: true } : {}), temporaryPassword: password, ...(nameAr.trim() ? { nameAr } : {}) },
      });
      setShown({ email: email.trim().toLowerCase(), password });
      setCopied(false);
      setEmail(''); setNameEn(''); setNameAr(''); setGrants([]); setSystemAdmin(false); setConfirmed(false); setPassword('');
      await qc.invalidateQueries({ queryKey: ['users'] });
    } catch (x) {
      const body = x instanceof ApiError ? (x.body as { error?: string } | null) : null;
      setError(body?.error === 'duties_confirmation_required' ? 'duties' : x instanceof ApiError && x.status === 409 ? 'exists' : body?.error === 'weak_password' ? 'weak' : 'other');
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
            {chip(g)}{' '}
            <button type="button" aria-label={t('users.removeGrantAria', { role: roleName(t, g.role), country: cname(g.countryId) })}
              onClick={() => setGrants(grants.filter((x) => x !== g))}>{t('users.removeGrant')}</button>
          </li>
        ))}
      </ul>
      <div className="grid">
        <Field id="cr-country" label={t('common.country')}>
          {(id) => <select id={id} value={countryId} onChange={(e) => setCountryId(e.target.value)}>{countries.map((c) => <option key={c.id} value={c.id}>{nameFor(c, i18n.language)}</option>)}</select>}
        </Field>
        <Field id="cr-role" label={t('common.role')}>
          {(id) => <select id={id} value={role} onChange={(e) => setRole(e.target.value as Role)}>{ROLES.map((r) => <option key={r} value={r}>{roleName(t, r, countryId ? cname(countryId) : undefined)}</option>)}</select>}
        </Field>
      </div>
      <div className="us-actions"><button type="button" className="compact" onClick={() => { setConfirmed(false); addGrant(); }}>{t('users.addGrant')}</button></div>
      </div>
      )}
      {duties.length > 0 && <DutiesWarning id="cr-duties" countries={duties.map(cname)} confirm={{ checked: confirmed, onChange: setConfirmed }} />}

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
      {error === 'duties' && <Notice kind="error">{t('users.err.duties')}</Notice>}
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

/** The person's role and permissions, then the sign-in and deactivate actions; the reason is optional and recorded server-side when given. */
function Manage({ user, countries, onClose }: { user: UserRow; countries: CountryRow[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const cname = (id: string) => nameFor(countries.find((c) => c.id === id) ?? { nameAr: id, nameEn: id }, i18n.language);
  const base = `/api/users/${user.id}`;
  const [done, setDone] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  /** Where becoming System Admin combines duties (the server's answer), and whether the admin confirmed it. */
  const [adminDuties, setAdminDuties] = useState<string[]>([]);
  const [dutiesOk, setDutiesOk] = useState(false);
  const [confirmCred, setConfirmCred] = useState(false);
  /** The families this person is the case worker of (the server's answer to Deactivate), until the admin decides. */
  const [held, setHeld] = useState<{ count: number; countries: Array<{ countryId: string; families: number }> } | null>(null);
  // The question comes after a wait, in place of the button pressed: it takes the focus, so it is read out.
  const question = useRef<HTMLDivElement>(null);
  useEffect(() => { if (held) question.current?.focus(); }, [held]);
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
    run.mutate(fn);
  };
  const makeSystemAdmin = async () => {
    const r = await api<{ ok: true; added: number }>(`${base}/system-admin`, { json: { reason, ...(adminDuties.length ? { confirmDuties: true } : {}) } }).catch((e: unknown) => {
      // Their country role plus System Admin combines duties: ask again, with the warning and its box, instead of failing.
      const body = e instanceof ApiError ? (e.body as { error?: string; params?: { countryIds?: string[] } } | null) : null;
      if (body?.error !== 'duties_confirmation_required') throw e;
      setAdminDuties(body.params?.countryIds ?? countries.map((c) => c.id));
      setDutiesOk(false);
      setConfirmAdmin(true);
      return null;
    });
    if (!r) return '';
    setAdminDuties([]);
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
  const deactivate = async (confirmFamilies: boolean) => {
    try {
      await api(`${base}/deactivate`, { json: { reason, ...(confirmFamilies ? { confirmFamilies } : {}) } });
      return undefined;
    } catch (e) {
      // Their families would be left with nobody to follow them up: ask first, instead of failing.
      const body = e instanceof ApiError ? (e.body as { error?: string; params?: NonNullable<typeof held> } | null) : null;
      if (body?.error !== 'holds_families' || !body.params) throw e;
      setHeld(body.params);
      return '';
    }
  };
  return (
    <div className="manage">
      <EditUser user={user} countries={countries} reason={reason} onReason={setReason} onCancel={onClose} />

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
          {adminDuties.length > 0 && <DutiesWarning id={`admin-duties-${user.id}`} countries={adminDuties.map(cname)} confirm={{ checked: dutiesOk, onChange: setDutiesOk }} />}
          <div className="us-actions">
            <button type="button" className="primary" disabled={run.isPending || (adminDuties.length > 0 && !dutiesOk)} onClick={() => { setConfirmAdmin(false); guarded(makeSystemAdmin); }}>{t('users.makeSystemAdminYes')}</button>
            <button type="button" onClick={() => { setConfirmAdmin(false); setAdminDuties([]); }}>{t('common.cancel')}</button>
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

      {!user.deactivatedAt && !held && (
        <div className="us-actions"><button type="button" className="danger" disabled={run.isPending} onClick={() => guarded(() => deactivate(false))}>{t('users.deactivate')}</button></div>
      )}
      {!user.deactivatedAt && held && (
        <div ref={question} tabIndex={-1} role="group" aria-labelledby={`held-q-${user.id}`} className="us-confirm">
          <p id={`held-q-${user.id}`} className="us-hint">{t('users.holdsFamilies', { count: held.count })}</p>
          {held.countries.map((c) => <Link key={c.countryId} to={`/beneficiaries?country=${c.countryId}&worker=${user.id}`}>{t('users.reassignIn', { country: cname(c.countryId) })}</Link>)}
          <div className="us-actions">
            <button type="button" className="danger" disabled={run.isPending} onClick={() => { setHeld(null); guarded(() => deactivate(true)); }}>{t('users.deactivateAnyway')}</button>
            <button type="button" onClick={() => setHeld(null)}>{t('common.cancel')}</button>
          </div>
        </div>
      )}
      {run.isError && <Notice kind="error">{t(userErrorKey(run.error))}</Notice>}
      {done && !run.isError && <Notice kind="ok">{done}</Notice>}
    </div>
  );
}

/** The card above the list for one user: role, permissions and sign-in, and (for those who may) their phones. */
function UserPanel({ user, countries, onClose }: { user: UserRow; countries: CountryRow[]; onClose: () => void }) {
  const { t } = useTranslation();
  const devices = canSeeDevices(useMe().data);
  const [tab, setTab] = useState<'manage' | 'devices'>('manage');
  return (
    <section className="card emphasis us-panel" aria-label={user.email}>
      {devices && (
        <div role="tablist" className="tabs-pills" aria-label={user.email}>
          <button type="button" role="tab" aria-selected={tab === 'manage'} onClick={() => setTab('manage')}>{t('users.manageTab')}</button>
          <button type="button" role="tab" aria-selected={tab === 'devices'} onClick={() => setTab('devices')}>{t('users.devicesTab')}</button>
        </div>
      )}
      {devices && tab === 'devices' ? <DevicesTab userId={user.id} /> : <Manage user={user} countries={countries} onClose={onClose} />}
    </section>
  );
}

export function Users() {
  const { t, i18n } = useTranslation();
  const users = useList<UserRow>('users', '/api/users');
  const countries = useCountries();
  const [open, setOpen] = useState<string | null>(null);
  const cs = countries.data?.items ?? [];
  const editing = users.data?.items.find((u) => u.id === open);
  const cname = (id: string) => nameFor(cs.find((c) => c.id === id) ?? { nameAr: id, nameEn: id }, i18n.language);
  const join = (words: string[]) => words.join(i18n.language === 'ar' ? '، ' : ', ');
  const roleLine = (g: ReturnType<typeof accessGroups>[number]) => {
    const role = join(g.roles.map((r) => roleName(t, r, g.countryIds.length === 1 ? cname(g.countryIds[0]!) : undefined)));
    return isCustomised(g) ? t('users.roleCustomised', { role }) : role;
  };
  return (
    <section className="page">
      <PageHeader eyebrow={t('nav.admin')} title={t('users.title')} />
      <AddUser countries={cs} />
      {editing && cs.length > 0 && <UserPanel key={editing.id} user={editing} countries={cs} onClose={() => { document.getElementById(`us-open-${editing.id}`)?.focus(); setOpen(null); }} />}
      {users.isPending ? <p>{t('common.loading')}</p> : users.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <div className="card us-list">
          <TableWrap>
            <table className="table us-table">
              <thead><tr><th>{t('users.name')}</th><th>{t('common.role')}</th><th>{t('users.countries')}</th><th>{t('users.permissions')}</th><th>{t('users.status')}</th><th /></tr></thead>
              <tbody>
                {users.data.items.map((u) => {
                  const groups = accessGroups(u.access ?? []);
                  const held = shownPermissions([...new Set(groups.flatMap((g) => g.permissions))]);
                  return (
                    <tr key={u.id} aria-current={open === u.id ? 'true' : undefined}>
                      <td>
                        <span className="us-user-name" dir="auto">{nameFor(u, i18n.language)}</span>
                        <span className="us-user-email"><Ltr>{u.email}</Ltr></span>
                      </td>
                      <td>{groups.length ? groups.map((g) => <span key={g.countryIds[0]} className="us-line">{roleLine(g)}</span>) : t('users.noRoles')}</td>
                      <td>{groups.map((g) => <span key={g.countryIds[0]} className="us-line">{join(g.countryIds.map(cname))}</span>)}</td>
                      <td className="us-held">{join(held.map((p) => t(`users.perms.${p}.label`)))}</td>
                      <td><Badge tone={u.deactivatedAt ? 'neutral' : 'success'}>{u.deactivatedAt ? t('users.deactivated') : t('common.active')}</Badge></td>
                      <td className="us-manage-cell"><button id={`us-open-${u.id}`} type="button" className="compact" aria-expanded={open === u.id} onClick={() => setOpen(open === u.id ? null : u.id)}>{open === u.id ? t('users.close') : t('users.manage')}</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
    </section>
  );
}
