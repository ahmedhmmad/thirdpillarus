import { describe, expect, it } from 'vitest';
import { startMessagingConfig } from './messaging-boot';

describe('startMessagingConfig', () => {
  it('a failing start is logged and reported, not thrown, so the worker keeps its other jobs', async () => {
    const logs: Array<Record<string, unknown>> = [];
    const ok = await startMessagingConfig({ start: () => Promise.reject(new Error('AccessDenied kms')) }, (l) => void logs.push(l));
    expect(ok).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: 'messaging.config_start_failed' });
  });
  it('true when it starts, false when there is no cache', async () => {
    expect(await startMessagingConfig({ start: async () => undefined }, () => undefined)).toBe(true);
    expect(await startMessagingConfig(undefined, () => undefined)).toBe(false);
  });
});
