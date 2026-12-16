import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { apiErrorText } from '../../api/error-text';
import { clearLocked, useLockedRefusal } from '../../api/locked';
import { createI18n } from '../../i18n';
import { ReversalRequest } from './ReversalRequest';

function ShellNotice() {
  const { t } = useTranslation();
  const locked = useLockedRefusal();
  return locked ? <p role="status">{apiErrorText(locked, t)}</p> : null;
}
afterEach(() => { cleanup(); clearLocked(); vi.unstubAllGlobals(); });

describe('a reversal request in a locked country', () => {
  it('hands the lock to the shell notice and shows no generic failure or second copy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'country_locked', params: { countryName: 'Egypt' } }), { status: 423 })));
    render(<I18nextProvider i18n={createI18n('en')}><ShellNotice /><ReversalRequest eventIds={['e1']} countryId="c1" held={false} onClose={() => {}} onDone={() => {}} /></I18nextProvider>);
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'wrong family was served' } });
    fireEvent.click(screen.getByRole('button', { name: en.reversal.submit }));
    await waitFor(() => expect(screen.getAllByText(/Egypt is locked/)).toHaveLength(1));
    expect(screen.getByRole('status').textContent).toContain('Egypt is locked');
    expect(document.querySelectorAll('.notice.error')).toHaveLength(0);
  });
});
