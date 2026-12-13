import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { RouterProvider } from 'react-router-dom';
import { createRouter } from './app/routes';
import { applyDocumentLang, createI18n } from './i18n';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';

const i18n = createI18n();
// Set dir/lang before first paint, not just in an effect.
applyDocumentLang(i18n.language === 'ar' ? 'ar' : 'en');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={createRouter()} />
      </I18nextProvider>
    </QueryClientProvider>
  </StrictMode>,
);
