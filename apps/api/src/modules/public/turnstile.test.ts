import { describe, expect, it } from 'vitest';
import { FakeTurnstile, LiveTurnstile, TEST_TURNSTILE_TOKEN, turnstileMode } from './turnstile';

const live = (secret: string | null, reply: () => Promise<{ ok: boolean; json(): Promise<unknown> }>) =>
  new LiveTurnstile({ current: () => Promise.resolve({ turnstileSecret: secret }) }, reply);
const ok = (body: unknown, good = true) => () => Promise.resolve({ ok: good, json: () => Promise.resolve(body) });

describe('which human check runs', () => {
  it('only test and development may use the fake; everything else, TURNSTILE_MODE or not, is live', () => {
    expect(turnstileMode({ NODE_ENV: 'test' })).toBe('fake');
    expect(turnstileMode({ NODE_ENV: 'development' })).toBe('fake');
    expect(turnstileMode({ NODE_ENV: 'test', TURNSTILE_MODE: 'live' })).toBe('live');
    expect(turnstileMode({ NODE_ENV: 'production' })).toBe('live');
    expect(turnstileMode({ NODE_ENV: 'production', TURNSTILE_MODE: 'fake' })).toBe('live');
    expect(turnstileMode({ NODE_ENV: 'staging' })).toBe('live');
    expect(turnstileMode({})).toBe('live');
  });
});

describe('LiveTurnstile', () => {
  it('ok only on success true', async () => {
    expect(await live('s', ok({ success: true })).verify('t', '1.2.3.4')).toBe('ok');
    expect(await live('s', ok({ success: false, 'error-codes': ['timeout-or-duplicate'] })).verify('t', '1.2.3.4')).toBe('failed');
    expect(await live('s', ok({})).verify('t', 'unknown')).toBe('failed');
  });
  it('no secret, a refused secret, a Cloudflare failure or a network error is unavailable, never ok', async () => {
    expect(await live(null, ok({ success: true })).verify('t', 'x')).toBe('unavailable');
    expect(await live('s', ok({ success: false, 'error-codes': ['invalid-input-secret'] })).verify('t', 'x')).toBe('unavailable');
    expect(await live('s', ok({}, false)).verify('t', 'x')).toBe('unavailable');
    expect(await live('s', () => Promise.reject(new Error('down'))).verify('t', 'x')).toBe('unavailable');
    const broken = new LiveTurnstile({ current: () => Promise.reject(new Error('store down')) });
    expect(await broken.verify('t', 'x')).toBe('unavailable');
  });
});

describe('FakeTurnstile', () => {
  it('the bare test token passes, a suffixed one passes once, anything else fails', async () => {
    const f = new FakeTurnstile();
    expect(await f.verify(TEST_TURNSTILE_TOKEN)).toBe('ok');
    expect(await f.verify(TEST_TURNSTILE_TOKEN)).toBe('ok');
    expect(await f.verify(`${TEST_TURNSTILE_TOKEN}#a`)).toBe('ok');
    expect(await f.verify(`${TEST_TURNSTILE_TOKEN}#a`)).toBe('failed');
    expect(await f.verify('nope')).toBe('failed');
  });
});
