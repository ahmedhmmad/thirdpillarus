import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { IdCardPrint } from '../beneficiaries/IdCardPrint';

const CID = 'c0000000-0000-4000-8000-000000000001';
const HID = 'a2000000-0000-4000-8000-000000000001';
const HEAD = 'b0000000-0000-4000-8000-000000000001';
const SPOUSE = 'b0000000-0000-4000-8000-000000000002';
const DOC = 'e0000000-0000-4000-8000-000000000001';
const T_HEAD = 'tp1.head_0123456789abcdefghijklmnopqrstuvwxyzABCD';
const T_SPOUSE = 'tp1.spouse_0123456789abcdefghijklmnopqrstuvwxyzAB';
const PHOTO = 'data:image/png;base64,PHOTO';
const me = { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Amal', locale: 'en', isSystemAdmin: false, countries: [{ countryId: CID, code: 'EG', roles: ['case_worker'], permissions: ['records', 'records_edit', 'distributions'] }] };

// The fake QR image carries the token it was drawn from, so a test can read it back.
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async (t: string) => `data:image/png;base64,QR-${btoa(t)}`) } }));
vi.mock('../../app/workspace', () => ({ useWorkspace: () => ({ value: CID }) }));

const member = (id: string, role: string, nameEn: string, nameAr: string) => ({ id, roleInHousehold: role, nameEn, nameAr });
const photoDoc = (personId: string) => ({ id: DOC, personId, documentType: { id: 'dt', nameAr: 'صورة', nameEn: 'Portrait', area: 'general' }, status: 'uploaded', missingReason: null, contentType: 'image/jpeg', size: 10, uploadedAt: '2026-02-01T00:00:00Z' });
const holder = (personId: string, role: 'head' | 'spouse', name: string) => ({ personId, role, name });

