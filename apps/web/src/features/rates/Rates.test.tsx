import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Rates } from './Rates';

const GZ = '11111111-1111-4111-8111-111111111111';
const EG = '22222222-2222-4222-8222-222222222222';
const DAY = '2032-01-02';
const me = {
  id: 'u1', email: 'a@example.org', name_ar: null, name_en: 'A', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: GZ, code: 'GZ', roles: ['finance'], permissions: ['rates'] }, { countryId: EG, code: 'EG', roles: ['finance'], permissions: ['rates'] }],
};

type Reply = { status?: number; body?: unknown };
interface Call { method: string; path: string; body: unknown; country: string | null }

const refused = (error: string, params?: Record<string, string>): Reply => ({ status: 422, body: { error, message: 'English server text', ...(params ? { params } : {}) } });
const large = refused('large_change', { currency: 'EGP', percent: '25.0', since: '2032-01-01' });
const ratio = refused('ratio_warning', { ratio: '120.0' });
const okDay = (confirmed?: number): Reply => ({ status: 201, body: { ok: true, ...(confirmed === undefined ? {} : { confirmed }) } });

const PRICES = {
  date: '2032-01-03', missing: [] as string[],
  rates: [
    { currency: 'ILS', usdPerUnit: '0.2564102564', status: 'proposed', inUse: '0.2500000000' },
    { currency: 'EGP', usdPerUnit: '0.0200000000', status: 'confirmed', inUse: '0.0200000000' },
    { currency: 'XAU', usdPerUnit: '64.3014931373', status: 'proposed', inUse: null },
  ],
};
const open = (refs: string) => refused('open_distributions', { refs, currencies: 'ILS', handovers: '7' });

/** `confirms` are the answers to confirm-day, in order; the last one repeats. */
async function setup(confirms: Array<Reply | Promise<Reply>>, { lang = 'en' as 'en' | 'ar', save = (() => ({ status: 201, body: {} })) as () => Reply, pull = (() => ({ status: 201, body: PRICES })) as () => Reply, nisab = (() => null) as () => unknown } = {}) {
  const calls: Call[] = [];
  let n = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ method, path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : null, country: new Headers(init.headers).get('x-country-id') });
    const r: Reply = url.pathname === '/api/me' ? { body: me }
      : url.pathname === '/api/rates/nisab' ? { body: { nisab: nisab() } }
      : url.pathname === '/api/rates/for' ? { body: { usdPerUnit: '0.02' } }
      : url.pathname === '/api/rates/confirm-day' ? await confirms[Math.min(n++, confirms.length - 1)]!
      : url.pathname === '/api/rates/fetch' ? pull()
      : url.pathname === '/api/rates' ? save()
      : { status: 404 };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  const s = lang === 'ar' ? ar : en;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}><Rates /></I18nextProvider>
    </QueryClientProvider>,
  );
  change(await screen.findByLabelText(s.rates.date), DAY);
  change(screen.getByLabelText(s.rates.scope), 'global');
  return { calls, sent: () => calls.filter((c) => c.path === '/api/rates/confirm-day') };
}

