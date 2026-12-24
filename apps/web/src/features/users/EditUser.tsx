import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { roleName } from '../../i18n/role-name';
import { notGivableTo, ROLES, type PermissionName, type Role } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, type CountryRow } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { useMe } from '../auth/me';
import { accessOf, accessText, adminForm, current, dutyCountries, formOf, isCustomised, resetToRole, setRoles, setSame, toggle, toggleCountry, type CountryAccess } from './access-model';
import { userErrorKey } from './errors';

/** The mockup's order, with view next to edit; what only one role can hold comes last. */
export const ORDER: PermissionName[] = [
  'dashboard', 'intake', 'invitations', 'beneficiaries', 'records', 'records_edit', 'medical', 'approve_applications', 'assistance_log',
  'distributions_view', 'distributions', 'approve_overrides', 'locations', 'partners', 'programs_view', 'programs', 'messages', 'zakat_assessment', 'zakat_review',
  'export', 'audit', 'tags', 'form_editor', 'country_settings', 'country_lock', 'staff_accounts', 'document_types', 'zakat_settings', 'users', 'messaging_settings', 'consent_migration',
  'rates', 'ledger_record_spend', 'ledger_payout_revoke',
];

/** "This person could register, approve and pay a family alone." With `confirm`, a box the admin must tick; it is logged. */
export function DutiesWarning({ id, countries, confirm }: { id: string; countries: string[]; confirm?: { checked: boolean; onChange: (v: boolean) => void } | undefined }) {
  const { t, i18n } = useTranslation();
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(countries);
  return (
    <div className="tile tone-warn us-duties" role="alert">
      <p><strong>{t('users.dutiesWarning')}</strong> {t('users.dutiesWhere', { countries: list })}</p>
      {confirm && (
        <label className="us-check" htmlFor={id}>
          <input id={id} type="checkbox" checked={confirm.checked} onChange={(e) => confirm.onChange(e.target.checked)} />
          <span>{t('users.dutiesConfirm')}</span>
        </label>
      )}
    </div>
  );
}

