import { describe, expect, it } from 'vitest';
import { esc } from './esc';

describe('esc', () => {
  it('escapes markup characters', () => {
    expect(esc('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(esc('</td>')).toBe('&lt;/td&gt;');
    expect(esc(`a "b" 'c' & d`)).toBe('a &quot;b&quot; &#39;c&#39; &amp; d');
  });
  it('escapes ampersands once and handles numbers and nullish values', () => {
    expect(esc('&amp;')).toBe('&amp;amp;');
    expect(esc(12)).toBe('12');
    expect(esc(null)).toBe('');
    expect(esc(undefined)).toBe('');
  });
});
