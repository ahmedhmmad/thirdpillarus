import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { applyDocumentLang, createI18n } from '../../i18n';
import { PendingApplications } from './RecentEvents';

const row = (source: string) => ({ reviewItemId: `r-${source}`, name: 'Applicant', source, people: 3, assignedTo: null, waitingDays: 2 });

function show(sources: string[], lang: 'en' | 'ar') {
  applyDocumentLang(lang);
  return render(
    <I18nextProvider i18n={createI18n(lang)}>
      <MemoryRouter><PendingApplications rows={sources.map(row)} total={sources.length} lang={lang} /></MemoryRouter>
    </I18nextProvider>,
  );
}
afterEach(() => { cleanup(); applyDocumentLang('en'); });

describe('the Source of a pending application', () => {
  it('reads "Public link" for a family that applied through the public form, and "Invitation link" for an invited one', () => {
    show(['public_link', 'invitation', 'staff', 'import'], 'en');
    for (const label of ['Public link', 'Invitation link', 'Entered by staff', 'Imported']) expect(screen.getAllByText(new RegExp(`^${label} ·`)).length).toBe(1);
  });
  it('says it in Arabic too', () => {
    show(['public_link'], 'ar');
    expect(screen.getByText(/^رابط عام ·/)).toBeTruthy();
  });
});
