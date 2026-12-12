import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, type RouteObject } from 'react-router-dom';
import { Audit } from '../features/audit/Audit';
import { Login } from '../features/auth/Login';
import { RequirePermission } from '../features/auth/RequirePermission';
import { RequireAuth } from '../features/auth/RequireAuth';
import { Countries } from '../features/countries/Countries';
import { Programs } from '../features/programs/Programs';
import { Rates } from '../features/rates/Rates';
import { Users } from '../features/users/Users';
import { formatNumber, type Lang } from '../i18n/format';
import { Shell } from './Shell';

// The intake form (and the zod schemas and zakat engine it pulls in) stays out of the starting bundle.
const Intake = lazy(() => import('../features/intake/Intake').then((m) => ({ default: m.Intake })));

const Beneficiaries = lazy(() => import('../features/beneficiaries/Beneficiaries').then((m) => ({ default: m.Beneficiaries })));
const Household = lazy(() => import('../features/beneficiaries/Household').then((m) => ({ default: m.Household })));

// Zakat settings are for the two locked roles only; the page stays out of the starting bundle.
const ZakatSettings = lazy(() => import('../features/zakat/ZakatSettings').then((m) => ({ default: m.ZakatSettings })));

// The review queue and the import screen are opened rarely; both stay out of the starting bundle.
const Review = lazy(() => import('../features/review/Review').then((m) => ({ default: m.Review })));
const Import = lazy(() => import('../features/import/Import').then((m) => ({ default: m.Import })));

// The component gallery (/__ui) is for visual tests only: e2e builds register it, release builds emit no chunk for it.
// The condition is replaced at build time, so a release build drops the import (and the chunk) entirely.
const Gallery = import.meta.env.VITE_E2E === '1' ? lazy(() => import('../ui/Gallery').then((m) => ({ default: m.Gallery }))) : null;
const galleryRoutes: RouteObject[] = Gallery ? [{ path: '/__ui', element: <Suspense fallback={<Loading />}><Gallery /></Suspense> }] : [];

function Loading() {
  const { t } = useTranslation();
  return <p>{t('common.loading')}</p>;
}

function Home() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  return (
    <section>
      <h1>{t('home.welcome', { name: t('app.name') })}</h1>
      <p>{t('home.count', { count: 1234 })}</p>
      <p>{formatNumber(1234567, lang)}</p>
    </section>
  );
}

export const routes: RouteObject[] = [
  { path: '/login', element: <Login /> },
  ...galleryRoutes,
  {
    element: <RequireAuth />,
    children: [
      {
        element: <Shell />,
        children: [
          { path: '/', element: <Home /> },
          { path: '/beneficiaries', element: <RequirePermission permission="beneficiaries" title="beneficiaries.title"><Suspense fallback={<Loading />}><Beneficiaries /></Suspense></RequirePermission> },
          { path: '/beneficiaries/:id', element: <RequirePermission permission="records" title="beneficiaries.household"><Suspense fallback={<Loading />}><Household /></Suspense></RequirePermission> },
          { path: '/review', element: <Suspense fallback={<Loading />}><Review /></Suspense> },
          { path: '/import', element: <Suspense fallback={<Loading />}><Import /></Suspense> },
          { path: '/intake', element: <RequirePermission permission="intake" title="intake.title"><Suspense fallback={<Loading />}><Intake /></Suspense></RequirePermission> },
          { path: '/zakat-settings', element: <RequirePermission permission="zakat_settings" title="zakat.settings.title"><Suspense fallback={<Loading />}><ZakatSettings /></Suspense></RequirePermission> },
          { path: '/users', element: <RequirePermission permission="users" title="users.title"><Users /></RequirePermission> },
          { path: '/countries', element: <Countries /> },
          { path: '/programs', element: <RequirePermission permission="programs" title="programs.title"><Programs /></RequirePermission> },
          { path: '/rates', element: <Rates /> },
          { path: '/audit', element: <RequirePermission permission="audit" title="audit.title"><Audit /></RequirePermission> },
        ],
      },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
