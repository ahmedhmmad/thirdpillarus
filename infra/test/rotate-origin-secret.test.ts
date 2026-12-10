/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from 'vitest';
// @ts-expect-error plain ESM lambda module without types
import { rotate, sync, PLACEHOLDER } from '../lambda/rotate-origin-secret/index.mjs';

const DOMAIN = 'origin.example.org';
const noSleep = async () => {};
const retryOpts = { attempts: 3, sleep: noSleep };

/** In-memory SSM (with history) and CloudFront; failUpdates makes the next N CloudFront updates throw. */
function world(opts: { ssm?: string; edge?: string | null; failUpdates?: number } = {}) {
  const w = {
    history: opts.ssm === undefined ? [] : [opts.ssm],
    edge: opts.edge === undefined ? opts.ssm : opts.edge,
    failUpdates: opts.failUpdates ?? 0,
    updates: 0,
    n: 0,
  };
  const ssm = {
    getCurrent: async () => w.history[w.history.length - 1],
    put: async (_n: string, v: string) => void w.history.push(v),
  };
  const cf = {
    getConfig: async () => ({
      etag: `E${w.updates}`,
      config: {
        Origins: { Items: [
          { Id: 's3', DomainName: 'b.s3.amazonaws.com', CustomHeaders: { Quantity: 0, Items: [] } },
          { Id: 'api', DomainName: DOMAIN, CustomHeaders: w.edge == null ? { Quantity: 0, Items: [] } : { Quantity: 1, Items: [{ HeaderName: 'x-origin-secret', HeaderValue: w.edge }] } },
        ] },
      },
    }),
    update: async (_id: string, config: any) => {
      if (w.failUpdates > 0) { w.failUpdates--; throw new Error('cf down'); }
      w.updates++;
      w.edge = config.Origins.Items[1].CustomHeaders.Items[0].HeaderValue;
    },
  };
  const deps = (extra: object = {}) => ({ ssm, cf, param: '/bms/origin-secret', distributionId: 'D', originDomain: DOMAIN, retryOpts, generate: () => `s${++w.n}`, ...extra });
  const accepted = () => w.history.slice(-2);
  return { w, deps, accepted };
}

describe('rotate', () => {
  it('writes SSM then CloudFront; only the API origin changes', async () => {
    const { w, deps, accepted } = world({ ssm: 'old' });
    expect(await rotate(deps())).toEqual({ rotated: true });
    expect(w.edge).toBe('s1');
    expect(accepted()).toEqual(['old', 's1']);
  });

  it('retries the CloudFront update with backoff', async () => {
    const { w, deps } = world({ ssm: 'old', failUpdates: 2 });
    await rotate(deps());
    expect(w.edge).toBe('s1');
  });

  it('partial failure: next run repairs instead of rotating; CloudFront never leaves {current, previous}', async () => {
    const { w, deps, accepted } = world({ ssm: 'old', failUpdates: 99 });
    await expect(rotate(deps())).rejects.toThrow('cf down'); // SSM = s1, CloudFront still old
    expect(w.history).toEqual(['old', 's1']);
    expect(accepted()).toContain(w.edge);
    w.failUpdates = 0;
    expect(await rotate(deps())).toEqual({ rotated: false, repaired: true });
    expect(w.history).toEqual(['old', 's1']); // no new SSM write
    expect(w.edge).toBe('s1');
    expect(await rotate(deps())).toEqual({ rotated: true });
    expect(accepted()).toContain(w.edge);
  });

  it('back-to-back runs (including failures) never leave CloudFront outside the accepted window', async () => {
    const { w, deps, accepted } = world({ ssm: 'v0' });
    for (let i = 0; i < 12; i++) {
      w.failUpdates = i % 3 === 0 ? 99 : 0;
      await rotate(deps()).catch(() => undefined);
      expect(accepted()).toContain(w.edge);
    }
  });
});

describe('sync (custom resource)', () => {
  it('creates the first real value when the parameter is absent or the placeholder, and pushes it', async () => {
    const a = world({ edge: PLACEHOLDER });
    expect(await sync(a.deps())).toEqual({ synced: true, created: true });
    expect(a.w.history).toEqual(['s1']);
    expect(a.w.edge).toBe('s1');
    const b = world({ ssm: PLACEHOLDER, edge: null });
    await sync(b.deps());
    expect(b.w.edge).toBe('s1');
  });

  it('restores the header from SSM current after a CloudFormation update dropped or reset it', async () => {
    const { w, deps } = world({ ssm: 'real', edge: null });
    expect(await sync(deps())).toEqual({ synced: true, created: false });
    expect(w.edge).toBe('real');
    expect(await sync(deps())).toEqual({ synced: false, created: false });
    expect(w.history).toEqual(['real']);
  });
});
