import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { applyDocumentLang, createI18n } from '../../i18n';
import { StaffPicker } from './StaffPicker';

const STAFF = [{ id: 'u1', name: 'Amal Saleh' }, { id: 'u2', name: 'Karim Adel' }];

function show(o: { held: boolean; chosen?: string[]; assigned?: Array<{ userId: string; nameEn: string }>; lang?: 'en' | 'ar' }) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(STAFF), { status: 200 })));
  const lang = o.lang ?? 'en';
  applyDocumentLang(lang);
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={createI18n(lang)}>
        <StaffPicker countryId="c1" held={o.held} chosen={o.chosen ?? []} assigned={o.assigned ?? []} onChange={onChange} />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return onChange;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); applyDocumentLang('en'); });

describe('the staff of a distribution', () => {
  it('says for any distribution what the list decides: the main phone and the supervisor PIN, not who records online', async () => {
    const onChange = show({ held: false });
    const group = screen.getByRole('group', { name: en.distributions.form.staff });
    expect(group.textContent).toMatch(/main phone/);
    expect(group.textContent).toMatch(/supervisor PIN/);
    expect(group.textContent).toMatch(/does not limit who can record collections online/);
    expect(group.textContent).not.toMatch(/at least one/);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Karim Adel' }));
    expect(onChange).toHaveBeenCalledWith(['u2']);
  });

  it('says for held zakat that at least one person is needed and that only they can record', () => {
    show({ held: true });
    const group = screen.getByRole('group', { name: en.distributions.form.staff });
    expect(group.textContent).toMatch(/Choose at least one/);
    expect(group.textContent).toMatch(/main phone/);
    expect(group.textContent).not.toMatch(/does not limit/);
  });

  it('keeps showing an assigned person who lost access, says so, and lets them be removed', async () => {
    const onChange = show({ held: false, chosen: ['u1', 'gone'], assigned: [{ userId: 'u1', nameEn: 'Amal Saleh' }, { userId: 'gone', nameEn: 'Sami Left' }] });
    const left = await screen.findByRole('checkbox', { name: 'Sami Left' });
    expect((left as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/no longer have access to distributions in this country/).textContent).toContain('Sami Left');
    fireEvent.click(left);
    expect(onChange).toHaveBeenCalledWith(['u1']);
  });

  it('keeps the unticked person in the list until it is saved, so a slip can be undone', async () => {
    const onChange = show({ held: false, chosen: ['u1'], assigned: [{ userId: 'u1', nameEn: 'Amal Saleh' }, { userId: 'gone', nameEn: 'Sami Left' }] });
    const left = await screen.findByRole('checkbox', { name: 'Sami Left' });
    expect((left as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText(/Untick them/)).toBeNull();
    fireEvent.click(left);
    expect(onChange).toHaveBeenCalledWith(['u1', 'gone']);
  });

  it('reads right to left in Arabic', async () => {
    show({ held: false, lang: 'ar' });
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('group', { name: ar.distributions.form.staff }).textContent).toContain('الهاتف الرئيسي');
    expect(await screen.findByRole('checkbox', { name: 'Amal Saleh' })).toBeTruthy();
  });
});
