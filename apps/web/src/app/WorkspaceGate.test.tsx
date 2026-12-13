import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../i18n';
import { WorkspaceGate } from './WorkspaceGate';

const show = (ui: React.ReactElement) => render(<I18nextProvider i18n={createI18n('en')}>{ui}</I18nextProvider>);

afterEach(cleanup);

describe('WorkspaceGate', () => {
  it('under All countries asks to pick a country, inside the screen page and header', () => {
    const { container } = show(<WorkspaceGate className="rv-page" title="Needs review" kind="pick" />);
    expect(container.querySelector('section.rv-page .page-header h1')?.textContent).toBe('Needs review');
    expect(container.querySelector('.empty')?.textContent).toBe(en.shell.pickCountry);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('without permission shows the error notice, the screen message or the common one', () => {
    show(<WorkspaceGate className="im-page" title="Import" kind="forbidden" forbidden="No import here" />);
    expect(screen.getByRole('alert').textContent).toBe('No import here');
    expect(screen.getByRole('alert').className).toBe('notice error');
    cleanup();
    show(<WorkspaceGate className="bn-page" eyebrow="Records" title="Beneficiaries" kind="forbidden" />);
    expect(screen.getByRole('alert').textContent).toBe(en.common.forbidden);
    expect(document.querySelector('.page-header .eyebrow')?.textContent).toBe('Records');
  });
});
