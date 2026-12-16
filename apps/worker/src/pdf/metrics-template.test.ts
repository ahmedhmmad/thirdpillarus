import { describe, expect, it } from 'vitest';
import { metricsHtml } from './metrics-template';
import { dashboardData, LONG_NAME_EN, uuid } from './pdf-fixtures';

describe('metricsHtml', () => {
  it('ar gives rtl markup and Latin digits', () => {
    const html = metricsHtml(dashboardData({ lang: 'ar' }));
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain('التقارير'); // footer line in Arabic
    const body = html.slice(html.indexOf('<body'));
    expect(body).not.toMatch(/[٠-٩]/);
    expect(body).toMatch(/412/); // active families, Latin digits
  });

  it('en is ltr, has the footer line, the title and the font css', () => {
    const html = metricsHtml(dashboardData());
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain('Reports show totals only, never names or personal details.');
    expect(html).toContain('Metrics report');
    expect(html).toContain("font-family:'IBM Plex Sans Arabic'");
    expect(html).toContain('data:font/woff2;base64,');
  });

  it('shows only the chosen sections, each with its scope label', () => {
    const one = metricsHtml(dashboardData({ sections: ['people_served'] }));
    expect(one).toContain('data-section="people_served"');
    for (const s of ['key_figures', 'applications', 'assistance']) expect(one).not.toContain(`data-section="${s}"`);
    expect(one).toMatch(/data-section="people_served"[\s\S]*?class="scope">Dec 1, 2026 – Dec 10, 2026</);
    const all = metricsHtml(dashboardData());
    expect(all).toMatch(/data-section="key_figures"[\s\S]*?class="scope">Now</);
    expect(all).toMatch(/data-section="applications"[\s\S]*?class="scope">Now</); // the pending count is current
  });

  it('adds the pending-rate note when events are pending, and gross, reversed and net when reversals exist', () => {
    const html = metricsHtml(dashboardData({ pending: 3, reversals: true }));
    expect(html).toContain('<span class="num">3</span> events pending a rate, not included in USD totals');
    expect(html).toContain('Gross');
    expect(html).toContain('Reversed');
    expect(html).toContain('Net');
    expect(html).toContain('$86,420.00'); // gross
    expect(html).toContain('$1,200.50'); // reversed
    expect(html).toContain('$85,219.50'); // net
    const none = metricsHtml(dashboardData({ pending: 0, reversals: false }));
    expect(none).not.toContain('pending a rate');
    expect(none).not.toContain('Reversed');
  });

  it('says what the figures mean: reversals recorded in this period, reach without reversed aid, exact amounts', () => {
    const en = metricsHtml(dashboardData({ reversals: true }));
    expect(en).toContain('Reversed (recorded in this period)');
    expect(en).toContain('Reversal events (recorded in this period)');
    expect(en).toContain('People reached do not include aid that was later reversed.');
    expect(en).toContain('Amounts are exact; the dashboard rounds to whole units.');
    const ar = metricsHtml(dashboardData({ lang: 'ar', reversals: true }));
    expect(ar).toContain('المعكوس (المسجَّل في هذه الفترة)');
    expect(ar).toContain('لا يشمل عدد من وصلتهم المساعدة ما عُكس منها لاحقًا.');
    expect(ar).toContain('المبالغ هنا دقيقة');
    // the exact-amounts line is only where amounts are shown
    expect(metricsHtml(dashboardData({ sections: ['people_served'] }))).not.toContain('Amounts are exact');
  });

  it('shows averages with one decimal, as the dashboard does (4.0 not 4)', () => {
    const html = metricsHtml(dashboardData({ sections: ['applications'] }));
    expect(html).toContain('<span class="num">4.5</span> days'); // approved
    expect(html).toContain('<span class="num">9.0</span> days'); // waiting list: exactly 9
    expect(html).toContain('<span class="num">0.0</span> days'); // denied: three decisions, no time
  });

  it('isolates every amount and count inside Arabic sentences as a left-to-right span', () => {
    const html = metricsHtml(dashboardData({ lang: 'ar', pending: 3, reversals: true }));
    const body = html.slice(html.indexOf('<body'));
    for (const amount of ['$86,420.00', '$1,200.50', '$85,219.50']) expect(body).toContain(`<span class="num">${amount}</span>`);
    expect(body).toContain('<span class="num">3</span> عملية بانتظار');
    expect(body).toContain('<span class="num">17</span> عمرهم غير معروف');
    expect(body).toContain('<span class="num">4.5</span> يومًا');
    expect(html).toMatch(/\.num\{[^}]*unicode-bidi:isolate/);
  });

  it('lists one range per country when the ranges differ', () => {
    const diff = metricsHtml(dashboardData({ sameRange: false }));
    expect(diff).toContain('class="ranges"');
    expect(diff).toContain('Dec 1, 2026 – Dec 9, 2026');
    const same = metricsHtml(dashboardData({ sameRange: true }));
    expect(same).not.toContain('class="ranges"');
  });

  it('shows the as-of time in the display time zone', () => {
    // 22:30Z on 10 Dec is 00:30 on 11 Dec in Cairo, and 17:30 on 10 Dec in New York
    expect(metricsHtml(dashboardData({ displayTimeZone: 'Africa/Cairo' }))).toContain('Dec 11, 2026, 12:30 AM');
    expect(metricsHtml(dashboardData({ displayTimeZone: 'America/New_York' }))).toContain('Dec 10, 2026, 5:30 PM');
  });

  it('renders an empty country with a dash for averages and never NaN', () => {
    const html = metricsHtml(dashboardData({ zero: true }));
    expect(html.slice(html.indexOf('<body'))).not.toMatch(/NaN|Infinity|undefined|null/); // not the base64 font data
    expect(html).toContain('—');
    expect(html).toContain('No data for this period.');
  });

  it('keeps a 60-character program name whole, in a cell that may wrap', () => {
    expect(LONG_NAME_EN).toHaveLength(60);
    const html = metricsHtml(dashboardData());
    expect(html).toContain(LONG_NAME_EN);
    expect(html).toMatch(/\.wrap\{[^}]*overflow-wrap: anywhere/);
    expect(html).toContain(`<td class="wrap">${LONG_NAME_EN}</td>`);
  });

  it('escapes a hostile program name', () => {
    const html = metricsHtml(dashboardData({ firstProgramName: '</td><script>alert(1)</script>' }));
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('contains no id, name, reference or phone', () => {
    const html = metricsHtml(dashboardData({ programs: 5, sameRange: false }));
    expect(html).not.toContain(uuid(100));
    expect(html).not.toContain(uuid(1));
    expect(html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
    expect(html).not.toMatch(/TP-[A-Z]{2}-\d+|\+20\d{6,}|@example\./);
  });

  it('bars never exceed 100 percent', () => {
    const widths = [...metricsHtml(dashboardData({ programs: 30 })).matchAll(/class="bar" style="width:([\d.]+)%/g)].map((m) => Number(m[1]));
    expect(widths.length).toBeGreaterThan(30);
    for (const w of widths) { expect(w).toBeGreaterThanOrEqual(0); expect(w).toBeLessThanOrEqual(100); }
  });
});
