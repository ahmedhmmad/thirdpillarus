import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { nameFor, useCountries } from '../../api/hooks';
import { LANG_KEY, switchLanguage } from '../../i18n';
import type { Lang } from '../../i18n/format';
import { roleName } from '../../i18n/role-name';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { useMe, type Me } from '../auth/me';
import { userErrorKey } from '../users/errors';
import './account.css';

/** A refusal in words: a rejected body is "not accepted"; the rest follow the users page's codes. */
const errorKey = (e: unknown): string =>
  e instanceof ApiError && e.status === 422 ? 'settings.profile.err.invalid' : userErrorKey(e);

/**
 * Your name and language, the sign-in email (read-only) and your roles (read-only). Save sends only the fields that
 * changed. The language applies at once (UI and localStorage) and is saved to the account on its own; if the account
 * refuses, it is set back.
 */
export function ProfileTab() {
  const { i18n } = useTranslation();
  const qc = useQueryClient();
  const me = useMe().data;
  const countries = useCountries().data?.items;
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  if (!me) return null;
  return <ProfileForm key={me.id} me={me} lang={lang} countries={countries} setLang={async (next) => { localStorage.setItem(LANG_KEY, next); await switchLanguage(i18n, next); }} onSaved={(m) => qc.setQueryData(['me'], m)} />;
}

type Countries = NonNullable<ReturnType<typeof useCountries>['data']>['items'];

function ProfileForm({ me, lang, countries, setLang, onSaved }: {
  me: Me; lang: Lang; countries: Countries | undefined; setLang: (l: Lang) => Promise<void>; onSaved: (m: Me) => void;
}) {
  const { t } = useTranslation();
  const [nameEn, setNameEn] = useState(me.name_en);
  const [nameAr, setNameAr] = useState(me.name_ar ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [nameErr, setNameErr] = useState<string | undefined>();

  const enChanged = nameEn.trim() !== me.name_en;
  const arChanged = nameAr.trim() !== (me.name_ar ?? '');
  const dirty = enChanged || arChanged;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setOk(null); setError(null); setNameErr(undefined);
    if (!nameEn.trim()) return setNameErr('settings.profile.err.nameRequired');
    const body: { nameEn?: string; nameAr?: string | null } = {};
    if (enChanged) body.nameEn = nameEn.trim();
    if (arChanged) body.nameAr = nameAr.trim() === '' ? null : nameAr.trim();
    setBusy(true);
    try {
      const updated = await api<Me>('/api/me', { method: 'PATCH', json: body });
      onSaved(updated);
      setNameEn(updated.name_en); setNameAr(updated.name_ar ?? '');
      setOk('settings.profile.saved');
    } catch (err) {
      setError(errorKey(err));
    } finally {
      setBusy(false);
    }
  };

  const chooseLang = async (next: Lang) => {
    if (next === lang) return;
    setOk(null); setError(null);
    await setLang(next); // at once: the screen and localStorage change before the account answers
    try {
      onSaved(await api<Me>('/api/me', { method: 'PATCH', json: { locale: next } }));
      setOk('settings.profile.languageSaved');
    } catch {
      await setLang(lang);
      setError('settings.profile.err.languageFailed');
    }
  };

  return (
    <>
      <form className="card st-section st-form" onSubmit={(e) => void save(e)} noValidate>
        {ok && <Notice kind="ok">{t(ok)}</Notice>}
        {error && <Notice kind="error">{t(error)}</Notice>}
        <Field id="pf-name-en" label={t('settings.profile.nameEn')} required error={nameErr ? t(nameErr) : undefined}>
          {(id, a11y) => <input id={id} maxLength={200} dir="auto" value={nameEn} onChange={(e) => setNameEn(e.target.value)} {...a11y} />}
        </Field>
        <Field id="pf-name-ar" label={t('settings.profile.nameAr')}>
          {(id) => <input id={id} maxLength={200} dir="auto" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />}
        </Field>
        <Field id="pf-email" label={t('settings.profile.email')}>
          {(id) => <input id={id} type="email" dir="ltr" readOnly value={me.email} aria-describedby="pf-email-hint" />}
        </Field>
        <p id="pf-email-hint" className="ac-text">{t('settings.profile.emailHint')}</p>
        <div className="ac-actions">
          <button type="submit" className="primary" disabled={busy || !dirty}>{t('common.save')}</button>
        </div>
      </form>

      <section className="card st-section">
        <Field id="pf-lang" label={t('settings.profile.language')}>
          {(id) => (
            <select id={id} value={lang} onChange={(e) => void chooseLang(e.target.value as Lang)} aria-describedby="pf-lang-hint">
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          )}
        </Field>
        <p id="pf-lang-hint" className="ac-text">{t('settings.profile.languageHint')}</p>
      </section>

      <section className="card st-section" aria-labelledby="pf-roles">
        <h2 id="pf-roles">{t('settings.profile.rolesTitle')}</h2>
        <p className="ac-text">{t('settings.profile.rolesHint')}</p>
        {me.countries.length === 0 ? <p className="ac-text">{t('settings.profile.noRoles')}</p> : (
          <ul className="st-roles">
            {me.countries.map((c) => {
              const row = countries?.find((x) => x.id === c.countryId);
              const country = row ? nameFor(row, lang) : c.code;
              return (
                <li key={c.countryId}>
                  <span className="st-country" dir="auto">{country}</span>
                  {c.roles.map((r) => <Badge key={r} tone="tag">{roleName(t, r, country)}</Badge>)}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
