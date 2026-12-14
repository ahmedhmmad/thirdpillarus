import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { clearAccessToken, getAccessToken, setAccessToken } from '../auth/cognitoToken';
import { setSignInAdapter } from '../auth/signin';
import * as cognito from './cognitoMfa';
import { TwoStep } from './TwoStep';

vi.mock('./cognitoMfa', async (importActual) => ({
  ...(await importActual<typeof import('./cognitoMfa')>()),
  associateSoftwareToken: vi.fn(),
  verifySoftwareToken: vi.fn(),
  setTotpEnabled: vi.fn(),
}));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,QR') } }));

const me = { id: 'u1', email: 'sara@example.org', name_ar: null, name_en: 'Sara', locale: 'en', isSystemAdmin: false, countries: [] };

function setup(status: { applicable: boolean; enabled: boolean } | { status: number; body: unknown }, opts: { meNever?: boolean } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    const p = new URL(path, 'http://localhost').pathname;
    if (p === '/api/me') return opts.meNever ? new Promise<Response>(() => {}) : new Response(JSON.stringify(me), { status: 200 });
    if (p === '/api/me/mfa') {
      return 'status' in status ? new Response(JSON.stringify(status.body), { status: status.status }) : new Response(JSON.stringify(status), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }));
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n('en')}>
        <MemoryRouter><TwoStep /></MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
}

const mocked = vi.mocked(cognito);
/** A token signed in for some time already (not one from a sign-in just now). */
function oldToken() {
  const t0 = Date.now();
  setAccessToken('ACCESS-TOKEN');
  vi.spyOn(Date, 'now').mockImplementation(() => t0 + 10 * 60_000);
}
let setItem: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  clearAccessToken();
  setItem = vi.spyOn(Storage.prototype, 'setItem');
});
afterEach(() => {
  // The access token is never written to storage, whatever the test did.
  for (const [, value] of setItem.mock.calls) expect(String(value)).not.toContain('ACCESS-TOKEN');
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mocked.associateSoftwareToken.mockReset();
  mocked.verifySoftwareToken.mockReset();
  mocked.setTotpEnabled.mockReset();
  setSignInAdapter(undefined);
});

