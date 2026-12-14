import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CURRENCY_CODES, type CurrencyCode } from '@bms/shared';
import { Notice } from '../../ui/Field';
import type { Text } from '../assistance/log-model';
import type { Balance, FieldErrors } from './ledger-model';

/** What every form panel on the person's ledger receives. */
export interface PanelProps {
  countryId: string;
  personId: string;
  lang: 'ar' | 'en';
  local: CurrencyCode;
  today: string;
  held: Balance[];
  onClose: () => void;
  /** Called after a saved write: the page reloads its balances and entries and says "Saved". */
  onDone: (message: string) => void;
}

/** The panel's frame: the emphasis card with a title, its help line, the failure notice and the save and cancel buttons. */
export function Panel({ id, title, help, failure, busy, submitLabel, onSubmit, onClose, children, submitTone = 'primary' }: {
  id: string; title: string; help?: string; failure: Text | null; busy: boolean; submitLabel: string; onSubmit: () => void; onClose: () => void;
  children: ReactNode; submitTone?: 'primary' | 'danger';
}) {
  const { t } = useTranslation();
  return (
    <form className="card lg-panel" noValidate aria-labelledby={`${id}-h`} data-testid={`${id}-panel`} onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <h3 id={`${id}-h`}>{title}</h3>
      {help && <p className="lg-panel-help">{help}</p>}
      {children}
      {failure && <Notice kind="error">{t(failure.key, failure.vars)}</Notice>}
      <div className="lg-panel-actions">
        <button type="button" className="neutral" onClick={onClose}>{t('common.cancel')}</button>
        <button type="submit" className={submitTone} disabled={busy}>{busy ? t('ledger.saving') : submitLabel}</button>
      </div>
    </form>
  );
}

/** The text of a field problem, in the user's language. */
export const errorOf = (t: (k: string, v?: Record<string, string>) => string, e: Text | undefined): string | undefined => (e ? t(e.key, e.vars) : undefined);

export const hasErrors = (e: FieldErrors<string>): boolean => Object.keys(e).length > 0;

/** Currency names as the Log assistance form shows them. */
export const currencyLabel = (t: (k: string) => string, c: CurrencyCode): string => t(`assistance.currencies.${c}`);
export const ALL_CURRENCIES = CURRENCY_CODES;
