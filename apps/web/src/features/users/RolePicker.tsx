import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Role } from '@bms/shared';
import type { CountryRow } from '../../api/hooks';
import { roleName } from '../../i18n/role-name';
import { Field } from '../../ui/Field';
import { useAccessWords } from './user-actions';

export type Grant = { countryId: string; role: Role };

/** The roles of a person who is being added: one chip per country and role, and the two lists that add another. */
export function RolePicker({ prefix, countries, roles, grants, onChange }: {
  prefix: string; countries: CountryRow[]; roles: readonly Role[]; grants: Grant[]; onChange: (grants: Grant[]) => void;
}) {
  const { t } = useTranslation();
  const [countryId, setCountryId] = useState(countries[0]?.id ?? '');
  const [role, setRole] = useState<Role>(roles[0]!);
  const { cname } = useAccessWords(countries);
  const chip = (g: Grant) => {
    const [country, name] = [cname(g.countryId), roleName(t, g.role, cname(g.countryId))];
    return name.includes(country) ? name : `${country} · ${name}`;
  };
  const add = () => {
    const c = countryId || countries[0]?.id;
    if (!c || grants.some((g) => g.countryId === c && g.role === role)) return;
    onChange([...grants, { countryId: c, role }]);
  };
  return (
    <div className="tile">
      <h3>{t('users.roles')}</h3>
      <ul className="chips">
        {grants.map((g) => (
          <li key={`${g.countryId}-${g.role}`} className="chip">
            {chip(g)}{' '}
            <button type="button" aria-label={t('users.removeGrantAria', { role: roleName(t, g.role), country: cname(g.countryId) })}
              onClick={() => onChange(grants.filter((x) => x !== g))}>{t('users.removeGrant')}</button>
          </li>
        ))}
      </ul>
      <div className="grid">
        <Field id={`${prefix}-country`} label={t('common.country')}>
          {(id) => <select id={id} value={countryId} onChange={(e) => setCountryId(e.target.value)}>{countries.map((c) => <option key={c.id} value={c.id}>{cname(c.id)}</option>)}</select>}
        </Field>
        <Field id={`${prefix}-role`} label={t('common.role')}>
          {(id) => <select id={id} value={role} onChange={(e) => setRole(e.target.value as Role)}>{roles.map((r) => <option key={r} value={r}>{roleName(t, r, countryId ? cname(countryId) : undefined)}</option>)}</select>}
        </Field>
      </div>
      <div className="us-actions"><button type="button" className="compact" onClick={add}>{t('users.addGrant')}</button></div>
    </div>
  );
}
