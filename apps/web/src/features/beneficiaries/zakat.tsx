import { useTranslation } from 'react-i18next';
import { Badge, zakatTone } from '../../ui/Badge';

const KNOWN = ['eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim', 'needs_review'];

/** The outcome exactly as the API gave it. An expired determination and anything unknown read "needs review"; the client never derives "eligible". */
export function zakatKey(status: string | null | undefined, expired = false): string {
  if (!status) return 'beneficiaries.zakat.none';
  if (expired || !KNOWN.includes(status)) return 'intake.zakat.outcome.needs_review';
  return `intake.zakat.outcome.${status}`;
}

/** `short` is the list's chip ("Owns nisab"); elsewhere the outcome is written out. */
export function ZakatStatus({ status, expired, short }: { status: string | null | undefined; expired?: boolean; short?: boolean }) {
  const { t } = useTranslation();
  const key = zakatKey(status, expired);
  const state = key.split('.').pop();
  return (
    <span data-testid="zakat-status" data-state={state}>
      <Badge tone={zakatTone(state === 'none' ? undefined : state, expired)} compact={short}>{t(short ? `beneficiaries.zakat.short.${state}` : key)}</Badge>
    </span>
  );
}
