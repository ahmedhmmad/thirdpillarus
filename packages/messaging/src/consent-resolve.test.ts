import { describe, expect, it } from 'vitest';
import type { Channel, ConsentPurpose } from '@bms/shared';
import { resolveConsent, type ConsentEvent } from './consent-resolve';

const ev = (id: number, status: 'granted' | 'withdrawn', purposes: ConsentPurpose[], channels: Channel[], at: string, over: Partial<ConsentEvent> = {}): ConsentEvent =>
  ({ id, personId: 'p1', contactKey: 'p:ph1', status, purposes, channels, recordedAt: new Date(at), ...over });
const t = (channel: Channel, purpose: ConsentPurpose) => ({ personId: 'p1', contactKey: 'p:ph1', channel, purpose });

describe('resolveConsent', () => {
  it('grant digital_id after grant application_updates keeps both; withdraw whatsapp leaves sms', () => {
    const events = [
      ev(1, 'granted', ['application_updates'], ['whatsapp', 'sms'], '2026-01-01T00:00:00Z'),
      ev(2, 'granted', ['digital_id'], ['whatsapp', 'sms'], '2026-02-01T00:00:00Z'),
    ];
    expect(resolveConsent(events, t('whatsapp', 'application_updates'))).toBe('granted');
    expect(resolveConsent(events, t('whatsapp', 'digital_id'))).toBe('granted');
    events.push(ev(3, 'withdrawn', ['application_updates', 'digital_id'], ['whatsapp'], '2026-03-01T00:00:00Z'));
    expect(resolveConsent(events, t('whatsapp', 'application_updates'))).toBe('withdrawn');
    expect(resolveConsent(events, t('whatsapp', 'digital_id'))).toBe('withdrawn');
    expect(resolveConsent(events, t('sms', 'application_updates'))).toBe('granted');
    expect(resolveConsent(events, t('sms', 'digital_id'))).toBe('granted');
  });

  it('none when nothing names the tuple, another person, or another contact point', () => {
    const events = [ev(1, 'granted', ['invitation'], ['whatsapp'], '2026-01-01T00:00:00Z')];
    expect(resolveConsent(events, t('sms', 'invitation'))).toBe('none');
    expect(resolveConsent(events, t('whatsapp', 'digital_id'))).toBe('none');
    expect(resolveConsent(events, { ...t('whatsapp', 'invitation'), personId: 'p2' })).toBe('none');
    expect(resolveConsent(events, { ...t('whatsapp', 'invitation'), contactKey: 'p:ph2' })).toBe('none');
  });

  it('the newest event wins regardless of order in the list; equal times fall back to the larger id (text ids too)', () => {
    const a = ev(10, 'granted', ['invitation'], ['whatsapp'], '2026-01-01T00:00:00Z');
    const b = ev(9, 'withdrawn', ['invitation'], ['whatsapp'], '2026-01-01T00:00:00Z');
    expect(resolveConsent([b, a], t('whatsapp', 'invitation'))).toBe('granted');
    expect(resolveConsent([a, { ...b, id: '11' }], t('whatsapp', 'invitation'))).toBe('withdrawn');
    const older = ev(99, 'granted', ['invitation'], ['whatsapp'], '2025-12-31T00:00:00Z');
    expect(resolveConsent([older, b], t('whatsapp', 'invitation'))).toBe('withdrawn');
  });
});
