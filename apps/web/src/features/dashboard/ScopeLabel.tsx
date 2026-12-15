import { useTranslation } from 'react-i18next';
import type { MetricTimeScope } from '@bms/shared';

/** The time scope of a metric group: "Now", the selected period's text, or "All time". Muted caption (call 5). */
export function ScopeLabel({ scope, period }: { scope: MetricTimeScope; period: string }) {
  const { t } = useTranslation();
  return <span className="dash-scope">{t(`dashboard.scope.${scope}`, { period })}</span>;
}
