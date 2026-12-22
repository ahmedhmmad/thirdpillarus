import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import { createI18n } from '../../i18n';
import type { Me } from './me';
import { RequirePermission } from './RequirePermission';

const show = (permissions: string[], lang: 'en' | 'ar' = 'en') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['me'], { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'A', locale: lang, isSystemAdmin: false, countries: [{ countryId: 'c1', code: 'GZ', roles: ['finance'], permissions }] } as Me);
  render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={createI18n(lang)}>
        <RequirePermission permission={['distributions', 'distributions_view']} title="distributions.list.title" naming><p>the page</p></RequirePermission>
      </I18nextProvider>
    </QueryClientProvider>,
  );
};
afterEach(cleanup);

describe('RequirePermission', () => {
  it('either permission opens the page', () => {
    show(['distributions_view']);
    expect(screen.getByText('the page')).toBeTruthy();
  });
  it('without both, the refusal asks for the view one, which is enough, and names every role that brings it', () => {
    show([]);
    expect(screen.queryByText('the page')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('You do not have the View distributions permission in this country. It usually comes with: System admin, Country manager, Case worker. Ask a System Admin if you need it.');
  });
  it('in Arabic too, with no code in it', () => {
    show([], 'ar');
    expect(screen.getByRole('alert').textContent).toContain('عرض التوزيعات');
    expect(screen.getByRole('alert').textContent).not.toMatch(/[a-z]_/);
  });
});
