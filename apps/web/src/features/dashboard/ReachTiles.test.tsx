import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ReachTiles } from './ReachTiles';

const D = en.dashboard.reach;
const reach = { month: '2026-12', countries: [], combined: { messagesSent: 12, messagesFailed: 3, spendUsd: 4.5, invitationsSent: 7, invitationsSubmitted: 2, publicApplicationsAwaiting: 5 } };
afterEach(cleanup);

describe('Dashboard messaging tiles', () => {
  it('shows the six figures with links to where they are handled', () => {
    render(<I18nextProvider i18n={createI18n('en')}><MemoryRouter><ReachTiles reach={reach} lang="en" /></MemoryRouter></I18nextProvider>);
    const tile = (label: string) => screen.getByText(label).closest('.dash-kpi')!;
    expect(tile(D.messagesSent).textContent).toContain('12');
    expect(tile(D.messagesFailed).textContent).toContain('3');
    expect(tile(D.spend).textContent).toContain('$4.50');
    expect(tile(D.invitationsSent).textContent).toContain('7');
    expect(tile(D.invitationsSubmitted).textContent).toContain('2');
    expect(tile(D.publicAwaiting).textContent).toContain('5');
    expect(screen.getByRole('link', { name: D.openQueue }).getAttribute('href')).toBe('/review?kind=application');
    expect(screen.getByRole('link', { name: D.openMessages }).getAttribute('href')).toBe('/messages?tab=attention');
  });
});
