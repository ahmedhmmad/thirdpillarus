/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';
// @ts-expect-error plain ESM lambda module without types
import { rotate } from '../lambda/rotate-origin-secret/index.mjs';

function fakes() {
  const calls: string[] = [];
  const ssm = {
    put: vi.fn(async (name: string, value: string) => void calls.push(`ssm:${name}:${value}`)),
  };
  const cf = {
    getConfig: vi.fn(async () => ({
      etag: 'E1',
      config: {
        Origins: { Items: [
          { Id: 's3', DomainName: 'b.s3.amazonaws.com', CustomHeaders: { Quantity: 0, Items: [] } },
          { Id: 'api', DomainName: 'origin.example.org', CustomHeaders: { Quantity: 1, Items: [{ HeaderName: 'x-origin-secret', HeaderValue: 'old' }] } },
        ] },
      },
    })),
    update: vi.fn(async () => void calls.push('cf:update')),
  };
  return { ssm, cf, calls };
}

describe('rotate-origin-secret', () => {
  it('writes SSM (keeping history) before updating CloudFront, only on the secret header', async () => {
    const { ssm, cf, calls } = fakes();
    const out = await rotate({ ssm, cf, param: '/bms/origin-secret', distributionId: 'D1', generate: () => 'new-secret' });
    expect(calls).toEqual(['ssm:/bms/origin-secret:new-secret', 'cf:update']);
    const [id, config, etag] = cf.update.mock.calls[0] as unknown as [string, any, string];
    expect(id).toBe('D1');
    expect(etag).toBe('E1');
    expect(config.Origins.Items[1].CustomHeaders.Items[0].HeaderValue).toBe('new-secret');
    expect(config.Origins.Items[0].CustomHeaders.Quantity).toBe(0);
    expect(out).toEqual({ rotated: true });
  });

  it('does not touch CloudFront if the SSM write fails, and fails if no origin carries the header', async () => {
    const f = fakes();
    f.ssm.put.mockRejectedValueOnce(new Error('denied'));
    await expect(rotate({ ...f, param: 'p', distributionId: 'D', generate: () => 'x' })).rejects.toThrow('denied');
    expect(f.cf.update).not.toHaveBeenCalled();

    const g = fakes();
    g.cf.getConfig.mockResolvedValueOnce({ etag: 'E', config: { Origins: { Items: [{ Id: 's3', CustomHeaders: { Quantity: 0, Items: [] } }] } } });
    await expect(rotate({ ...g, param: 'p', distributionId: 'D', generate: () => 'x' })).rejects.toThrow(/x-origin-secret/);
    expect(g.cf.update).not.toHaveBeenCalled();
  });

  it('generates a 256-bit hex secret by default', async () => {
    const { ssm, cf } = fakes();
    await rotate({ ssm, cf, param: 'p', distributionId: 'D' });
    expect(ssm.put.mock.calls[0][1]).toMatch(/^[0-9a-f]{64}$/);
  });
});
