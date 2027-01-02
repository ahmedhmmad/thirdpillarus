import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ORIGINAL_EMAIL_TEXTS, type EmailTexts, type EmailTextVersion } from '@bms/shared/src/messaging/family-email-texts';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { TemplatesPage } from './TemplatesPage';

const GZ = '11111111-1111-4111-8111-111111111111';
const E = en.emailTemplates;
const P = en.messages.purpose;
const L = en.messages.language;
const at = '2027-01-02T10:00:00.000Z';
const version = (over: Partial<EmailTextVersion>): EmailTextVersion => ({
  id: 'v', purpose: 'not_approved', version: null, texts: ORIGINAL_EMAIL_TEXTS.not_approved, editedByName: { nameEn: 'Mona', nameAr: null }, editedAt: at, approvedByName: null, inUseFrom: null, ...over,
});
const withIntro = (intro: string): EmailTexts => ({ ...ORIGINAL_EMAIL_TEXTS.not_approved, en: { ...ORIGINAL_EMAIL_TEXTS.not_approved.en, intro } });
let settings: object;
let saved: EmailTextVersion[];
let calls: Array<{ method: string; path: string; body: unknown }>;

function setup(canEdit = true) {
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = new URL(input, 'http://localhost').pathname;
    const method = init.method ?? 'GET';
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (path === '/api/countries') return json({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', settings }], nextCursor: null });
    if (path === '/api/messaging/templates') return json([]);
    if (path === '/api/messaging/email-texts') return json(saved);
    const body = JSON.parse(String(init.body));
    calls.push({ method, path, body });
    if (path.endsWith('/draft')) {
      saved = [...saved.filter((v) => v.version !== null), version({ texts: body as EmailTexts })];
      return json(saved.at(-1));
    }
    saved = [version({ version: 2, texts: saved.find((v) => v.version === null)!.texts, approvedByName: { nameEn: 'Mona', nameAr: null }, inUseFrom: at })];
    return json(saved[0], 201);
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><MemoryRouter><TemplatesPage countryId={GZ} canEdit={canEdit} /></MemoryRouter></I18nextProvider></QueryClientProvider>);
}
const frame = (name: string, language: string) => screen.findByTitle(E.preview.replace('{name}', name).replace('{language}', language)) as Promise<HTMLIFrameElement>;
const choose = async (name: string) => fireEvent.click(within(await screen.findByRole('group', { name: E.choose })).getByRole('button', { name }));
const field = (label: string, n = 0) => screen.getAllByLabelText(label)[n] as HTMLTextAreaElement;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

beforeEach(() => { settings = {}; saved = []; calls = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Message templates: the email', () => {
  it('has a card of its own beside WhatsApp, and shows each email in both languages with the details of the country', async () => {
    settings = { familyEmailAllowed: true, familyEmailWordingApproved: true, helpline: '+20 2 555 0100', contactEmail: 'egypt@example.org' };
    setup();
    expect(await screen.findByRole('region', { name: en.messages.templates.whatsapp })).toBeTruthy();
    const card = screen.getByRole('region', { name: E.card });
    await choose(P.waiting_list);
    expect(within(card).getByText('Your application is on the waiting list')).toBeTruthy();
    expect(within(card).getByText('طلبكم على قائمة الانتظار')).toBeTruthy();
    expect(within(card).getByText(E.status.on)).toBeTruthy();
    const [inEnglish, inArabic] = [await frame(P.waiting_list, L.en), await frame(P.waiting_list, L.ar)];
    await waitFor(() => expect(inEnglish.getAttribute('srcdoc')).toContain('egypt@example.org'));
    expect(inArabic.getAttribute('srcdoc')).toContain('dir="rtl"');
    expect(screen.getByText(E.fills.waitingPrograms)).toBeTruthy();
  });

  it('a preview runs no script and holds no link to follow', async () => {
    setup();
    const f = await frame(P.invitation, L.en);
    expect(f.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(f.getAttribute('srcdoc')).toContain('Start my application');
    expect(f.getAttribute('srcdoc')).not.toContain('href=');
  });

  it('says when an email is not sent (the approval email does not wait for the wording)', async () => {
    setup();
    expect(await screen.findByText(E.status.off)).toBeTruthy();
    cleanup();
    settings = { familyEmailAllowed: true };
    setup();
    expect(await screen.findByText(E.status.approval)).toBeTruthy();
    await choose(P.approval_digital_id);
    expect(screen.getByText(E.status.on)).toBeTruthy();
  });

  it('someone who cannot change it sees the text in use, and no edit button', async () => {
    saved = [version({ version: 2, texts: withIntro('News two'), inUseFrom: at })];
    setup(false);
    await choose(P.not_approved);
    expect((await frame(P.not_approved, L.en)).getAttribute('srcdoc')).toContain('News two');
    expect(screen.queryByRole('button', { name: E.edit })).toBeNull();
    expect(screen.queryByRole('button', { name: E.load.replace('{n}', '1') })).toBeNull();
  });

  it('typing shows at once in the preview; the draft is saved first and then used', async () => {
    setup();
    await choose(P.not_approved);
    fireEvent.click(await screen.findByRole('button', { name: E.edit }));
    fireEvent.change(field(E.f.intro), { target: { value: 'A new start' } });
    await waitFor(async () => expect((await frame(P.not_approved, L.en)).getAttribute('srcdoc')).toContain('A new start'));
    expect(button(E.use).disabled).toBe(true);
    fireEvent.click(button(E.save));
    await screen.findByText(E.saved);
    expect(calls).toEqual([{ method: 'PUT', path: '/api/messaging/email-texts/not_approved/draft', body: withIntro('A new start') }]);
    await waitFor(() => expect(button(E.use).disabled).toBe(false));
    fireEvent.click(button(E.use));
    expect(await screen.findByText(E.nowUsed.replace('{n}', '2'))).toBeTruthy();
    expect(calls[1]).toEqual({ method: 'POST', path: '/api/messaging/email-texts/not_approved/approve', body: { editedAt: at } });
  });

  it('a broken field says what is wrong, and nothing is sent', async () => {
    setup();
    await choose(P.not_approved);
    fireEvent.click(await screen.findByRole('button', { name: E.edit }));
    fireEvent.change(field(E.f.end), { target: { value: 'Call {phone}' } });
    expect(screen.getByRole('alert').textContent).toContain('square brackets');
    fireEvent.change(field(E.f.subject, 1), { target: { value: ' ' } });
    fireEvent.click(button(E.save));
    expect(await screen.findByText(E.err.required)).toBeTruthy();
    expect(screen.getByText(E.fix)).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('what was typed is still there after looking at another email, and an earlier version can be edited again', async () => {
    saved = [version({ version: 2, texts: withIntro('News two'), inUseFrom: at })];
    setup();
    await choose(P.not_approved);
    fireEvent.click(await screen.findByRole('button', { name: E.edit }));
    fireEvent.change(field(E.f.intro), { target: { value: 'Half done' } });
    await choose(P.invitation);
    await choose(P.not_approved);
    expect(field(E.f.intro).value).toBe('Half done');
    fireEvent.click(button(E.load.replace('{n}', '1')));
    expect(field(E.f.intro).value).toBe(ORIGINAL_EMAIL_TEXTS.not_approved.en.intro);
  });
});
