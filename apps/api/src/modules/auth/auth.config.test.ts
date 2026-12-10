import { describe, expect, it } from 'vitest';
import { buildCookie, cookieDomainFromEnv } from './auth.config';

describe('cookie settings', () => {
  it('is host-only by default and always Secure', () => {
    expect(cookieDomainFromEnv({})).toBeUndefined();
    expect(buildCookie('bms_session', 't', { httpOnly: true })).toBe('bms_session=t; Path=/; HttpOnly; Secure; SameSite=Lax');
    expect(buildCookie('bms_csrf', '', { httpOnly: false, maxAge: 0 })).toBe('bms_csrf=; Path=/; Secure; SameSite=Lax; Max-Age=0');
  });

  it('adds a configured Domain', () => {
    const domain = cookieDomainFromEnv({ COOKIE_DOMAIN: 'app.example.org' });
    expect(buildCookie('bms_session', 't', { httpOnly: true, domain })).toBe('bms_session=t; Path=/; Domain=app.example.org; HttpOnly; Secure; SameSite=Lax');
  });

  it('rejects an invalid COOKIE_DOMAIN', () => {
    expect(() => cookieDomainFromEnv({ COOKIE_DOMAIN: 'bad domain; x' })).toThrow(/COOKIE_DOMAIN/);
    expect(() => cookieDomainFromEnv({ COOKIE_DOMAIN: 'localhost' })).toThrow(/COOKIE_DOMAIN/);
  });
});
