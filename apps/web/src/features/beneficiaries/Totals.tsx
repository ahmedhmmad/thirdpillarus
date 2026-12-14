import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { CurrencyCode } from '@bms/shared';
import { api } from '../../api/client';
import { formatDay, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { averageRate, dollars, grouped, type ProfileMoney } from '../assistance/money-model';
import { nameOf, type Member } from './types';

const isZero = (amount: string) => /^0+(\.0+)?$/.test(amount);

/**
 * The Totals tiles (Profile.dc.html): "Total received" in the country's currency with its USD value and rate note, and
 * "Assistance events". Money is kept per person (the person the aid is for), so the tiles follow the selected family member
 * and start on the head of household. The query is the one Log assistance uses, so a saved event refreshes both.
 */
export function Totals({ person, countryId, local, lang, canLog }: { person: Member; countryId: string; local: CurrencyCode; lang: Lang; canLog: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['person-money', countryId, person.id],
    queryFn: () => api<ProfileMoney>(`/api/persons/${encodeURIComponent(person.id)}/money`, { headers: { 'x-country-id': countryId } }),
    retry: false,
  });
  if (q.isError) return <Notice kind="error">{t('profileMoney.loadFailed')}</Notice>;
  const m = q.data;
  if (!m?.totals) return null;
  const { totals } = m;
  const localAmount = totals.byCurrency.find((c) => c.currency === local)?.amount ?? '0.00';
  const others = totals.byCurrency.filter((c) => c.currency !== local);
  // The rate behind the total is shown only when it is unambiguous: one currency, and no event waiting for a rate.
  const rate = totals.byCurrency.length <= 1 && totals.pendingRateCount === 0 ? averageRate(localAmount, local, totals.usd) : null;
  const held = (m.held ?? []).filter((h) => !isZero(h.held) || !isZero(h.payoutDue));
  return (
    <section className="hh-totals-wrap" aria-label={t('profileMoney.totals')}>
      <div className="hh-totals-head">
        <span className="hh-muted" dir="auto">{t('profileMoney.forPerson', { name: nameOf(person, lang) })}</span>
        {canLog && <Link to={`/assistance/new?personId=${encodeURIComponent(person.id)}`} className="hh-log-link">{t('profileMoney.logAssistance')}</Link>}
      </div>
      <div className="hh-totals">
        <div className="hh-total" data-testid="total-received">
          <span className="hh-total-label">{t('profileMoney.received')}</span>
          <span className="hh-total-figure"><Ltr>{local} {grouped(localAmount)}</Ltr></span>
          {!isZero(totals.usd) && <span className="hh-total-usd"><Ltr>{t('assistance.approx', { usd: dollars(totals.usd) })}</Ltr></span>}
          <span className="hh-total-note">
            {t('profileMoney.sinceIntake')}{rate && <> · <Ltr>{t('profileMoney.rate', { rate, currency: local })}</Ltr></>}
          </span>
          {others.length > 0 && <span className="hh-total-note"><Ltr>{t('profileMoney.otherCurrencies', { list: others.map((c) => `${c.currency} ${grouped(c.amount)}`).join(' · ') })}</Ltr></span>}
          {totals.pendingRateCount > 0 && <span className="hh-total-warn" data-testid="pending-rate">{t('profileMoney.pendingRate', { count: totals.pendingRateCount })}</span>}
        </div>
        <div className="hh-total" data-testid="total-events">
          <span className="hh-total-label">{t('profileMoney.events')}</span>
          <span className="hh-total-figure">{totals.events}</span>
          <span className="hh-total-note">{totals.lastEventDate ? t('profileMoney.lastOn', { date: formatDay(totals.lastEventDate, lang) }) : t('profileMoney.none')}</span>
        </div>
      </div>
      {held.length > 0 && (
        <p className="hh-held" data-testid="held-line">
          <strong>{t('profileMoney.held')}:</strong>{' '}
          {held.map((h, i) => (
            <span key={h.currency}>
              {i > 0 && ' · '}
              <Ltr>{t('profileMoney.heldLine', { amount: grouped(h.held), currency: h.currency })}</Ltr>
              {h.closed && <> ({t('profileMoney.heldClosed')})</>}
              {!isZero(h.payoutDue) && <> · <Ltr>{t('profileMoney.payoutDue', { amount: grouped(h.payoutDue), currency: h.currency })}</Ltr></>}
            </span>
          ))}
          {m.heldUsdApprox && <> <Ltr>{t('profileMoney.heldApprox', { usd: dollars(m.heldUsdApprox) })}</Ltr></>}
        </p>
      )}
    </section>
  );
}
