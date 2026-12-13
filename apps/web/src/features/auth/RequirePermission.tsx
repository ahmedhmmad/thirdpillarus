import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { hasPermission, useMe } from './me';

/** Route-level gate from /api/me. The server enforces too; this keeps screens (and their calls) away from viewers who cannot use them. */
export function RequirePermission({ permission, title, children }: { permission: string; title: string; children: ReactNode }) {
  const { t } = useTranslation();
  const me = useMe().data;
  if (!hasPermission(me, permission)) {
    return (
      <section className="page">
        <PageHeader title={t(title)} />
        <Notice kind="error">{t('common.forbidden')}</Notice>
      </section>
    );
  }
  return <>{children}</>;
}