function stub(o: { documents?: unknown[]; cards?: unknown[]; settings?: Record<string, unknown> } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const u = new URL(path, 'http://localhost');
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    switch (`${(init?.method ?? 'GET').toUpperCase()} ${u.pathname}`) {
      case 'GET /api/me': return json(me);
      case 'GET /api/countries': return json({ items: [{ id: CID, code: 'EG', nameEn: 'Egypt', nameAr: 'مصر', settings: o.settings ?? {} }], nextCursor: null });
      case `GET /api/households/${HID}`: return json({
        id: HID, refCode: 'TP-EG-00142', status: 'active', approvedAt: '2026-03-03T00:00:00Z', documents: o.documents ?? [],
        members: [member(HEAD, 'head', 'Mona Khalil', 'منى خليل'), member(SPOUSE, 'spouse', 'Omar Khalil', 'عمر خليل')],
      });
      case `POST /api/households/${HID}/family-token`: {
        const cards = o.cards ?? [{ tokenId: 't1', token: T_HEAD, ref: 'TP-EG-00142', issuedAt: '2026-12-15T00:00:00Z', holder: holder(HEAD, 'head', 'منى خليل') }];
        return json({ ...(cards[0] as object), cards }, 201);
      }
      case 'GET /api/document-types': return json({ items: [{ id: 'dt', nameEn: 'Portrait', nameAr: 'صورة', area: 'general', active: true, defaultFor: ['portrait_photo'] }], nextCursor: null });
      case `GET /api/documents/${DOC}/url`: return json({ url: PHOTO });
    }
    return json({}, 404);
  }));
}
function mount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n('en')}>
        <MemoryRouter initialEntries={[`/households/${HID}/id-card?country=${CID}`]}><Routes><Route path="/households/:id/id-card" element={<IdCardPrint />} /></Routes></MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
}
const issue = async () => {
  fireEvent.click(await screen.findByRole('button', { name: en.idCard.issue }));
  fireEvent.click(screen.getByRole('button', { name: en.idCard.confirm }));
  await screen.findAllByTestId('card-front');
};
const SPOUSE_CARDS = [
  { tokenId: 't1', token: T_HEAD, ref: 'TP-EG-00142', issuedAt: '2026-12-15T00:00:00Z', holder: holder(HEAD, 'head', 'منى خليل') },
  { tokenId: 't2', token: T_SPOUSE, ref: 'TP-EG-00142', issuedAt: '2026-12-15T00:00:00Z', holder: holder(SPOUSE, 'spouse', 'عمر خليل') },
];
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('printed card', () => {
  it('card renders at 85.6mm x 54mm', async () => {
    const css = readFileSync(resolve(__dirname, 'print.css'), 'utf8');
    const base = /\.idc \{[^}]*inline-size: (\d+)em; block-size: (\d+)em/.exec(css)!;
    expect(Math.abs(Number(base[1]) / Number(base[2]) - 85.6 / 54)).toBeLessThan(0.002);
    // On paper one em is 1/498 of the card width, so the card is exactly 85.6 mm wide
    expect(css).toMatch(new RegExp(`@media print[\\s\\S]*\\.idc \\{ font-size: calc\\(85\\.6mm / ${base[1]}\\); \\}`));
    stub();
    mount();
    await issue();
    expect(screen.getAllByTestId('card-front')[0]!.className).toContain('idc');
    expect(screen.getAllByTestId('card-back')[0]!.className).toContain('idc');
  });

  it('spouse card shows "Spouse card" / "بطاقة الزوج/الزوجة"', async () => {
    expect(en.idCard.face.spouse).toBe('Spouse card');
    expect(ar.idCard.face.spouse).toBe('بطاقة الزوج/الزوجة');
    stub({ cards: SPOUSE_CARDS });
    mount();
    await issue();
    const [head, spouse] = screen.getAllByTestId('card-front');
    expect(within(spouse!).getByText(/Spouse card/)).toBeTruthy();
    expect(within(spouse!).getByText('بطاقة الزوج/الزوجة')).toBeTruthy();
    expect(within(spouse!).getByText('Omar Khalil')).toBeTruthy();
    expect(within(head!).queryByText(/Spouse card/)).toBeNull();
    expect(within(head!).getByText(/Head of household/)).toBeTruthy();
  });

  it("QR decodes to the holder's token", async () => {
    stub({ cards: SPOUSE_CARDS });
    mount();
    await issue();
    const tokenOf = (front: HTMLElement) => atob(within(front).getByRole('img', { name: en.idCard.face.qrAlt }).getAttribute('src')!.split('QR-')[1]!);
    const [head, spouse] = screen.getAllByTestId('card-front');
    expect(tokenOf(head!)).toBe(T_HEAD);
    expect(tokenOf(spouse!)).toBe(T_SPOUSE);
    expect(document.body.textContent).not.toContain(T_HEAD);
  });

  it('printed card shows the photo when present, the initials tile otherwise', async () => {
    stub({ documents: [photoDoc(HEAD)], cards: SPOUSE_CARDS });
    mount();
    await issue();
    const [head, spouse] = screen.getAllByTestId('card-front');
    await waitFor(() => expect(within(head!).getByRole('img', { name: en.idCard.face.photoAlt }).getAttribute('src')).toBe(PHOTO));
    expect(within(spouse!).queryByRole('img', { name: en.idCard.face.photoAlt })).toBeNull();
    expect(spouse!.querySelector('.idc-initial')!.textContent).toBe('O');
  });

  it('the back carries the instructions and the country helpline', async () => {
    stub({ settings: { helpline: '+20 2 555 0100' }, cards: SPOUSE_CARDS });
    mount();
    await issue();
    const backs = screen.getAllByTestId('card-back');
    expect(backs).toHaveLength(2);
    const back = backs[1]!;
    expect(within(back).getByText(en.idCard.backFace.instructions)).toBeTruthy();
    expect(within(back).getByText(ar.idCard.backFace.instructions)).toBeTruthy();
    expect(within(back).getByText('+20 2 555 0100')).toBeTruthy();
  });
});
