import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { useMe } from './me';

/** Sends signed-out visitors to /login; renders children once /api/me has answered. */
export function RequireAuth() {
  const { t } = useTranslation();
  const me = useMe();
  const loc = useLocation();
  if (me.isPending) return <p>{t('common.loading')}</p>;
  if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (me.error) return <p role="alert">{t('common.error')}</p>;
  return <Outlet />;
}
