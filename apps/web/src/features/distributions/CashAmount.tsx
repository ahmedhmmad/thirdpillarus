import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Money, type CurrencyCode } from '@bms/shared';
import { formatMoney, type Lang } from '../../i18n/format';
import { NumberInput } from '../../ui/inputs';

/**
 * The cash of one recipient: the distribution's own amount (undefined), one of the program's preset amounts, or another one typed. `choices` are in
 * the distribution's currency. An amount that is not one of them shows as another amount, so what is saved is always on the screen.
 */
export function CashAmount({ name, value, onChange, choices, usual, currency, disabled = false }: {
  name: string; value: string | undefined; /** '' is another amount that still has to be typed. */ onChange: (v: string | undefined) => void; choices: readonly string[]; /** What the distribution gives everyone; '' while it is not entered. */ usual: string;
  currency: CurrencyCode; disabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const [chosen, setChosen] = useState(false);
  const other = value !== undefined && (chosen || !choices.includes(value));
  const money = (a: string) => { try { return formatMoney(Money.parse(a, currency), lang); } catch { return ''; } };
  const same = usual ? money(usual) : '';
  return (
    <span className="dl-own">
      <select aria-label={t('distributions.form.own.label', { name })} disabled={disabled} value={other ? 'other' : value ?? ''} onChange={(e) => {
        setChosen(e.target.value === 'other');
        onChange(e.target.value === 'other' ? '' : e.target.value || undefined);
      }}>
        <option value="">{same ? t('distributions.form.own.sameOf', { amount: same }) : t('distributions.form.own.same')}</option>
        {choices.map((c) => <option key={c} value={c}>{money(c)}</option>)}
        <option value="other">{t('distributions.form.own.other')}</option>
      </select>
      {other && <NumberInput aria-label={t('distributions.form.own.otherFor', { name })} disabled={disabled} value={value} onValueChange={onChange} placeholder={currency} />}
    </span>
  );
}