const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const button = () => screen.getByRole('button', { name: en.rates.confirmDay }) as HTMLButtonElement;
/** The notice shows a moment before the button is free again. */
const press = async () => {
  await waitFor(() => expect(button().disabled).toBe(false));
  fireEvent.click(button());
};
const reasonEgp = 'Reason for the change: EGP';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('confirming the day', () => {
  it('a change over 10% asks for a reason, then confirms with it', async () => {
    const { sent } = await setup([large, okDay(1)]);
    await press();
    const field = await screen.findByLabelText(reasonEgp);
    expect(screen.getByRole('alert').textContent).toContain('EGP changed by 25.0% since 01 Jan 2032.');
    expect(button().disabled).toBe(true);
    change(field, '   ');
    expect(button().disabled).toBe(true);
    change(field, 'devaluation');
    await press();
    expect(await screen.findByText(en.rates.confirmed)).toBeTruthy();
    expect(sent().at(-1)!.body).toEqual({ date: DAY, reasons: { EGP: 'devaluation' } });
    expect(screen.queryByLabelText(reasonEgp)).toBeNull();
  });

  it('a second warning keeps the first reason', async () => {
    const { sent } = await setup([ratio, large, okDay(3)]);
    await press();
    change(await screen.findByLabelText(en.rates.reasonRatio), 'market');
    await press();
    change(await screen.findByLabelText(reasonEgp), 'devaluation');
    await press();
    await screen.findByText(en.rates.confirmed);
    expect(sent().at(-1)!.body).toEqual({ date: DAY, reasons: { ratio: 'market', EGP: 'devaluation' } });
  });

  it('no reason field before the server asks', async () => {
    const { sent } = await setup([okDay(1)]);
    expect(screen.queryByLabelText(/^Reason/)).toBeNull();
    await press();
    await screen.findByText(en.rates.confirmed);
    expect(sent()[0]!.body).toEqual({ date: DAY });
  });

  it.each([
    ['metal_missing', { currency: 'XAG' }, 'Silver has no price for this day.'],
    ['ratio_blocked', { ratio: '25.0' }, 'Gold is 25.0 times the price of silver.'],
  ])('a refusal a reason cannot fix shows why and no reason field: %s', async (code, params, text) => {
    await setup([refused(code, params)]);
    await press();
    expect((await screen.findByRole('alert')).textContent).toContain(text);
    expect(screen.queryByText(en.common.error)).toBeNull();
    expect(screen.queryByLabelText(/^Reason/)).toBeNull();
  });

  it('nothing waiting says nothing was confirmed; an older API without the count still says confirmed', async () => {
    await setup([okDay(0), okDay()]);
    await press();
    expect((await screen.findByRole('alert')).textContent).toContain('Nothing was confirmed: no saved rates are waiting for 02 Jan 2032 (All countries (global)).');
    expect(screen.queryByText(en.rates.confirmed)).toBeNull();
    await press();
    expect(await screen.findByText(en.rates.confirmed)).toBeTruthy();
  });

  it('confirms the scope shown in Applies to', async () => {
    const { sent } = await setup([okDay(1)]);
    change(screen.getByLabelText(en.rates.scope), EG);
    await press();
    await screen.findByText(en.rates.confirmed);
    expect(sent()[0]).toMatchObject({ body: { date: DAY, countryId: EG }, country: EG });
    change(screen.getByLabelText(en.rates.type), 'currency'); // currencies are global only
    await press();
    await screen.findByText(en.rates.confirmed);
    expect(sent()[1]!.body).toEqual({ date: DAY });
    change(screen.getByLabelText(en.rates.type), 'metal');
    change(screen.getByLabelText(en.rates.scope), 'global');
    await press();
    await screen.findByText(en.rates.confirmed);
    expect(sent()[2]!.body).toEqual({ date: DAY });
  });

  it('Enter in the reason field confirms, and does not save a rate', async () => {
    const { calls, sent } = await setup([large, okDay(1)]);
    await press();
    const field = await screen.findByLabelText(reasonEgp);
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false); // blank: nothing is sent, and the form is not submitted
    expect(sent()).toHaveLength(1);
    change(field, 'devaluation');
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
    await screen.findByText(en.rates.confirmed);
    expect(sent()).toHaveLength(2);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/rates')).toBe(false);
  });

  it('changing the date, or saving a corrected price, clears the reasons', async () => {
    const { sent } = await setup([large, large, okDay(1)]);
    await press();
    change(await screen.findByLabelText(reasonEgp), 'old reason');
    change(screen.getByLabelText(en.rates.date), '2032-01-03');
    expect(screen.queryByLabelText(reasonEgp)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await press();
    change(await screen.findByLabelText(reasonEgp), 'old reason');
    change(screen.getByLabelText(/^Price per Gram/i), '4000');
    fireEvent.click(screen.getByRole('button', { name: en.rates.save }));
    await screen.findByText(en.rates.saved);
    expect(screen.queryByLabelText(reasonEgp)).toBeNull();
    await press();
    await screen.findByText(en.rates.confirmed);
    expect(sent().at(-1)!.body).toEqual({ date: '2032-01-03' });
  });

  it('while a confirmation runs, the day, the scope and Save are locked', async () => {
    let answer!: (r: Reply) => void;
    const { sent } = await setup([new Promise<Reply>((resolve) => { answer = resolve; })]);
    change(screen.getByLabelText(/^Price per Gram/i), '4000');
    await press();
    await waitFor(() => expect((screen.getByLabelText(en.rates.date) as HTMLInputElement).disabled).toBe(true));
    expect((screen.getByLabelText(en.rates.type) as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText(en.rates.scope) as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: en.rates.save }) as HTMLButtonElement).disabled).toBe(true);
    answer(okDay(1));
    await screen.findByText(en.rates.confirmed);
    await waitFor(() => expect((screen.getByLabelText(en.rates.date) as HTMLInputElement).disabled).toBe(false));
    expect(sent()).toHaveLength(1);
  });

  it('a refusal without params (older API) shows the general text, no {name} and no reason field', async () => {
    await setup([refused('large_change')]);
    await press();
    expect((await screen.findByRole('alert')).textContent).toBe(en.common.invalidRequest);
    expect(screen.queryByLabelText(/^Reason/)).toBeNull();
  });

  it('a failed save says why and does not hide a later confirm', async () => {
    await setup([okDay(1)], { save: () => refused('missing_fx', { currency: 'EGP' }) });
    change(screen.getByLabelText(/^Price per Gram/i), '4000');
    fireEvent.click(screen.getByRole('button', { name: en.rates.save }));
    expect((await screen.findByRole('alert')).textContent).toContain('There is no confirmed EGP rate to convert this price.');
    await press();
    expect(await screen.findByText(en.rates.confirmed)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Arabic: a price out of range is explained in Arabic', async () => {
    await setup([refused('out_of_range', { currency: 'XAU', value: '600', min: '20', max: '500' })], { lang: 'ar' });
    fireEvent.click(screen.getByRole('button', { name: ar.rates.confirmDay }));
    const text = (await screen.findByRole('alert')).textContent!;
    expect(text).toContain('سعر الذهب هو 600 دولار للغرام');
    expect(text).not.toContain('English server text');
  });

  it('every refusal code has its text in both languages', () => {
    for (const code of ['large_change', 'ratio_warning', 'ratio_blocked', 'out_of_range', 'metal_missing', 'missing_fx', 'invalid_rate']) {
      expect((en.rates.err as Record<string, string>)[code], code).toBeTruthy();
      expect((ar.rates.err as Record<string, string>)[code], code).toBeTruthy();
    }
  });
});

