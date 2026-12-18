import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { countryLook } from './country-look';
import { DigitalFamilyIdCard } from './DigitalFamilyIdCard';
import { DigitalIdPage, detectLang, tokenFromHash } from './DigitalIdPage';
import { qrMatrix } from './qr';
import { formatDay, formatFullDate } from './strings';
import type { PublicCard } from './types';

const TOKEN = 'tp1.' + 'A'.repeat(43);
const card: PublicCard = {
  household: { refCode: 'TP-GZ-00418', displayName: 'فاطمة أبو حسن', size: 5, country: { code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza' } },
  holder: { name: 'فاطمة أبو حسن', nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan', role: 'head' },
  members: [{ nameAr: 'عمر', nameEn: 'Omar' }, { nameAr: 'مريم', nameEn: 'Maryam' }],
  programs: [{ nameAr: 'دعم الأرامل', nameEn: 'Widow Support' }],
  beneficiarySince: '2026-02-14',
  nextDistributions: [
    { name: 'Winter Food Parcels', date: '2026-10-30', start: '09:00', end: '15:00', location: { name: 'Community centre, Block 4', address: 'Deir al-Balah' } },
    { name: 'Second', date: '2026-11-20' },
    { name: 'Third', date: '2026-12-20' },
  ],
  qrToken: TOKEN,
};
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.location.hash = ''; });

describe('helpers', () => {
  it('reads the token from the fragment only', () => {
    expect(tokenFromHash(`#${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash('')).toBe('');
  });
  it('is Arabic first unless the browser asks for English', () => {
    expect(detectLang(['ar-EG'])).toBe('ar');
    expect(detectLang(['en-US'])).toBe('en');
    expect(detectLang([])).toBe('ar');
  });
  it('formats calendar days without moving them across a zone', () => {
    expect(formatDay('2026-10-30', 'en')).toBe('Fri 30 Oct');
    expect(formatFullDate('2026-02-14', 'en')).toBe('14 Feb 2026');
    expect(formatFullDate('2026-02-14', 'ar')).toMatch(/^14 /);
  });
  it('gives the Gaza and Egypt looks, and a flagless one for another country', () => {
    expect(countryLook({ code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza' }).flag).toBe('palestine');
    expect(countryLook({ code: 'EG', nameAr: 'مصر', nameEn: 'Egypt' }).label.en).toBe('EGYPT');
    expect(countryLook({ code: 'JO', nameAr: 'الأردن', nameEn: 'Jordan' })).toMatchObject({ flag: null, label: { en: 'JORDAN' } });
  });
  it('makes a QR large enough for the token', () => {
    const q = qrMatrix(TOKEN);
    expect(q.size).toBeGreaterThanOrEqual(21);
    expect(Array.from({ length: q.size }, (_, c) => q.dark(0, c)).some(Boolean)).toBe(true);
  });
});

describe('DigitalFamilyIdCard', () => {
  it('shows ID, names, QR of the token, next distribution and details', () => {
    render(<DigitalFamilyIdCard card={card} lang="en" onSwitchLang={() => undefined} />);
    expect(screen.getByTestId('family-ref').textContent).toBe('TP-GZ-00418');
    expect(screen.getByText('Fatima Abu Hasan')).toBeTruthy();
    expect(screen.getAllByText('فاطمة أبو حسن').length).toBeGreaterThan(0);
    expect(screen.getByText(/Palestine – Gaza · household of 5/)).toBeTruthy();
    expect(screen.getByRole('img', { name: 'QR code for the family ID' }).getAttribute('width')).toBeTruthy();
    const next = screen.getByTestId('next-distribution');
    expect(next.textContent).toContain('Winter Food Parcels');
    expect(next.textContent).toContain('09:00–15:00');
    expect(next.textContent).toContain('Deir al-Balah');
    expect(next.textContent).toContain('Second');
    expect(screen.getByText('Widow Support')).toBeTruthy();
    expect(screen.getByText('Omar, Maryam')).toBeTruthy();
    expect(screen.getByText('14 Feb 2026')).toBeTruthy();
  });
  it('the QR is at least 184 px with a four-module quiet zone', () => {
    render(<DigitalFamilyIdCard card={card} lang="en" onSwitchLang={() => undefined} />);
    const svg = screen.getByRole('img', { name: 'QR code for the family ID' });
    const px = Number(svg.getAttribute('width'));
    const [, , total] = svg.getAttribute('viewBox')!.split(' ').map(Number);
    expect(px).toBeGreaterThanOrEqual(184);
    expect(px % total!).toBe(0);
    expect(total! - qrMatrix(TOKEN).size).toBe(8);
  });
  it('leaves out what the country hides: no box without distributions, no details without fields', () => {
    const bare: PublicCard = { ...card, members: undefined, programs: undefined, beneficiarySince: undefined, nextDistributions: [] };
    render(<DigitalFamilyIdCard card={bare} lang="ar" onSwitchLang={() => undefined} />);
    expect(screen.queryByTestId('next-distribution')).toBeNull();
    expect(document.querySelector('.pid-details')).toBeNull();
    expect(screen.getByRole('button', { name: 'حفظ على الهاتف' })).toBeTruthy();
  });
  it('shows a photo only when the answer carries one', () => {
    const { rerender, container } = render(<DigitalFamilyIdCard card={card} lang="en" onSwitchLang={() => undefined} />);
    expect(container.querySelector('.pid-photo img')).toBeNull();
    rerender(<DigitalFamilyIdCard card={card} photoSrc="blob:http://localhost/p" lang="en" onSwitchLang={() => undefined} />);
    expect(container.querySelector('.pid-photo img')?.getAttribute('referrerpolicy')).toBe('no-referrer');
  });
  it('the language button switches', () => {
    const on = vi.fn();
    render(<DigitalFamilyIdCard card={card} lang="en" onSwitchLang={on} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Arabic' }));
    expect(on).toHaveBeenCalled();
  });
});

describe('DigitalIdPage', () => {
  const answer = (status: number, body: unknown = {}) => vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }));
  it('posts the fragment token in the body, never in the URL, with no cookies and no referrer', async () => {
    window.location.hash = `#${TOKEN}`;
    const f = answer(200, card);
    render(<DigitalIdPage initialLang="en" />);
    await screen.findByTestId('digital-id');
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('/api/public/digital-id');
    expect(String(url)).not.toContain('tp1');
    expect(JSON.parse(String(init?.body))).toEqual({ token: TOKEN });
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  });
  it('shows the same neutral page for an invalid link, with no request when there is no token', async () => {
    const f = answer(404);
    render(<DigitalIdPage initialLang="en" />);
    await screen.findByTestId('notice-invalid');
    expect(f).not.toHaveBeenCalled();
    cleanup();
    window.location.hash = `#${TOKEN}`;
    render(<DigitalIdPage initialLang="en" />);
    await screen.findByTestId('notice-invalid');
    expect(screen.getByText('This link is not valid')).toBeTruthy();
  });
  it('says so on a refusal for too many attempts, and on a network failure offers a retry', async () => {
    window.location.hash = `#${TOKEN}`;
    answer(429, { code: 'too_many_requests', retryAfterSeconds: 30 });
    render(<DigitalIdPage initialLang="en" />);
    await screen.findByTestId('notice-limited');
    expect(screen.getByText('Please wait a minute, then open the link again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    cleanup();
    vi.restoreAllMocks();
    // an hour-long block says so, in the page's language, and offers no retry
    answer(429, { code: 'too_many_attempts', retryAfterSeconds: 3500 });
    render(<DigitalIdPage initialLang="ar" />);
    await screen.findByTestId('notice-limited');
    expect(screen.getByText('محاولات كثيرة جدًا. حاول مرة أخرى بعد ساعة.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'حاول مرة أخرى' })).toBeNull();
    cleanup();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response(JSON.stringify(card), { status: 200 }));
    render(<DigitalIdPage initialLang="en" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('digital-id')).toBeTruthy());
  });
});

describe('DigitalIdPage photo', () => {
  it('asks for the photo through the API and shows it from a blob: URL', async () => {
    window.location.hash = `#${TOKEN}`;
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/p');
    URL.revokeObjectURL = vi.fn();
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(String(url).endsWith('/photo')
      ? new Response(new Blob(['x'], { type: 'image/png' }), { status: 200 })
      : new Response(JSON.stringify({ ...card, hasPhoto: true }), { status: 200 })));
    const { container } = render(<DigitalIdPage initialLang="en" />);
    await waitFor(() => expect(container.querySelector('.pid-photo img')?.getAttribute('src')).toBe('blob:http://localhost/p'));
    expect(new Set(f.mock.calls.map((c) => String(c[0])))).toEqual(new Set(['/api/public/digital-id', '/api/public/digital-id/photo']));
  });
});
