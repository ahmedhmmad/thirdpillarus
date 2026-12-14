import { useEffect } from 'react';
import { clearAccessToken } from '../auth/cognitoToken';
import { ChangePassword } from './ChangePassword';
import { TwoStep } from './TwoStep';

/** Open copies of the tab; the token is dropped once none is left (StrictMode unmounts and remounts at once). */
let open = 0;

/** Two-step sign-in and Change password. The Cognito access token lives only while this tab is open. */
export function SecurityTab() {
  useEffect(() => {
    open += 1;
    return () => {
      open -= 1;
      setTimeout(() => { if (open === 0) clearAccessToken(); }, 0);
    };
  }, []);
  return (
    <>
      <TwoStep />
      <ChangePassword />
    </>
  );
}