describe("today's prices", () => {
  const pullNow = async (s: typeof en = en) => fireEvent.click(await screen.findByRole('button', { name: s.rates.fetch.button }));

  it('shows each new price next to the one in use, says what confirming does, and confirms that day for all countries', async () => {
    const { calls, sent } = await setup([okDay(2)]);
    change(screen.getByLabelText(en.rates.scope), EG);
    await pullNow();
    const row = (await screen.findByText('0.256410')).closest('tr')!;
    expect(row.textContent).toContain('0.250000');
    expect(row.textContent).toContain(en.rates.fetch.waiting);
    expect(screen.getByText('64.30').closest('tr')!.textContent).toContain(en.rates.fetch.none);
    expect(screen.getByText(en.rates.fetch.effect, { exact: false })).toBeTruthy();
    expect(calls.find((c) => c.path === '/api/rates/fetch')).toMatchObject({ method: 'POST', country: EG });
    expect(sent()).toHaveLength(0); // fetching confirms nothing
    await press();
    await screen.findByText(en.rates.confirmed);
    expect(sent()[0]!.body).toEqual({ date: '2032-01-03' });
    expect(screen.queryByText(en.rates.fetch.waiting)).toBeNull();
    expect(screen.queryByText(en.rates.fetch.effect, { exact: false })).toBeNull();
  });

  it('a price that did not come is named, and another date takes the list away', async () => {
    await setup([okDay(1)], { pull: () => ({ status: 201, body: { ...PRICES, missing: ['XAG'] } }) });
    await pullNow();
    expect((await screen.findByRole('alert')).textContent).toContain('did not send: Silver');
    change(screen.getByLabelText(en.rates.date), '2032-01-01');
    expect(screen.queryByText('0.256410')).toBeNull();
  });

  it.each(['feed_off', 'feed_key', 'feed_limit', 'feed_unavailable'] as const)('%s says why and what to do', async (code) => {
    await setup([okDay(1)], { pull: () => refused(code) });
    await pullNow();
    expect((await screen.findByRole('alert')).textContent).toBe(en.rates.err[code]);
  });
});

