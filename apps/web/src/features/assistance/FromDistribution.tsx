import { useTranslation } from 'react-i18next';
import { Money } from '@bms/shared';
import { formatDay, type Lang } from '../../i18n/format';
import { DateText, Ltr } from '../../ui/Ltr';
import type { HouseholdDistribution } from './log-model';

/** The aid kinds of a distribution as one line: "Cash, Food Parcels" (an other-aid item shows what it is). */
export function aidKinds(d: HouseholdDistribution, t: (k: string) => string): string {
  return d.items.map((i) => (i.kind === 'other_aid' && i.item ? i.item : t(`distributions.kinds.${i.kind}`))).join(', ');
}

/**
 * Log assistance, "From a distribution" (LogAssistance.dc.html, the linked mode): the distributions this family is waiting on as
 * choice cards (chosen one has the 2 px navy border), then what the distribution fixes (program, type, amount, fund, date) under
 * "Set by the distribution". The identity confirmation is the mockup gap: the API refuses a collection without it.
 */
export function FromDistribution({ choices, picked, onPick, identity, onIdentity, identityError, loading, lang }: {
  choices: HouseholdDistribution[]; picked: HouseholdDistribution | undefined; onPick: (id: string) => void;
  identity: boolean; onIdentity: (v: boolean) => void; identityError: boolean; loading: boolean; lang: Lang;
}) {
  const { t } = useTranslation();
  return (
    <>
      <fieldset className="la-programs">
        <legend>{t('assistance.dist.legend')}<span className="required" aria-hidden="true" /></legend>
        {loading ? <p className="la-help">{t('common.loading')}</p> : choices.length === 0 ? (
          <p className="la-help" data-testid="no-distributions">{t('assistance.dist.none')}</p>
        ) : (
          <div className="la-dist-list">
            {choices.map((d) => (
              <label key={d.id} className="la-dist">
                <input type="radio" name="la-distribution" value={d.id} checked={picked?.id === d.id} onChange={() => onPick(d.id)} />
                <span className="la-dist-text">
                  <span className="la-dist-title" dir="auto">{d.title}</span>
                  <span className="la-dist-sub"><Ltr>{d.refCode}</Ltr> · {t('assistance.dist.waiting')}</span>
                </span>
              </label>
            ))}
          </div>
        )}
        <span className="la-help la-small">{t('assistance.dist.personNote')}</span>
      </fieldset>

      {picked && (
        <>
          <section className="la-locked" aria-label={t('assistance.dist.locked')} data-testid="distribution-locked">
            <span className="la-locked-note">{t('assistance.dist.locked')}</span>
            <dl>
              <div><dt>{t('assistance.dist.program')}</dt><dd dir="auto">{lang === 'ar' ? picked.programNameAr : picked.programNameEn}</dd></div>
              <div><dt>{t('assistance.type')}</dt><dd dir="auto">{aidKinds(picked, t)}</dd></div>
              <div>
                <dt>{t('assistance.amount')}</dt>
                <dd>{picked.items.map((i) => <span key={i.id} className="la-locked-amount"><Ltr>{Money.parse(i.money.amount, i.money.currency).toString()} {i.money.currency}</Ltr></span>)}</dd>
              </div>
              <div><dt>{t('assistance.fund')}</dt><dd>{t(`distributions.form.fundOption.${picked.fundRule}`)}</dd></div>
              <div><dt>{t('assistance.date')}</dt><dd><DateText>{formatDay(picked.date, lang)}</DateText></dd></div>
            </dl>
          </section>
          <label className={`la-identity${identityError ? ' is-error' : ''}`}>
            <input type="checkbox" checked={identity} aria-invalid={identityError || undefined} onChange={(e) => onIdentity(e.target.checked)} />
            <span>{t('assistance.dist.identity')}</span>
          </label>
          {identityError && <span role="alert" className="field-error">{t('assistance.dist.identityRequired')}</span>}
        </>
      )}
    </>
  );
}
