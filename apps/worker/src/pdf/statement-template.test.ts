import { describe, expect, it } from 'vitest';
import { statementHtml } from './statement-template';
import { statementData } from './pdf-fixtures';

describe('statementHtml', () => {
  it('has the family ref, the person and every row, with a repeating header', () => {
    const html = statementHtml(statementData());
    expect(html).toContain('TP-EG-0042');
    expect(html).toContain('Statement');
    expect(html).toContain('<th');
    expect(html).toContain('display: table-header-group');
    expect(html).toContain('break-inside: avoid');
    expect((html.match(/<tr class="row">/g) ?? []).length).toBe(3);
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain('Dec 11, 2026, 12:30 AM');
  });
  it('escapes the person name and cells', () => {
    const html = statementHtml(statementData());
    expect(html).not.toContain('<b>One</b>');
    expect(html).toContain('Test Person &lt;b&gt;One&lt;/b&gt;');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;/td&gt;&lt;script&gt;');
  });
  it('is rtl with Latin digits in Arabic', () => {
    const html = statementHtml(statementData({ lang: 'ar' }));
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain('كشف حساب');
    expect(html.slice(html.indexOf('<body'))).not.toMatch(/[٠-٩]/);
  });
});