describe('a rate that open distributions use', () => {
  it.each(['en', 'ar'] as const)('blocks until Finance ticks the box, and sends the refs that were shown (%s)', async (lang) => {
    const s = lang === 'ar' ? ar : en;
    const { sent } = await setup([open('DST-GZ-0001'), open('DST-GZ-0001, DST-WB-0002'), okDay(1)], { lang });
    const confirm = () => screen.getByRole('button', { name: s.rates.confirmDay }) as HTMLButtonElement;
    await waitFor(() => expect(confirm().disabled).toBe(false));
    fireEvent.click(confirm());
    const box = () => screen.findByRole('checkbox') as Promise<HTMLInputElement>;
    expect((await box()).checked).toBe(false);
    expect(screen.getByRole('alert').textContent).toContain('DST-GZ-0001');
    expect(confirm().disabled).toBe(true);
    fireEvent.click(await box());
    fireEvent.click(confirm());
    // another one opened meanwhile: the first agreement does not count for it
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('DST-WB-0002'));
    expect((await box()).checked).toBe(false);
    expect(confirm().disabled).toBe(true);
    fireEvent.click(await box());
    fireEvent.click(confirm());
    await screen.findByText(s.rates.confirmed);
    expect(sent().map((c) => (c.body as { reasons?: unknown }).reasons)).toEqual([undefined, { distributions: 'DST-GZ-0001' }, { distributions: 'DST-GZ-0001, DST-WB-0002' }]);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('the nisab line', () => {
  const GOLD = { metal: 'XAU', grams: '87.48', priceSource: 'global', usdPerGram: null as string | null };
  const line = () => screen.findByTestId('nisab-preview');

  it('says so when zakat settings are not set', async () => {
    await setup([okDay(1)]);
    expect((await line()).textContent).toContain(en.rates.nisabNotSet);
  });

  it('has no price before the day is confirmed, and shows the nisab right after', async () => {
    let price: string | null = null;
    await setup([okDay(5)], { nisab: () => ({ ...GOLD, usdPerGram: price }) });
    await waitFor(async () => expect((await line()).textContent).toBe('Nisab now: no confirmed price yet (87.48 g of Gold)'));
    price = '130.5500000000';
    await press();
    await waitFor(async () => expect((await line()).textContent).toBe('Nisab now: 11,420.51 USD (87.48 g of Gold)'));
  });

  it('follows a typed gold price, not a silver one, nor a country price the settings do not use', async () => {
    await setup([okDay(1)], { nisab: () => ({ ...GOLD, usdPerGram: '100.0000000000' }) });
    await waitFor(async () => expect((await line()).textContent).toContain('Nisab now: 8,748.00 USD'));
    change(screen.getByLabelText(/^Price per/), '3500'); // EGP, 21k, at 0.02: 80 USD per gram of 24k
    await waitFor(async () => expect((await line()).textContent).toContain('Nisab with this price: 6,998.40 USD'));
    change(screen.getByLabelText(en.rates.metal), 'XAG');
    await waitFor(async () => expect((await line()).textContent).toContain('Nisab now: 8,748.00 USD'));
    change(screen.getByLabelText(en.rates.metal), 'XAU');
    change(screen.getByLabelText(en.rates.scope), EG);
    await waitFor(async () => expect((await line()).textContent).toContain('Nisab now: 8,748.00 USD'));
  });
});
