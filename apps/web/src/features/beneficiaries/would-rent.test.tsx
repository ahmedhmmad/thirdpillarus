import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n } from '../../i18n';
import { HomeAnswers } from './FormAnswers';
import type { Household } from './types';
import { WouldRent } from './WouldRent';

const Q = 'Would they move to rented housing if rent were paid?';
const wrap = (el: JSX.Element) => render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={createI18n('en')}>{el}</I18nextProvider></QueryClientProvider>);
const family = (housing: Household['housing']) => ({ id: 'h1', housing }) as Household;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('the profile asks a displaced family only, and saves the answer', async () => {
  const send = vi.fn(async () => new Response('{}'));
  vi.stubGlobal('fetch', send);
  const changed = vi.fn();
  const { rerender } = wrap(<WouldRent household={family({ type: 'renting' })} countryId="c1" canEdit onChanged={changed} />);
  expect(screen.queryByText(new RegExp(Q.slice(0, -1)))).toBeNull();
  rerender(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={createI18n('en')}><WouldRent household={family({ type: 'displaced' })} countryId="c1" canEdit onChanged={changed} /></I18nextProvider></QueryClientProvider>);
  expect(screen.getByText('Not asked yet')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change answer' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  const [path, init] = send.mock.calls[0] as unknown as [string, RequestInit];
  expect([path, init.method, JSON.parse(String(init.body))]).toEqual(['/api/households/h1/would-rent', 'PATCH', { wouldRent: 'yes' }]);
});

it('without records_edit the answer is only read', () => {
  wrap(<WouldRent household={family({ type: 'displaced', answers: { wouldRent: 'unsure' } })} countryId="c1" canEdit={false} onChanged={() => {}} />);
  expect(screen.getByText('Not sure')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it('the answer shows once on the profile: in its own card, not again with the living situation', () => {
  const h = family({ type: 'displaced', answers: { shelterRoom: '12', wouldRent: 'yes' } });
  wrap(<><WouldRent household={h} countryId="c1" canEdit={false} onChanged={() => {}} /><HomeAnswers household={h} /></>);
  expect(screen.getAllByText(new RegExp(Q.slice(0, -1)))).toHaveLength(1);
  expect(screen.getByText('12')).toBeTruthy();
});