describe('two-step sign-in page', () => {
  it('Google/Microsoft sign-in: explains that the account provider manages it, and offers no setup', async () => {
    setup({ applicable: false, enabled: false });
    expect(await screen.findByText(en.twoStep.notApplicable)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.twoStep.turnOn })).toBeNull();
    expect(screen.queryByRole('button', { name: en.twoStep.signInAgain })).toBeNull();
  });

  it('off, after a reload (no token in memory): offers sign in again and comes back to this page', async () => {
    const signIn = vi.fn(async () => null);
    setSignInAdapter({ signIn, resume: async () => null });
    setup({ applicable: true, enabled: false });
    expect(await screen.findByText(en.twoStep.off)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.twoStep.turnOn })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.twoStep.signInAgain }));
    expect(signIn).toHaveBeenCalledWith('/settings?tab=security');
  });

  it('off with a token: turn on shows the QR and key, then a good code turns it on', async () => {
    setAccessToken('ACCESS-TOKEN');
    mocked.associateSoftwareToken.mockResolvedValue('SECRETKEY234');
    mocked.verifySoftwareToken.mockResolvedValue(undefined);
    mocked.setTotpEnabled.mockResolvedValue(undefined);
    setup({ applicable: true, enabled: false });
    fireEvent.click(await screen.findByRole('button', { name: en.twoStep.turnOn }));
    const qr = await screen.findByAltText(en.twoStep.qrAlt);
    expect(qr.getAttribute('src')).toBe('data:image/png;base64,QR');
    const qrcode = (await import('qrcode')).default;
    expect(qrcode.toDataURL).toHaveBeenCalledWith('otpauth://totp/Third%20Pillar:sara%40example.org?secret=SECRETKEY234&issuer=Third%20Pillar', expect.anything());
    expect(screen.getByText('SECRETKEY234')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en.twoStep.code), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: en.twoStep.verify }));
    expect(await screen.findByText(en.twoStep.turnedOn)).toBeTruthy();
    expect(mocked.verifySoftwareToken).toHaveBeenCalledWith('ACCESS-TOKEN', '123456');
    expect(mocked.setTotpEnabled).toHaveBeenCalledWith('ACCESS-TOKEN', true);
    expect(screen.getByText(en.twoStep.on)).toBeTruthy();
    // the token is dropped after the change: another change needs a new sign-in
    expect(getAccessToken()).toBeNull();
    expect(screen.getByRole('button', { name: en.twoStep.signInAgain })).toBeTruthy();
  });

  it('turn on waits for the account to load (no empty QR label)', async () => {
    setAccessToken('ACCESS-TOKEN');
    setup({ applicable: true, enabled: false }, { meNever: true });
    const btn = await screen.findByRole('button', { name: en.twoStep.turnOn });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it('code accepted but the last step failed: says so, and a retry only finishes the last step', async () => {
    setAccessToken('ACCESS-TOKEN');
    mocked.associateSoftwareToken.mockResolvedValue('SECRETKEY234');
    mocked.verifySoftwareToken.mockResolvedValue(undefined);
    mocked.setTotpEnabled.mockRejectedValueOnce(new cognito.CognitoError('InternalErrorException')).mockResolvedValueOnce(undefined);
    setup({ applicable: true, enabled: false });
    fireEvent.click(await screen.findByRole('button', { name: en.twoStep.turnOn }));
    fireEvent.change(await screen.findByLabelText(en.twoStep.code), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: en.twoStep.verify }));
    expect(await screen.findByText(en.twoStep.err.lastStep)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.twoStep.verify }));
    expect(await screen.findByText(en.twoStep.turnedOn)).toBeTruthy();
    expect(mocked.verifySoftwareToken).toHaveBeenCalledTimes(1);
    expect(mocked.setTotpEnabled).toHaveBeenCalledTimes(2);
  });

  it('closing the page drops the access token', async () => {
    setAccessToken('ACCESS-TOKEN');
    const view = setup({ applicable: true, enabled: false });
    await screen.findByRole('button', { name: en.twoStep.turnOn });
    view.unmount();
    await waitFor(() => expect(getAccessToken()).toBeNull());
  });

  it('a wrong code shows the bad-code text and keeps the setup open', async () => {
    setAccessToken('ACCESS-TOKEN');
    mocked.associateSoftwareToken.mockResolvedValue('SECRETKEY234');
    mocked.verifySoftwareToken.mockRejectedValue(new cognito.CognitoError('CodeMismatchException'));
    setup({ applicable: true, enabled: false });
    fireEvent.click(await screen.findByRole('button', { name: en.twoStep.turnOn }));
    fireEvent.change(await screen.findByLabelText(en.twoStep.code), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: en.twoStep.verify }));
    expect(await screen.findByText(en.twoStep.err.badCode)).toBeTruthy();
    expect(screen.getByLabelText(en.twoStep.code)).toBeTruthy();
    expect(screen.getByAltText(en.twoStep.qrAlt)).toBeTruthy();
    expect(mocked.setTotpEnabled).not.toHaveBeenCalled();
  });

  it('an expired token asks to sign in again', async () => {
    oldToken();
    mocked.associateSoftwareToken.mockRejectedValue(new cognito.CognitoError('NotAuthorizedException'));
    setSignInAdapter({ signIn: vi.fn(async () => null), resume: async () => null });
    setup({ applicable: true, enabled: false });
    fireEvent.click(await screen.findByRole('button', { name: en.twoStep.turnOn }));
    expect(await screen.findByText(en.twoStep.err.signInAgain)).toBeTruthy();
    expect(screen.getByRole('button', { name: en.twoStep.signInAgain })).toBeTruthy();
  });

  it('refused right after signing in again: a plain error, not another sign-in loop', async () => {
    setAccessToken('ACCESS-TOKEN'); // just obtained
    mocked.associateSoftwareToken.mockRejectedValue(new cognito.CognitoError('NotAuthorizedException'));
    setup({ applicable: true, enabled: false });
    fireEvent.click(await screen.findByRole('button', { name: en.twoStep.turnOn }));
    expect(await screen.findByText(en.twoStep.err.generic)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.twoStep.signInAgain })).toBeNull();
  });

  it('on: turn off asks to confirm, then turns it off', async () => {
    setAccessToken('ACCESS-TOKEN');
    mocked.setTotpEnabled.mockResolvedValue(undefined);
    setup({ applicable: true, enabled: true });
    expect(await screen.findByText(en.twoStep.on)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.twoStep.turnOff }));
    expect(mocked.setTotpEnabled).not.toHaveBeenCalled();
    expect(screen.getByText(en.twoStep.confirmOff)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.twoStep.confirmOffYes }));
    await waitFor(() => expect(mocked.setTotpEnabled).toHaveBeenCalledWith('ACCESS-TOKEN', false));
    expect(await screen.findByText(en.twoStep.turnedOff)).toBeTruthy();
    expect(screen.getByText(en.twoStep.off)).toBeTruthy();
    expect(getAccessToken()).toBeNull();
  });

  it('no account record (404) shows the two-step text, not the users-page text', async () => {
    setup({ status: 404, body: { error: 'user_not_found', message: 'User not found' } });
    expect(await screen.findByText(en.twoStep.err.noRecord)).toBeTruthy();
    expect(screen.queryByText(en.users.err.userNotFound)).toBeNull();
  });

  it('a status refusal shows its text by code, never the code', async () => {
    setup({ status: 502, body: { error: 'identity_provider_unavailable', message: 'The identity provider failed' } });
    expect(await screen.findByText(en.users.err.idpUnavailable)).toBeTruthy();
    expect(screen.queryByText(/identity_provider_unavailable/)).toBeNull();
  });
});