/** Role, countries and permissions of one person (CountryAccess.dc.html, "Edit user"). */
export function EditUser({ user, countries, reason, onReason, onCancel }: {
  user: { id: string; email: string; nameEn: string; nameAr: string | null; access?: CountryAccess[] };
  countries: CountryRow[]; reason: string; onReason: (v: string) => void; onCancel: () => void;
}): ReactNode {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const own = useMe().data?.id === user.id;
  const had = user.access ?? [];
  const [f, setF] = useState(() => formOf(had));
  const [confirmed, setConfirmed] = useState(false);
  const [missing, setMissing] = useState<'needCountry' | 'needRole' | 'err.duties' | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  // The person changed since the form was filled (Make System Admin below, or another admin): show what they have now, so that
  // saving never brings the old access back. What was just saved from here is not news.
  const now = accessText(had);
  const seen = useRef(now);
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (seen.current === now) return;
    seen.current = now;
    const mine = sent.current === now;
    sent.current = null; // only the first change after a save can be that save
    if (mine) return;
    setF(formOf(had));
    setConfirmed(false);
    setMissing(null);
    setReloaded(true);
  }, [now, had]);

  const a = current(f);
  const admin = adminForm(f);
  const next = accessOf(f);
  const duties = dutyCountries(next, had);
  const name = (id: string) => nameFor(countries.find((c) => c.id === id) ?? { nameAr: id, nameEn: id }, i18n.language);
  /** The one country these roles are for, or undefined when they count in several. */
  const only = f.countries.length === 1 ? name(f.countries[0]!) : !f.same && f.at ? name(f.at) : undefined;
  const id = (s: string) => `eu-${s}-${user.id}`;
  const roleNames = (roles: readonly Role[]) => new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(roles.map((r) => t(`roles.${r}`)));

  const save = useMutation({
    mutationFn: () => {
      sent.current = accessText(next);
      return api(`/api/users/${user.id}/access`, { method: 'PUT', json: { access: next, opened: had, reason, ...(duties.fresh.length ? { confirmDuties: true } : {}) } });
    },
    onSuccess: async () => { setConfirmed(false); setReloaded(false); await qc.invalidateQueries({ queryKey: ['users'] }); },
    onError: async (e) => { sent.current = null; if (userErrorKey(e) === 'users.err.accessChanged') await qc.invalidateQueries({ queryKey: ['users'] }); },
  });
  const change = (to: typeof f) => { save.reset(); setReloaded(false); setMissing(null); setConfirmed(false); setF(to); };
  const roles = (list: Role[]) => change(setRoles(f, [...new Set(list)], countries.map((c) => c.id), had));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const lacks = !f.countries.length ? 'needCountry' : next.some((x) => !x.roles.length) ? 'needRole' : duties.fresh.length && !confirmed ? 'err.duties' : null;
    setMissing(lacks);
    if (!lacks) save.mutate();
  };

  return (
    <form className="us-edit" onSubmit={submit} noValidate aria-labelledby={id('title')}>
      <h2 id={id('title')} ref={heading} tabIndex={-1}>{t('users.editTitle')}</h2>
      {own && <Notice kind="error">{t('users.err.ownPermissions')}</Notice>}
      <fieldset className="us-fields" disabled={own}>
        <div className="grid">
          <Field id={id('name')} label={t('users.fullName')}>{(x) => <input id={x} readOnly dir="auto" value={nameFor(user, i18n.language)} />}</Field>
          <Field id={id('email')} label={t('users.workEmail')}>{(x) => <input id={x} readOnly dir="ltr" value={user.email} />}</Field>
        </div>

        <div role="group" aria-labelledby={id('countries')} className="us-block">
          <span id={id('countries')} className="label">{t('users.countriesFor')}<span className="required" aria-hidden="true" /></span>
          <div className="pill-choices">
            {countries.map((c) => (
              <button key={c.id} type="button" className="pill" aria-pressed={admin || f.countries.includes(c.id)} disabled={admin} onClick={() => change(toggleCountry(f, c.id))}>{name(c.id)}</button>
            ))}
          </div>
          {admin && <p className="us-hint">{t('users.allCountriesNote')}</p>}
        </div>

        {f.countries.length > 1 && (
          <label className="us-check">
            <input type="checkbox" checked={f.same} onChange={(e) => change(setSame(f, e.target.checked))} />
            <span>{t('users.sameEverywhere')}</span>
          </label>
        )}
        {!f.same && f.countries.length > 0 && (
          <div role="group" aria-label={t('users.showing')} className="segmented">
            {f.countries.map((c) => <button key={c} type="button" className="pill" aria-pressed={c === f.at} onClick={() => setF({ ...f, at: c })}>{name(c)}</button>)}
          </div>
        )}

        <div className="grid us-role-grid">
          {(a.roles.length ? a.roles : [null]).map((r, i) => (
            <div key={r ?? 'none'} className="us-role">
              <Field id={id(`role${i}`)} label={a.roles.length > 1 ? t('users.roleN', { n: i + 1 }) : t('common.role')} required={i === 0}>
                {(x, a11y) => (
                  <select id={x} {...a11y} value={r ?? ''} onChange={(e) => roles(a.roles.length ? a.roles.map((v, j) => (j === i ? (e.target.value as Role) : v)) : [e.target.value as Role])}>
                    {r === null && <option value="">{t('users.chooseRole')}</option>}
                    {ROLES.filter((v) => v === r || !a.roles.includes(v)).map((v) => <option key={v} value={v}>{roleName(t, v, only)}</option>)}
                  </select>
                )}
              </Field>
              {a.roles.length > 1 && <button type="button" className="us-quiet" aria-label={`${t('users.removeRole')}: ${roleName(t, r!, only)}`} onClick={() => roles(a.roles.filter((v) => v !== r))}>{t('users.removeRole')}</button>}
            </div>
          ))}
        </div>
        {a.roles.length > 0 && a.roles.length < ROLES.length && (
          <button type="button" className="us-quiet" onClick={() => roles([...a.roles, ROLES.filter((v) => v !== 'system_admin').find((v) => !a.roles.includes(v)) ?? 'system_admin'])}>{t('users.addRole')}</button>
        )}

        <div role="group" aria-labelledby={id('perms')} className="us-block">
          <div className="us-perms-head">
            <span id={id('perms')} className="label">{t('users.permissions')}</span>
            <span className="us-hint">{t(a.roles.length ? 'users.permsHelp' : 'users.chooseRoleFirst')}</span>
            {isCustomised(a) && (
              <>
                <Badge tone="warn">{t('users.customised')}</Badge>
                <button type="button" className="us-quiet" onClick={() => change(resetToRole(f))}>{t('users.reset')}</button>
              </>
            )}
          </div>
          {a.roles.length > 0 && (
            <div className="us-perms">
              {ORDER.map((p) => {
                const held = a.permissions.includes(p);
                const no = notGivableTo(a.roles, p);
                const note = no === null ? t(`users.perms.${p}.note`) : 'onlyRoles' in no ? t('users.onlyFor', { roles: roleNames(no.onlyRoles) }) : t('users.notFor', { role: t(`roles.${no.limitedRole}`) });
                return (
                  <label key={p} className="us-perm">
                    <input type="checkbox" checked={held} disabled={no !== null} aria-labelledby={id(`l-${p}`)} aria-describedby={id(`n-${p}`)} onChange={() => change(toggle(f, p))} />
                    <span>
                      <span id={id(`l-${p}`)} className="us-perm-name">{t(`users.perms.${p}.label`)}</span>
                      <span id={id(`n-${p}`)} className="us-perm-note">
                        {note}
                        {p === 'programs' && held && !admin && <strong className="us-perm-warn">{t('users.programsGlobal')}</strong>}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {duties.all.length > 0 && (
          <DutiesWarning id={id('duties')} countries={duties.all.map(name)} confirm={duties.fresh.length ? { checked: confirmed, onChange: (v) => { setConfirmed(v); setMissing(null); } } : undefined} />
        )}
      </fieldset>

      <Field id={id('reason')} label={t('common.reasonOptional')}>{(x) => <TextInput id={x} value={reason} onValueChange={onReason} />}</Field>
      <div className="us-actions">
        <button type="submit" className="primary" disabled={own || save.isPending}>{t('users.saveChanges')}</button>
        <button type="button" onClick={onCancel}>{t('common.cancel')}</button>
      </div>
      {reloaded && !save.isError && <Notice kind="ok">{t('users.reloaded')}</Notice>}
      {missing && <Notice kind="error">{t(`users.${missing}`)}</Notice>}
      {save.isError && <Notice kind="error">{t(userErrorKey(save.error))}</Notice>}
      {save.isSuccess && <Notice kind="ok">{t('users.saved')}</Notice>}
    </form>
  );
}
