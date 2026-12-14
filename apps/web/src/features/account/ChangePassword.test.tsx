import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { clearAccessToken, getAccessToken, setAccessToken } from '../auth/cognitoToken';
import { setSignInAdapter } from '../auth/signin';
import { ChangePassword } from './ChangePassword';
import * as cognito from './cognitoMfa';

vi.mock('./cognitoMfa', async (importActual) => ({
  ...(await importActual<typeof import('./cognitoMfa')>()),
  changePassword: vi.fn(),
}));
const mocked = vi.mocked(cognito);
const GOOD = 'Str0ng!Passw0rd';

function setup(applicable = true, lang: 'en' | 'ar' = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['me', 'mfa'], { applicable, enabled: false });
  return render(
    <QueryClientProvider client={qc}>
      <I18nextProvider i18n={createI18n(lang)}><ChangePassword /></I18nextProvider>
    </QueryClientProvider>,
  );
}
const fill = (cur: string, next: string, confirm: string) => {
  fireEvent.change(screen.getByLabelText(en.settings.password.current), { target: { value: cur } });
  fireEvent.change(screen.getByLabelText(en.settings.password.next), { target: { value: next } });
  fireEvent.change(screen.getByLabelText(en.settings.password.confirm), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: en.settings.password.submit }));
};
function oldToken() {
  const t0 = Date.now();
  setAccessToken('ACCESS-TOKEN');
  vi.spyOn(Date, 'now').mockImplementation(() => t0 + 10 * 60_000);
}
let setItem: ReturnType<typeof vi.spyOn>;
beforeEach(() => { clearAccessToken(); setItem = vi.spyOn(Storage.prototype, 'setItem'); mocked.changePassword.mockReset(); });
afterEach(() => {
  for (const [, value] of setItem.mock.calls) expect(String(value)).not.toContain('ACCESS-TOKEN');
  cleanup(); vi.restoreAllMocks(); setSignInAdapter(undefined);
});

describe('Change password', () => {
  it('a failed status lookup shows an error notice, not an empty card', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><ChangePassword /></I18nextProvider></QueryClientProvider>);
    expect((await screen.findByRole('alert')).textContent).toBe(en.common.error);
    vi.unstubAllGlobals();
  });

  it('Google/Microsoft sign-in: explains that the account provider manages the password, no form', () => {
    setup(false);
    expect(screen.getByText(en.settings.password.notApplicable)).toBeTruthy();
    expect(screen.queryByLabelText(en.settings.password.current)).toBeNull();
  });

  it('no token in memory: offers to sign in again and comes back to the Security tab', () => {
    const signIn = vi.fn(async () => null);
    setSignInAdapter({ signIn, resume: async () => null });
    setup();
    expect(screen.queryByLabelText(en.settings.password.current)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.settings.password.signInAgain }));
    expect(signIn).toHaveBeenCalledWith('/settings?tab=security');
  });

  it('shows the policy hint, and blocks a confirmation that does not match without calling Cognito', () => {
    setAccessToken('ACCESS-TOKEN');
    setup();
    expect(screen.getByText(en.settings.password.policy)).toBeTruthy();
    fill('Old!Passw0rd12', GOOD, GOOD + 'x');
    expect(screen.getByText(en.settings.password.err.mismatch)).toBeTruthy();
    expect(mocked.changePassword).not.toHaveBeenCalled();
  });

  it('a new password that breaks the rule is refused before Cognito, saying the rule', () => {
    setAccessToken('ACCESS-TOKEN');
    setup();
    fill('Old!Passw0rd12', 'short', 'short');
    expect(screen.getByText(en.settings.password.err.policy)).toBeTruthy();
    expect(mocked.changePassword).not.toHaveBeenCalled();
  });

  it('success: calls Cognito with the token, drops the token and the fields, says so', async () => {
    setAccessToken('ACCESS-TOKEN');
    mocked.changePassword.mockResolvedValue(undefined);
    setup();
    fill('Old!Passw0rd12', GOOD, GOOD);
    expect(await screen.findByText(en.settings.password.done)).toBeTruthy();
    expect(mocked.changePassword).toHaveBeenCalledWith('ACCESS-TOKEN', 'Old!Passw0rd12', GOOD);
    expect(getAccessToken()).toBeNull();
    expect(screen.queryByDisplayValue(GOOD)).toBeNull();
  });

  const cases: Array<[string, boolean, 'wrong' | 'policy' | 'notAccepted' | 'tooMany' | 'signInAgain' | 'generic']> = [
    ['NotAuthorizedException', true, 'wrong'],
    ['NotAuthorizedException', false, 'signInAgain'],
    ['InvalidPasswordException', true, 'policy'],
    ['LimitExceededException', true, 'tooMany'],
    ['TooManyRequestsException', true, 'tooMany'],
    ['InvalidParameterException', true, 'notAccepted'],
    ['InternalErrorException', true, 'generic'],
  ];
  for (const lang of ['en', 'ar'] as const) {
    for (const [type, fresh, key] of cases) {
      it(`${type} (${fresh ? 'fresh' : 'old'} token) in ${lang} says the ${key} text`, async () => {
        if (fresh) setAccessToken('ACCESS-TOKEN'); else oldToken();
        mocked.changePassword.mockRejectedValue(new cognito.CognitoError(type));
        setup(true, lang);
        const T = (lang === 'ar' ? ar : en) as typeof en;
        fireEvent.change(screen.getByLabelText(T.settings.password.current), { target: { value: 'Old!Passw0rd12' } });
        fireEvent.change(screen.getByLabelText(T.settings.password.next), { target: { value: GOOD } });
        fireEvent.change(screen.getByLabelText(T.settings.password.confirm), { target: { value: GOOD } });
        fireEvent.click(screen.getByRole('button', { name: T.settings.password.submit }));
        expect((await screen.findByRole('alert')).textContent).toContain(T.settings.password.err[key]);
        if (key === 'signInAgain') await waitFor(() => expect(getAccessToken()).toBeNull());
        else expect(getAccessToken()).toBe('ACCESS-TOKEN'); // a wrong password keeps the token for another try
      });
    }
  }
});
