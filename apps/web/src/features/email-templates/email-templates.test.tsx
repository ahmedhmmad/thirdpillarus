import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { adminMe } from '../../../e2e/helpers';
import { createI18n } from '../../i18n';
import { EmailTemplatesPage } from './EmailTemplatesPage';

const GZ = '11111111-1111-4111-8111-111111111111';
const me = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: ['messages'] }] };
const E = en.emailTemplates;
const P = en.messages.purpose;
const L = en.messages.language;
let settings: object;

function setup() {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', settings }], nextCursor: null }), { status: 200 })));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['me'], me);
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><MemoryRouter><EmailTemplatesPage /></MemoryRouter></I18nextProvider></QueryClientProvider>);
}
const frame = (name: string, language: string) => screen.findByTitle(E.preview.replace('{name}', name).replace('{language}', language)) as Promise<HTMLIFrameElement>;

beforeEach(() => { settings = {}; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Email templates page', () => {
  it('shows each of the seven emails in both languages, with the subject and the details of the country', async () => {
    settings = { familyEmailAllowed: true, familyEmailWordingApproved: true, helpline: '+20 2 555 0100', contactEmail: 'egypt@example.org' };
    setup();
    const group = await screen.findByRole('group', { name: E.choose });
    expect(within(group).getAllByRole('button')).toHaveLength(7);
    expect(screen.getByText('Apply For Assistance with Third Pillar Charity')).toBeTruthy();
    fireEvent.click(within(group).getByRole('button', { name: P.waiting_list }));
    expect(screen.getByText('Your application is on the waiting list')).toBeTruthy();
    expect(screen.getByText('طلبكم على قائمة الانتظار')).toBeTruthy();
    const [inEnglish, inArabic] = [await frame(P.waiting_list, L.en), await frame(P.waiting_list, L.ar)];
    await waitFor(() => expect(inEnglish.getAttribute('srcdoc')).toContain('egypt@example.org'));
    expect(inEnglish.getAttribute('srcdoc')).toContain('0100');
    expect(inArabic.getAttribute('srcdoc')).toContain('dir="rtl"');
    expect(screen.getByText(E.status.on)).toBeTruthy();
    expect(screen.getByText(E.fills.waitingPrograms)).toBeTruthy();
  });

  it('a preview runs no script and holds no link to follow', async () => {
    setup();
    const f = await frame(P.invitation, L.en);
    expect(f.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(f.getAttribute('srcdoc')).toContain('Start my application');
    expect(f.getAttribute('srcdoc')).not.toContain('href=');
  });

  it('says when an email is not sent: email is off, or the wording is not approved (the approval email does not wait for that)', async () => {
    setup();
    expect(await screen.findByText(E.status.off)).toBeTruthy();
    cleanup();
    settings = { familyEmailAllowed: true };
    setup();
    expect(await screen.findByText(E.status.approval)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: P.approval_digital_id }));
    expect(screen.getByText(E.status.on)).toBeTruthy();
  });
});
