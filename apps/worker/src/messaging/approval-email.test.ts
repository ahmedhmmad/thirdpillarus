import { describe, expect, it } from 'vitest';
import { renderApprovalEmail } from './approval-email';

const base = { firstName: 'Fatima', refCode: 'TP-GZ-00418', link: 'https://bms.example.org/id#tp1.ABC_def-123', orgShortName: 'Third Pillar' };

describe('approval email', () => {
  it('English: LTR, the family ID, a button with the link, neutral content only', () => {
    const m = renderApprovalEmail({ ...base, language: 'en' });
    expect(m.subject).toBe('Your application has been approved – your Family ID is ready');
    expect(m.html).toContain('dir="ltr"');
    expect(m.html).toContain('href="https://bms.example.org/id#tp1.ABC_def-123"');
    expect(m.html).toContain('TP-GZ-00418');
    expect(m.html).toContain('Dear Fatima,');
    expect(m.html).toContain('Open my digital ID');
    expect(m.text).toContain('https://bms.example.org/id#tp1.ABC_def-123');
    for (const secret of ['zakat', 'income', 'medical', 'ID number', 'program']) expect(m.html.toLowerCase()).not.toContain(secret.toLowerCase());
  });

  it('Arabic: RTL, Noto Naskh Arabic first then Tahoma and Arial, Arabic subject and button', () => {
    const m = renderApprovalEmail({ ...base, language: 'ar', orgShortName: 'الركيزة الثالثة' });
    expect(m.subject).toBe('تمت الموافقة على طلبكم – بطاقة العائلة جاهزة');
    expect(m.html).toContain('dir="rtl"');
    expect(m.html).toContain('lang="ar"');
    expect(m.html).toContain("'Noto Naskh Arabic', Tahoma, Arial");
    expect(m.html).toContain('فتح بطاقتي الرقمية');
    expect(m.html).toContain('مرحبًا Fatima،');
    // the ID stays left-to-right inside the Arabic page
    expect(m.html).toContain('dir="ltr" style="font-family:\'Courier New\'');
  });

  it('escapes what a person typed (name) and the link; no name or ID still reads fine', () => {
    const m = renderApprovalEmail({ ...base, language: 'en', firstName: '<script>x</script>', link: 'https://a.example/id#t"><b>' });
    expect(m.html).not.toContain('<script>');
    expect(m.html).not.toContain('"><b>');
    const none = renderApprovalEmail({ language: 'en', firstName: null, refCode: null, link: base.link, orgShortName: 'Third Pillar' });
    expect(none.html).toContain('Hello,');
    expect(none.html).not.toContain('FAMILY ID</div>');
  });
});
