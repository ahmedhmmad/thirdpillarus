import { describe, expect, it } from 'vitest';
import { clientIp } from './client-ip';

const req = (headers: Record<string, string>, over: { originVerified?: boolean; remote?: string } = {}) => ({
  headers, socket: { remoteAddress: over.remote ?? '10.0.0.7' }, ...(over.originVerified === undefined ? {} : { originVerified: over.originVerified }),
});

describe('clientIp', () => {
  it('uses x-bms-client-ip only when the origin secret check passed', () => {
    expect(clientIp(req({ 'x-bms-client-ip': '203.0.113.9' }, { originVerified: true }))).toBe('203.0.113.9');
    expect(clientIp(req({ 'x-bms-client-ip': '203.0.113.9' }, { originVerified: false }))).toBe('10.0.0.7');
    expect(clientIp(req({ 'x-bms-client-ip': '203.0.113.9' }))).toBe('10.0.0.7');
  });
  it('ignores x-forwarded-for', () => {
    expect(clientIp(req({ 'x-forwarded-for': '1.2.3.4' }, { originVerified: true }))).toBe('10.0.0.7');
  });
  it('falls back to the socket for a header that is not an IP address', () => {
    expect(clientIp(req({ 'x-bms-client-ip': 'not-an-ip' }, { originVerified: true }))).toBe('10.0.0.7');
    expect(clientIp(req({ 'x-bms-client-ip': '' }, { originVerified: true }))).toBe('10.0.0.7');
  });
  it('writes an IPv4-mapped peer as plain IPv4 and lower-cases IPv6', () => {
    expect(clientIp(req({}, { remote: '::ffff:198.51.100.4' }))).toBe('198.51.100.4');
    expect(clientIp(req({ 'x-bms-client-ip': '2001:DB8::1' }, { originVerified: true }))).toBe('2001:db8::1');
  });
});
