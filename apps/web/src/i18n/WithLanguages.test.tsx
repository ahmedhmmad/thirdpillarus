import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { createI18n } from '.';
import { WithLanguages } from './WithLanguages';

describe('WithLanguages', () => {
  it('shows loading until a missing language is added, then its children', async () => {
    const i18n = createI18n('en');
    i18n.removeResourceBundle('ar', 'translation');
    render(<I18nextProvider i18n={i18n}><WithLanguages langs={['ar']}><p>{i18n.getFixedT('ar')('common.loading')}!</p></WithLanguages></I18nextProvider>);
    expect(screen.getByText(i18n.t('common.loading'))).toBeTruthy();
    expect(await screen.findByText(`${i18n.getFixedT('ar')('common.loading')}!`)).toBeTruthy();
    expect(i18n.hasResourceBundle('ar', 'translation')).toBe(true);
  });
});
