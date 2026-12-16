import type { Query } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from './client';
import { clearLocked, noteQuerySuccess, reportRefusal, useLockedRefusal } from './locked';

const LOCKED = new ApiError(423, { error: 'country_locked', params: { countryName: 'Gaza' } });
const q = (hash: string, root = 'dist', observers = 1) => ({ queryHash: hash, queryKey: [root, 'c', 'd', hash], getObserversCount: () => observers }) as unknown as Query;
describe('the shell notice is cleared by the same query only', () => {
  afterEach(() => clearLocked());
  const shown = async () => {
    const { renderHook } = await import('@testing-library/react');
    return renderHook(() => useLockedRefusal());
  };

  it('a sibling query of the same family loading does not clear it', async () => {
    const hook = await shown();
    const recipients = q('recipients');
    reportRefusal(LOCKED, recipients);
    hook.rerender();
    expect(hook.result.current).toBe(LOCKED);
    noteQuerySuccess(q('sheets'));
    noteQuerySuccess(q('funding'));
    hook.rerender();
    expect(hook.result.current).toBe(LOCKED);
  });

  it('the refused query loading again clears it', async () => {
    const hook = await shown();
    const recipients = q('recipients');
    reportRefusal(LOCKED, recipients);
    noteQuerySuccess(q('sheets'));
    noteQuerySuccess(recipients);
    hook.rerender();
    expect(hook.result.current).toBeNull();
  });

  it('a family member loading clears it once nothing shows the refused query any more (a country choice changed)', async () => {
    const hook = await shown();
    reportRefusal(LOCKED, q('gaza', 'dashboard', 0));
    noteQuerySuccess(q('egypt', 'dashboard'));
    hook.rerender();
    expect(hook.result.current).toBeNull();
  });
});
