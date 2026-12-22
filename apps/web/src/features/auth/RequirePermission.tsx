import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { namedPermission, rolesHolding, type PermissionName } from '@bms/shared';
import { hasPermission, useMe } from './me';

/** What is missing, which roles bring it, and who gives it (errors.permission_denied), before any request is made. */
export const permissionMissing = (t: TFunction, p: PermissionName): string => t('errors.permission_denied', {
  missingPermission: t(`permissionLabels.${p}`, { defaultValue: p }),
  needsRole: (rolesHolding(p).length ? rolesHolding(p) : ['system_admin']).map((r) => t(`roles.${r}`)).join(', '),
});

/** Route-level gate from /api/me. With `naming` the refusal names the missing permission and who grants it (errors.permission_denied). The server enforces too; this keeps screens (and their calls) away from viewers who cannot use them. */
export function RequirePermission({ permission, title, children, naming }: { permission: PermissionName | readonly [PermissionName, ...PermissionName[]]; title: string; children: ReactNode; naming?: boolean }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const needed: readonly [PermissionName, ...PermissionName[]] = typeof permission === 'string' ? [permission] : permission;
  if (!needed.some((p) => hasPermission(me, p))) {
    return (
      <section className="page">
        <PageHeader title={t(title)} />
        <Notice kind="error">{naming ? permissionMissing(t, namedPermission(needed)) : t('common.forbidden')}</Notice>
      </section>
    );
  }
  return <>{children}</>;
}
