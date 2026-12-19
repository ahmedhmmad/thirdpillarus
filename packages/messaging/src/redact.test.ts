import { describe, expect, it } from 'vitest';
import { redactSecrets } from './redact';

describe('redactSecrets', () => {
  const secret = 'pl4nted/Secret"value+1234';
  it('removes the value in raw, JSON-escaped, URL-encoded and base64 forms', () => {
    const text = [
      `raw ${secret}`,
      `json ${JSON.stringify({ s: secret })}`,
      `url ${encodeURIComponent(secret)}`,
      `basic ${Buffer.from(secret).toString('base64')}`,
    ].join('\n');
    const out = redactSecrets(text, [secret]);
    expect(out).not.toContain('pl4nted');
    expect(out).not.toContain(encodeURIComponent(secret));
    expect(out).not.toContain(Buffer.from(secret).toString('base64'));
    expect(out).toContain('[redacted]');
  });
  it('removes the longer secret whole when it contains a shorter one, ignores empty secrets', () => {
    expect(redactSecrets('x abcdefgh y', ['abcd', 'abcdefgh', ''])).toBe('x [redacted] y');
  });
  it('leaves text without secrets unchanged', () => {
    expect(redactSecrets('nothing here', ['zzz'])).toBe('nothing here');
  });
});
