import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Attention } from './Attention';
import { ByTag, OutsideAid } from './InsightsBlocks';

afterEach(cleanup);
const wrap = (ui: React.ReactNode) => render(<I18nextProvider i18n={createI18n('en')}><MemoryRouter>{ui}</MemoryRouter></I18nextProvider>);
const attention = {
  openReview: { application: 0, missing_documents: 0, safeguarding_visit: 0, zakat_review: 0 },
  assistanceNeedsReview: 0, duplicates: 0, pendingRateEvents: 0, reversalRequests: 0, distributionsWithoutSheet: 0, messageProblems: 0,
} as never;

describe('Dashboard 5b blocks', () => {
  it('By tag lists each tag with its count, and says so when no one is tagged', () => {
    const { unmount } = wrap(<ByTag lang="en" rows={[{ key: 'widow', name: 'Widow', people: 12 }, { key: 'orphan', name: 'Orphan', people: 5 }]} />);
    const block = screen.getByTestId('by-tag');
    expect(block.textContent).toContain('Widow');
    expect(block.textContent).toContain('12');
    expect(block.querySelectorAll('.dash-share')).toHaveLength(2);
    unmount();
    wrap(<ByTag lang="en" rows={[]} />);
    expect(screen.getByText(en.dashboard.byTag.none)).toBeTruthy();
  });

  it('Outside aid reported: no-money tiles, by-type households, its own range pills and the review link', () => {
    const range = (households: number, total: number, orgs: number, people: number, byType: Array<{ type: string; households: number }>) =>
      ({ households, totalHouseholds: total, organisations: orgs, people, byType });
    wrap(<OutsideAid lang="en" aid={{ households: 132, entries: 301,
      year: range(214, 1046, 37, 1036, [{ type: 'Food parcels', households: 126 }, { type: 'Cash', households: 71 }]),
      all: range(389, 1180, 58, 1842, [{ type: 'Food parcels', households: 230 }]) }} />);
    const block = screen.getByTestId('outside-aid');
    expect(block.textContent).toContain(en.dashboard.outsideAid.households);
    expect(block.textContent).toContain('214');
    expect(block.textContent).toContain('20%'); // 214 of 1,046
    expect(block.textContent).toContain('1,036');
    expect(block.textContent).toContain('37');
    expect(block.textContent).toContain('132');
    expect(block.textContent).toContain('126 households');
    expect(block.textContent).not.toMatch(/\$/);
    expect(screen.getByRole('link', { name: en.dashboard.outsideAid.review }).getAttribute('href')).toBe('/review');
    const all = screen.getByRole('button', { name: en.dashboard.outsideAid.ranges.all });
    expect(all.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(all);
    expect(all.getAttribute('aria-pressed')).toBe('true');
    expect(block.textContent).toContain('389');
    expect(block.textContent).toContain('33%'); // 389 of 1,180
    expect(block.textContent).toContain('230 households');
    expect(block.textContent).not.toContain('Cash');
  });

  it('Possible same home is a row of Needs attention that opens the matches, and counts in the heading', () => {
    wrap(<Attention attention={attention} lang="en" sameHome={3} canOpenHomeMatches />);
    const link = screen.getByRole('link', { name: new RegExp(en.dashboard.attention.possibleSameHome) });
    expect(link.getAttribute('href')).toBe('/home-matches');
    expect(link.textContent).toContain('3');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('3 items waiting');
  });

  it('Possible same home is plain text, not a link, for users who cannot open the matches', () => {
    wrap(<Attention attention={attention} lang="en" sameHome={3} />);
    expect(screen.getByText(en.dashboard.attention.possibleSameHome)).toBeTruthy();
    expect(screen.queryByRole('link', { name: new RegExp(en.dashboard.attention.possibleSameHome) })).toBeNull();
  });

  it('Possible same home shows no row when there are none', () => {
    wrap(<Attention attention={attention} lang="en" sameHome={0} />);
    expect(screen.queryByText(en.dashboard.attention.possibleSameHome)).toBeNull();
  });
});
