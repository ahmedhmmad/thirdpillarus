import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createI18n } from '../../i18n';
import { Medical } from './Medical';
import { TagChips, TagsChangedNote } from './TagChips';
import type { Household } from './types';

afterEach(cleanup);
const wrap = (node: React.ReactNode, lang: 'en' | 'ar' = 'en') => render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={createI18n(lang)}>{node}</I18nextProvider></QueryClientProvider>);

const need = (over: Record<string, unknown>) => ({ id: 'n1', personId: 'p1', conditions: ['Burns'], diagnosis: null, treatment: null, urgency: 'urgent', mobility: null, evacuated: true, evacuatedOn: null, monthlyCost: null, ...over });
const household = (medicalNeeds: unknown[]) => ({ id: 'h1', members: [{ id: 'p1', nameEn: 'Hassan Barakat', nameAr: null }], medicalNeeds }) as unknown as Household;

describe('profile: evacuation and tags', () => {
  it('profile shows Evacuation date missing', () => {
    wrap(<Medical household={household([need({})])} />);
    expect(screen.getByText('Evacuation date missing')).toBeTruthy();
  });

  it('shows the date when there is one, and nothing when the person was not evacuated', () => {
    wrap(<Medical household={household([need({ evacuatedOn: '2026-06-15' }), need({ id: 'n2', evacuated: false })])} />);
    expect(screen.queryByText('Evacuation date missing')).toBeNull();
    expect(screen.getByText(/2026/)).toBeTruthy();
  });

  it('says it in Arabic too', () => {
    wrap(<Medical household={household([need({})])} />, 'ar');
    expect(screen.getByText('تاريخ الإجلاء غير مسجل')).toBeTruthy();
  });

  it('profile shows Tags changed since enrolment', () => {
    wrap(<TagsChangedNote changed />);
    expect(screen.getByText('Tags changed since enrolment')).toBeTruthy();
  });

  it('shows no change note when the API did not report one', () => {
    wrap(<><TagsChangedNote changed={false} /><TagsChangedNote changed={undefined} /></>);
    expect(screen.queryByText('Tags changed since enrolment')).toBeNull();
  });

  it('shows tag names in the reader language, and a line when there are none', () => {
    const { unmount } = wrap(<TagChips tags={[{ key: 'widow', nameEn: 'Widow', nameAr: 'أرملة' }]} />);
    expect(screen.getByText('Widow')).toBeTruthy();
    unmount();
    wrap(<TagChips tags={[{ key: 'widow', nameEn: 'Widow', nameAr: 'أرملة' }]} />, 'ar');
    expect(screen.getByText('أرملة')).toBeTruthy();
    cleanup();
    wrap(<TagChips tags={[]} />);
    expect(screen.getByText('No tags')).toBeTruthy();
  });

  describe('evacuation edit on the profile', () => {
    let sent: Array<{ path: string; body: unknown; country: string | null }>;
    beforeEach(() => {
      sent = [];
      vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
        sent.push({ path, body: JSON.parse(String(init.body)), country: new Headers(init.headers).get('x-country-id') });
        return new Response('{}');
      }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('is offered only with canEditEvacuation, and the hint says who can add the date and where', () => {
      wrap(<Medical household={household([need({})])} countryId="c1" />);
      expect(screen.queryByRole('button', { name: /Edit evacuation/ })).toBeNull();
      expect(screen.getByText(/under Edit evacuation/)).toBeTruthy();
      cleanup();
      wrap(<Medical household={household([need({})])} countryId="c1" canEditEvacuation />);
      expect(screen.getByRole('button', { name: /Edit evacuation answers of Hassan Barakat/ })).toBeTruthy();
    });

    it('adds the date and saves only the two evacuation answers', async () => {
      const changed = vi.fn();
      wrap(<Medical household={household([need({})])} countryId="c1" canEditEvacuation onChanged={changed} />);
      fireEvent.click(screen.getByRole('button', { name: /Edit evacuation answers/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save evacuation' }));
      expect(await screen.findByText(/Enter the date of evacuation/)).toBeTruthy();
      expect(sent).toHaveLength(0);
      fireEvent.change(screen.getByLabelText('Date of evacuation'), { target: { value: '2026-06-15' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save evacuation' }));
      await waitFor(() => expect(changed).toHaveBeenCalled());
      expect(sent).toEqual([{ path: '/api/persons/p1/evacuation', body: { evacuated: true, evacuatedOn: '2026-06-15' }, country: 'c1' }]);
      expect(screen.getByText(/tags were re-checked/)).toBeTruthy();
    });
  });
});
