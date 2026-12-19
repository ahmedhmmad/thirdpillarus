import { describe, expect, it } from 'vitest';
import { maskPhone } from './mask-phone';

describe('maskPhone', () => {
  it('shows the calling code, two digits and the last four', () => {
    expect(maskPhone('+970591234412')).toBe('+970 59 ••• 4412');
    expect(maskPhone('+201001234567')).toBe('+20 10 ••• 4567');
  });
  it('never shows the middle of the number', () => {
    expect(maskPhone('+970591234412')).not.toContain('1234');
  });
  it('short and missing numbers show little or nothing', () => {
    expect(maskPhone(null)).toBeNull();
    expect(maskPhone('+97012')).toBe('••••');
    expect(maskPhone('+97059123')).toBe('+970 ••• 23');
  });
});
