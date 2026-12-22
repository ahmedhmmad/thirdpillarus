import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nameFor, useCountries } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { BulkInvite } from './BulkInvite';
import { InviteDialog } from './InviteDialog';
import { useRefreshInvitations } from './invitations-api';
import './invitations.css';

/** "Invite someone to apply" (Beneficiaries.dc.html): one person or many, for one country; under All countries the user picks it first. */
export function InvitePanel({ countryIds, onClose }: { countryIds: string[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<'one' | 'many'>('one');
  const [picked, setPicked] = useState('');
  const countries = useCountries().data?.items;
  const countryId = countryIds.length === 1 ? countryIds[0]! : picked;
  const country = countries?.find((c) => c.id === countryId);
  const open = country?.settings.applicationsOpen === true;
  const refresh = useRefreshInvitations(countryId);
  return (
    <section className="card inv-panel" aria-labelledby="inv-panel-h">
      <div className="inv-panel-head">
        <div>
          <h2 id="inv-panel-h">{t('invitations.form.title')}</h2>
          <p className="inv-help">{country ? t('invitations.form.introIn', { country: nameFor(country, i18n.language) }) : t('invitations.form.intro')}</p>
        </div>
        <button type="button" className="neutral compact" onClick={onClose}>{t('invitations.form.close')}</button>
      </div>
      {countryIds.length > 1 && (
        <div className="field inv-country">
          <label className="label" htmlFor="inv-country">{t('invitations.form.country')}</label>
          <select id="inv-country" value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="">{t('invitations.form.pickCountry')}</option>
            {countryIds.map((id) => { const c = countries?.find((x) => x.id === id); return <option key={id} value={id}>{c ? nameFor(c, i18n.language) : id}</option>; })}
          </select>
        </div>
      )}
      {country && !open && <Notice kind="error">{t('invitations.closedBanner')}</Notice>}
      {country && open && (
        <>
          <div role="group" aria-label={t('invitations.form.tabs')} className="inv-modes">
            {(['one', 'many'] as const).map((m) => (
              <button key={m} type="button" className="pill" aria-pressed={mode === m} onClick={() => setMode(m)}>{t(`invitations.form.${m}`)}</button>
            ))}
          </div>
          {mode === 'one'
            ? <InviteDialog key={countryId} countryId={countryId} onSent={() => void refresh()} />
            : <BulkInvite key={countryId} countryId={countryId} onSent={() => void refresh()} />}
        </>
      )}
    </section>
  );
}
