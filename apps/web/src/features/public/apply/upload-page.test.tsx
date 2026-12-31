import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isUploadPath, UploadPage } from './UploadPage';

const TOKEN = `tp1.${'A'.repeat(43)}`;
const VIEW = {
  language: 'en', helpline: '+970 59 000 0000',
  documents: [
    { id: 'd1', name: { en: 'Birth Certificate', ar: 'شهادة ميلاد' }, person: { en: 'Omar', ar: 'عمر' } },
    { id: 'd2', name: { en: 'Lease Agreement', ar: 'عقد إيجار' }, person: { en: 'Mona', ar: 'منى' } },
  ],
};
interface Call { url: string; body: Record<string, unknown> }
let calls: Call[];
let respond: (c: Call) => { status?: number; body: unknown };
let puts: number;
let putStatus: number;

beforeEach(() => {
  calls = [];
  puts = 0;
  putStatus = 200;
  respond = (c) => ({ body: c.url.endsWith('/open') ? VIEW : c.url.endsWith('/upload') ? { documentId: c.body.documentId, uploadUrl: 'https://files.test/put' } : { ok: true } });
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
    const c = { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
    calls.push(c);
    const r = respond(c);
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } }));
  }));
  vi.stubGlobal('XMLHttpRequest', class {
    status = 0; upload: { onprogress?: (e: unknown) => void } = {}; onload?: () => void;
    open() { /* the address is the server's */ }
    setRequestHeader() { /* the file's type */ }
    send() { puts += 1; this.status = putStatus; setTimeout(() => this.onload?.(), 0); }
  });
  window.history.pushState({}, '', `/apply/u#${TOKEN}`);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.pushState({}, '', '/'); });

const pdf = (name = 'paper.pdf', type = 'application/pdf') => new File(['1234'], name, { type });
const choose = (label: RegExp, file: File) => fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
/** The page is done with the last sending: its button can be pressed again. */
const ready = () => waitFor(() => expect((screen.getByRole('button', { name: 'Send files' }) as HTMLButtonElement).disabled).toBe(false));
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send files' }));

describe('the page for missing documents (/apply/u#code)', () => {
  it('is /apply/u only', () => {
    expect([isUploadPath('/apply/u'), isUploadPath('/apply.html', '?country=u'), isUploadPath('/apply/GZ'), isUploadPath('/apply/i')]).toEqual([true, true, false, false]);
  });

  it('lists what is missing; one file is sent, then the other, and the code is never in an address', async () => {
    render(<UploadPage initialLang="ar" />);
    await screen.findByText('Documents we still need'); // the family's language, from the server
    await waitFor(() => expect(document.documentElement.dir).toBe('ltr'));
    choose(/Birth Certificate/, pdf());
    send();
    await waitFor(() => expect(document.querySelector('[data-state="arrived"]')?.textContent).toContain('Birth Certificate'));
    expect(calls.map((c) => c.url)).toEqual(['open', 'upload', 'confirm'].map((x) => `/api/public/apply/documents/${x}`));
    expect(calls[1]!.body).toEqual({ token: TOKEN, documentId: 'd1', contentType: 'application/pdf', size: 4 });
    expect(calls.every((c) => c.body.token === TOKEN && !c.url.includes('tp1'))).toBe(true);
    await ready();
    choose(/Lease Agreement/, pdf());
    send();
    expect(await screen.findByText('Thank you. All the documents have arrived.')).toBeTruthy();
    expect(puts).toBe(2);
  });

  it('nothing chosen, a wrong kind of file and a file too large each say what to do', async () => {
    render(<UploadPage />);
    await screen.findByText('Documents we still need');
    send();
    expect(screen.getByRole('alert').textContent).toBe('Choose at least one file first.');
    choose(/Birth Certificate/, pdf('a.txt', 'text/plain'));
    expect(screen.getByRole('alert').textContent).toContain('Choose a picture');
    const big = pdf();
    Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 });
    choose(/Birth Certificate/, big);
    expect(screen.getByRole('alert').textContent).toContain('larger than 10 MB');
    expect(calls).toHaveLength(1);
  });

  it('a file that did not arrive stays chosen, and goes when sent again', async () => {
    putStatus = 500;
    render(<UploadPage />);
    await screen.findByText('Documents we still need');
    choose(/Birth Certificate/, pdf());
    send();
    expect((await screen.findByRole('alert')).textContent).toContain('This file did not arrive');
    expect(screen.getByText('paper.pdf')).toBeTruthy();
    putStatus = 200;
    await ready();
    send();
    await waitFor(() => expect(document.querySelector('[data-state="arrived"]')).toBeTruthy());
  });

  it('a refused link says why in the family\'s language, with the helpline; no code asks for the whole link; no connection offers another try', async () => {
    respond = () => ({ status: 410, body: { code: 'link_expired', language: 'ar', helpline: '+970 59 000 0000', message: { en: 'expired', ar: 'انتهت صلاحية هذا الرابط' } } });
    render(<UploadPage initialLang="en" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/انتهت صلاحية هذا الرابط.*\+970 59 000 0000/);
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    cleanup();
    respond = () => ({ status: 502, body: {} });
    render(<UploadPage initialLang="en" />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    cleanup();
    window.history.pushState({}, '', '/apply/u');
    render(<UploadPage initialLang="en" />);
    expect((await screen.findByRole('alert')).textContent).toContain('This link is not complete');
  });
});
