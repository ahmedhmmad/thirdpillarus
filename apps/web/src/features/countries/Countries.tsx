import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { countryForms } from '@bms/shared';
import { nameFor, useCountries, type CountryRow } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { countriesWith, useMe } from '../auth/me';
import { AddCountry } from './AddCountry';
import { AlertSettings } from './AlertSettings';
import './countries.css';
import { CountryMessagingSettings } from './CountryMessagingSettings';
import { CountryFacts, GeneralSettings } from './GeneralSettings';
import { LockSettings } from './LockSettings';
import { RetentionSettings } from './RetentionSettings';

/** Loaded when its section is opened, as its own page is: most visits here never need it. */
const FormFields = lazy(() => import('../form-settings/FormSettings').then((m) => ({ default: m.FormFields })));

type Section = 'general' | 'form' | 'messages' | 'safety';

/** Country settings (CountrySettings.dc.html): a country, then its sections. What the mockup has no place for is in "Messages and cards" and "Security and data". */
export function Countries() {
  const { t, i18n } = useTranslation();
  const q = useCountries();
  const ws = useWorkspace().value;
  const [sp, setSp] = useSearchParams();
  const mayAdd = countriesWith(useMe().data, 'country_settings').length > 0;
  const [adding, setAdding] = useState(false);
  const items = q.data?.items ?? [];
  const country = items.find((c) => c.id === sp.get('in')) ?? items.find((c) => c.id === ws) ?? items[0];
  return (
    <section className="page">
      <PageHeader eyebrow={t('nav.admin')} title={t('countries.title')} subtitle={t('countries.intro')}
        actions={mayAdd && !adding && <button type="button" onClick={() => setAdding(true)}>{t('countries.add.open')}</button>} />
      {adding && <AddCountry onCancel={() => setAdding(false)} onDone={(id) => { setAdding(false); setSp({ in: id }, { replace: true }); }} />}
      {q.isPending ? <p>{t('common.loading')}</p> : !q.data ? <Notice kind="error">{t('common.error')}</Notice> : (
        <>
          {items.length > 1 && (
            <div role="group" aria-label={t('countries.one.pick')} className="ct-countries">
              {items.map((c) => {
                const open = !c.lockedAt && (c.settings.applicationsOpen === true || countryForms(c.code, c.settings).staffIntakeOpen);
                return (
                  <button key={c.id} type="button" className="pill" aria-pressed={c.id === country?.id} onClick={() => setSp({ in: c.id }, { replace: true })}>
                    {nameFor(c, i18n.language)}
                    <span className="ct-dot" data-on={open || undefined} title={t(open ? 'countries.one.taking' : 'countries.one.notTaking')} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
          {/* A country left for another one stays in the page, hidden, so what was typed in it is not lost. */}
          {items.map((c) => <CountryPanel key={c.id} country={c} shown={c.id === country?.id} named={items.length === 1} />)}
        </>
      )}
    </section>
  );
}

function CountryPanel({ country, shown, named }: { country: CountryRow; shown: boolean; named: boolean }) {
  const { t, i18n } = useTranslation();
  const me = useMe().data;
  const has = (p: string) => countriesWith(me, p).some((c) => c.countryId === country.id);
  const settings = has('country_settings');
  const lock = has('country_lock') || Boolean(me?.lockedCountries?.includes(country.id));
  const form = has('form_editor');
  const [section, setSection] = useState<Section>('general');
  const [visited, setVisited] = useState<Section[]>([]);
  const [opened, setOpened] = useState(shown);
  if (shown && !opened) setOpened(true);
  if (!opened) return null;

  const go = (s: Section) => { setVisited((v) => (v.includes(section) ? v : [...v, section])); setSection(s); };
  const sections: Section[] = ['general', ...(form ? ['form' as const] : []), 'messages', 'safety'];
  const body: Record<Section, () => JSX.Element> = {
    general: () => <GeneralSettings country={country} onEditForm={form ? () => go('form') : undefined} />,
    form: () => <Suspense fallback={<p>{t('common.loading')}</p>}><FormFields countryId={country.id} code={country.code} /></Suspense>,
    messages: () => <CountryMessagingSettings country={country} />,
    safety: () => <><LockSettings country={country} settings lock={lock} /><AlertSettings country={country} /><RetentionSettings country={country} /></>,
  };
  return (
    <div className="ct-country" hidden={!shown}>
      {(named || country.lockedAt) && (
        <div className="ct-head">
          <h2>{nameFor(country, i18n.language)}</h2>
          {country.lockedAt && <Badge tone="neutral">{t('common.locked')}</Badge>}
        </div>
      )}
      {settings ? (
        <>
          <nav className="ct-tabs" aria-label={t('countries.one.sections')}>
            {sections.map((s) => <button key={s} type="button" aria-current={s === section ? 'page' : undefined} onClick={() => go(s)}>{t(`countries.one.${s}`)}</button>)}
          </nav>
          {sections.filter((s) => s === section || visited.includes(s)).map((s) => <div key={s} className="ct-section" hidden={s !== section}>{body[s]()}</div>)}
        </>
      ) : (
        <>
          <section className="card">
            <h2>{t('countries.one.defaults')}</h2>
            <CountryFacts country={country} />
          </section>
          {lock && <LockSettings country={country} settings={false} lock />}
        </>
      )}
    </div>
  );
}
