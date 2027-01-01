import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isStopPath, StopEmailsPage } from './StopEmailsPage';

const TOKEN = `tp1.${'A'.repeat(43)}`;
let calls: Array<{ url: string; body: unknown }>;
let respond: (url: string) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  calls = [];
  respond = (url) => json({ language: 'ar', stopped: url.endsWith('/stop') });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, body: JSON.parse(String(init.body)) }); return respond(url); }));
  window.history.pushState({}, '', `/apply/e#${TOKEN}`);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.pushState({}, '', '/'); });

describe('the unsubscribe page (/apply/e#code)', () => {
  it('is /apply/e only', () => {
    expect([isStopPath('/apply/e'), isStopPath('/apply.html', '?country=e'), isStopPath('/apply/EG'), isStopPath('/apply/u')]).toEqual([true, true, false, false]);
  });

  it('opening stops nothing; one press does, in the language of the email, with the code never in an address', async () => {
    render(<StopEmailsPage initialLang="en" />);
    const button = await screen.findByRole('button', { name: 'إيقاف الرسائل' });
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    expect(calls).toEqual([{ url: '/api/public/apply/email/open', body: { token: TOKEN } }]);
    fireEvent.click(button);
    expect((await screen.findByTestId('stop-done')).textContent).toContain('لن نرسل أي رسالة أخرى');
    expect(calls[1]).toEqual({ url: '/api/public/apply/email/stop', body: { token: TOKEN } });
  });

  it('an address that is stopped already says so at once', async () => {
    respond = () => json({ language: 'en', stopped: true });
    render(<StopEmailsPage />);
    expect((await screen.findByTestId('stop-done')).textContent).toContain('We will send no more email');
  });

  it('a press that did not arrive says so and can be repeated; an unknown or cut link says what to do', async () => {
    respond = (url) => { if (url.endsWith('/stop')) throw new TypeError('offline'); return json({ language: 'en', stopped: false }); };
    render(<StopEmailsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop emails' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The emails were not stopped');
    respond = () => json({ language: 'en', stopped: true });
    fireEvent.click(screen.getByRole('button', { name: 'Stop emails' }));
    await screen.findByTestId('stop-done');
    cleanup();
    respond = () => json({ code: 'link_not_valid', message: { en: 'Not valid. Reply to the email.', ar: '-' } }, 404);
    render(<StopEmailsPage initialLang="en" />);
    expect((await screen.findByRole('alert')).textContent).toBe('Not valid. Reply to the email.');
    cleanup();
    window.history.pushState({}, '', '/apply/e');
    render(<StopEmailsPage initialLang="en" />);
    expect((await screen.findByRole('alert')).textContent).toContain('This link is not complete');
  });
});
