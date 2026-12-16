import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { RouterProvider } from 'react-router-dom';
import { isCountryLocked, noteQuerySuccess, reportRefusal } from './api/locked';
import { createRouter } from './app/routes';
import { applyDocumentLang, createI18n, detectLang, loadLanguage } from './i18n';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';

// A locked country refuses every request with a header for it: tell the user once, in the shell, and do not retry it.
const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: reportRefusal, onSuccess: (_d, q) => noteQuerySuccess(q) }),
  mutationCache: new MutationCache({ onError: (e) => reportRefusal(e) }),
  defaultOptions: { queries: { retry: (count, e) => !isCountryLocked(e) && count < 3 } },
});

const lang = detectLang();
// Set dir/lang before first paint, not just in an effect.
applyDocumentLang(lang);

// The strings are their own chunk: load the active language before the first render.
void loadLanguage(lang).then(() => {
  const i18n = createI18n(lang);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={createRouter()} />
        </I18nextProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
});
