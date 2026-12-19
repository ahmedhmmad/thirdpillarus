import { describe, expect, it } from 'vitest';
import { parseAllowedRecipients, recipientNumber, senderMode } from './recipient-allowlist';

describe('recipient allowlist', () => {
  it('unset or empty is no allowlist', () => {
    expect(parseAllowedRecipients(undefined)).toBeNull();
    expect(parseAllowedRecipients(' , ')).toBeNull();
  });
  it('parses E.164 numbers, trimming spaces', () => {
    expect([...parseAllowedRecipients(' +201080093146, +972599742821 ')!]).toEqual(['+201080093146', '+972599742821']);
  });
  it('refuses to start on an entry that is not E.164, without echoing it', () => {
    expect(() => parseAllowedRecipients('+201080093146,0599742821')).toThrow(/1 of 2/);
    expect(() => parseAllowedRecipients('+201080093146,0599742821')).not.toThrow(/0599742821/);
  });
  it('compares numbers without a channel prefix', () => {
    expect(recipientNumber('whatsapp:+972599742821')).toBe('+972599742821');
    expect(recipientNumber('+201080093146')).toBe('+201080093146');
  });
  it('live needs an allowlist or an explicit all-recipients; anything else is fake', () => {
    const list = new Set(['+201080093146']);
    expect(senderMode(undefined, list, undefined)).toBe('fake');
    expect(senderMode('fake', null, 'yes')).toBe('fake');
    expect(senderMode('live', list, undefined)).toBe('live');
    expect(senderMode('live', null, undefined)).toBe('refused');
    expect(senderMode('live', null, 'true')).toBe('refused');
    expect(senderMode('live', null, 'yes')).toBe('live');
  });
});
