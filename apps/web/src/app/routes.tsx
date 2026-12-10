import { useTranslation } from 'react-i18next';
import { createBrowserRouter, type RouteObject } from 'react-router-dom';
import { formatNumber, type Lang } from '../i18n/format';
import { Shell } from './Shell';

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

function Placeholder({ k }: { k: string }) {
  const { t } = useTranslation();
  return <h1>{t(k)}</h1>;
}

export const routes: RouteObject[] = [
  {
    element: <Shell />,
    children: [
      { path: '/', element: <Home /> },
      { path: '/beneficiaries', element: <Placeholder k="nav.beneficiaries" /> },
    ],
  },
];

export const createRouter = () => createBrowserRouter(routes);
