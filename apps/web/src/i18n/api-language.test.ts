import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { createI18n, registerLanguage } from '.';

afterEach(() => vi.unstubAllGlobals());

it('the i18n instance keeps the API client language current, also after a switch', async () => {
  registerLanguage('en', {});
  registerLanguage('ar', {});
  const f = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', f);
  const i18n = createI18n('ar');
  await api('/api/a');
  await i18n.changeLanguage('en');
  await api('/api/b');
  const lang = (i: number) => new Headers((f.mock.calls[i] as unknown as [string, RequestInit])[1].headers).get('accept-language');
  expect([lang(0), lang(1)]).toEqual(['ar', 'en']);
});
