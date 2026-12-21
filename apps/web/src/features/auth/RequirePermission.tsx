import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { ROLE_PERMISSIONS, ROLES } from '@bms/shared';
import { hasPermission, useMe } from './me';

/** Route-level gate from /api/me. With `naming` the refusal names the missing permission and who grants it (errors.permission_denied). The server enforces too; this keeps screens (and their calls) away from viewers who cannot use them. */
export function RequirePermission({ permission, title, children, naming }: { permission: string | readonly string[]; title: string; children: ReactNode; naming?: boolean }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const needed = typeof permission === 'string' ? [permission] : permission;
  if (!needed.some((p) => hasPermission(me, p))) {
    return (
      <section className="page">
        <PageHeader title={t(title)} />
        <Notice kind="error">{naming ? t('errors.permission_denied', {
          missingPermission: needed.map((p) => t(`permissionLabels.${p}`, { defaultValue: p })).join(', '),
          needsRole: ROLES.filter((r) => needed.some((p) => (ROLE_PERMISSIONS[r] as readonly string[]).includes(p))).map((r) => t(`roles.${r}`)).join(', '),
        }) : t('common.forbidden')}</Notice>
      </section>
    );
  }
  return <>{children}</>;
}
