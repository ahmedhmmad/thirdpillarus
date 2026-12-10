import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { hasPermission, useMe } from './me';

/** Route-level gate from /api/me. The server enforces too; this keeps screens (and their calls) away from viewers who cannot use them. */
export function RequirePermission({ permission, title, children }: { permission: string; title: string; children: ReactNode }) {
  const { t } = useTranslation();
  const me = useMe().data;
  if (!hasPermission(me, permission)) {
    return (
      <section>
        <h1>{t(title)}</h1>
        <p role="alert">{t('common.forbidden')}</p>
      </section>
    );
  }
  return <>{children}</>;
}
