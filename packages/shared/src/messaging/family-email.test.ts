import { describe, expect, it } from 'vitest';
import type { MessagePurpose } from '../schemas/messaging';
import { renderFamilyEmail, type FamilyEmailInput } from './family-email';

const LINK = 'https://bms.example.org/id#tp1.ABC_def-123';
const STOP = 'https://bms.example.org/apply/e#tp1.STOP';
const contact = { helpline: '+20 2 555 0100', postalAddress: '12 Nile St, Cairo', contactEmail: 'office@example.org', privacyUrl: 'https://example.org/privacy', termsUrl: 'https://example.org/terms' };
const none = { helpline: '', postalAddress: '', contactEmail: '', privacyUrl: '', termsUrl: '' };
const data: FamilyEmailInput['data'] = {
  name: { en: 'Fatima Abu Hasan', ar: 'فاطمة أبو حسن' }, familyId: 'TP-GZ-00418', householdId: '0a1b2c3d-0000-4000-8000-000000000000',
  programs: [{ en: 'Widow Support', ar: 'دعم الأرامل' }, { en: 'Orphan Sponsorship', ar: 'كفالة الأيتام' }],
  covers: [{ en: 'Omar Hasan', ar: 'عمر حسن' }, { en: 'Maryam Hasan', ar: 'مريم حسن' }],
  distribution: { name: { en: 'Winter Food Parcels', ar: 'طرود غذائية شتوية' }, date: '2026-12-16', start: '09:00', end: '15:00', place: 'Community centre', address: 'Deir al-Balah', mapUrl: 'https://maps.google.com/?q=1,2' },
  documents: [{ en: 'Birth certificate', ar: 'شهادة ميلاد' }, { en: 'National ID', ar: 'بطاقة الهوية' }],
  invitation: { name: 'Fatima Abu Hasan', country: { en: 'Egypt', ar: 'مصر' }, expires: '2027-01-15' },
};
const mail = (purpose: MessagePurpose, language: 'en' | 'ar', over: Partial<FamilyEmailInput> = {}) =>
  renderFamilyEmail({ purpose, language, data, link: ['invitation', 'approval_digital_id', 'additional_document'].includes(purpose) ? LINK : '', contact, stopLink: STOP, baseUrl: 'https://bms.example.org', ...over });
/** The text part without the marks that keep numbers left to right. */
const plain = (s: string) => s.replace(/[\u2066\u2068\u2069]/g, '').replace(/\u00a0/g, ' ');

const OPEN = { en: 'Assalamu alaikum wa rahmatullahi wa barakatuh', ar: 'السلام عليكم ورحمة الله وبركاته' };
const CLOSE = {
  en: ['May Allah bless you and your family.', 'Wassalamu alaikum wa rahmatullahi wa barakatuh,', 'The Third Pillar Charity team'],
  ar: ['بارك الله فيكم وفي أسرتكم.', 'والسلام عليكم ورحمة الله وبركاته،', 'فريق مؤسسة ثيرد بيلر'],
};

/** The owner's document of 2026-12-30, line by line. */
const DOC: Array<[MessagePurpose, 'en' | 'ar', string, string[]]> = [
  ['invitation', 'en', 'Apply For Assistance with Third Pillar Charity', [`${OPEN.en} Fatima,`, 'You are invited to apply for assistance from Third Pillar Charity in Egypt.',
    'Use your personal link to fill in the application. It takes about 15 minutes:', `Start my application: ${LINK}`, 'This link is only for your family and works until 15 Jan 2027.',
    'If you have questions, message us on WhatsApp or call +20 2 555 0100.']],
  ['invitation', 'ar', 'التقديم للحصول على مساعدة من مؤسسة ثيرد بيلر', [`${OPEN.ar} Fatima،`, 'ندعوك للتقديم للحصول على مساعدة من مؤسسة ثيرد بيلر في مصر.',
    'استخدم رابطك الخاص لتعبئة الطلب، ويستغرق ذلك حوالي 15 دقيقة:', `ابدأ طلبي: ${LINK}`, 'هذا الرابط خاص بأسرتك فقط، وصالح حتى 15 يناير 2027.', 'للاستفسار راسلنا عبر واتساب أو اتصل على +20 2 555 0100.']],
  ['application_received', 'en', 'Application Received (TP-0A1B2C3D)', [`${OPEN.en} Fatima,`, 'Thank you. We have received your family’s application to Third Pillar Charity.',
    'Your reference number is TP-0A1B2C3D. Please keep it for any questions.', 'Our team will review your application and contact you if we have any additional follow up required.', 'Need help? Message us on WhatsApp or call +20 2 555 0100']],
  ['application_received', 'ar', 'تم استلام الطلب (TP-0A1B2C3D)', [`${OPEN.ar} فاطمة،`, 'شكراً لك. استلمنا طلب أسرتك لدى مؤسسة ثيرد بيلر.', 'رقمك المرجعي هو TP-0A1B2C3D، يرجى الاحتفاظ به لأي استفسار.',
    'سيراجع فريقنا الطلب ويتواصل معكم إذا احتجنا إلى أي متابعة إضافية.', 'هل تحتاجون مساعدة؟ راسلونا عبر واتساب أو اتصلوا على +20 2 555 0100']],
  ['approval_digital_id', 'en', 'Your Application has been approved', [`${OPEN.en} Fatima,`,
    'We are pleased to tell you that your family’s application to Third Pillar Charity has been approved. Your Family ID is below. Please keep this email.', 'Fatima Abu Hasan', 'Family ID: TP-GZ-00418',
    `Open my digital ID: ${LINK}`, 'Save it to your phone. It works even if images in this email are blocked.', 'Programs: Widow Support, Orphan Sponsorship', 'Covers: Omar, Maryam',
    'NEXT DISTRIBUTION · Winter Food Parcels', 'Wed 16 Dec 2026 · 09:00–15:00', 'Community centre, Deir al-Balah', 'Get directions: https://maps.google.com/?q=1,2',
    'Please bring your National ID Card/Passport & Charity Digital ID. Only adults listed in your family can collect.', 'Need help? Message us on WhatsApp or call +20 2 555 0100',
    'This one-time message is sent to every approved family. It contains your Family ID, so please do not forward it.']],
  ['approval_digital_id', 'ar', 'تمت الموافقة على طلبكم', [`${OPEN.ar} فاطمة،`, 'يسعدنا إبلاغكم بأنه تمت الموافقة على طلب أسرتكم لدى مؤسسة ثيرد بيلر. تجدون رقم العائلة أدناه، يرجى الاحتفاظ بهذه الرسالة.',
    'رقم العائلة: TP-GZ-00418', `فتح بطاقتي الرقمية: ${LINK}`, 'احفظها على هاتفك. تعمل حتى لو تم حظر الصور في هذه الرسالة.', 'البرامج: دعم الأرامل، كفالة الأيتام', 'يشمل: عمر، مريم',
    'التوزيع القادم · طرود غذائية شتوية', 'الأربعاء 16 ديسمبر 2026 · 09:00–15:00', 'Community centre، Deir al-Balah', 'الاتجاهات: https://maps.google.com/?q=1,2',
    'يرجى إحضار البطاقة الوطنية/جواز السفر والبطاقة الرقمية للمؤسسة. يحق الاستلام فقط للبالغين المسجّلين في أسرتكم.',
    'تُرسل هذه الرسالة مرة واحدة لكل أسرة تمت الموافقة عليها. تحتوي على رقم العائلة، لذا يرجى عدم إعادة توجيهها.']],
  ['distribution_reminder', 'en', 'Reminder: Aid Distribution on Wed 16 Dec 2026', [`${OPEN.en} Fatima,`, 'This is a reminder about your next distribution.', 'NEXT DISTRIBUTION · Winter Food Parcels',
    'Wed 16 Dec 2026 · 09:00–15:00', 'Community centre, Deir al-Balah', 'If you can’t come, message us on WhatsApp or call +20 2 555 0100.']],
  ['distribution_reminder', 'ar', 'تذكير: موعد توزيع المساعدات الأربعاء 16 ديسمبر 2026', [`${OPEN.ar} فاطمة،`, 'هذا تذكير بموعد التوزيع القادم.', 'إذا لم تتمكنوا من الحضور، راسلونا عبر واتساب أو اتصلوا على +20 2 555 0100.']],
  ['additional_document', 'en', 'An additional document is needed', [`${OPEN.en} Fatima,`, 'To continue with your family’s file, we need 2 more document(s):', '• Birth certificate', '• National ID',
    'Please upload them using this secure link:', `Upload documents: ${LINK}`, 'The link works for 14 days. If you can’t get a document, reply on WhatsApp or call +20 2 555 0100 and tell us why.']],
  ['additional_document', 'ar', 'مطلوب وثيقة إضافية', [`${OPEN.ar} فاطمة،`, 'لمتابعة ملف أسرتكم، نحتاج إلى 2 وثيقة إضافية:', '• شهادة ميلاد', 'يرجى رفعها عبر هذا الرابط الآمن:', `رفع الوثائق: ${LINK}`,
    'الرابط صالح لمدة 14 يوماً. إذا لم تتمكنوا من الحصول على وثيقة، راسلونا عبر واتساب أو اتصلوا على +20 2 555 0100 وأخبرونا بالسبب.']],
  ['waiting_list', 'en', 'Your application is on the waiting list', [`${OPEN.en} Fatima,`,
    'Thank you for your patience. Your family’s application has been reviewed and added to the waiting list for Widow Support, Orphan Sponsorship.',
    'We will contact you as soon as a place is available. You don’t need to apply again.', 'If your situation changes, message us on WhatsApp or call +20 2 555 0100.']],
  ['waiting_list', 'ar', 'طلبكم على قائمة الانتظار', [`${OPEN.ar} فاطمة،`, 'شكراً لصبركم. تمت مراجعة طلب أسرتكم وإضافته إلى قائمة الانتظار لبرنامج دعم الأرامل، كفالة الأيتام.',
    'سنتواصل معكم فور توفّر مكان، ولا حاجة لإعادة التقديم.', 'إذا تغيّر وضعكم، راسلونا عبر واتساب أو اتصلوا على +20 2 555 0100.']],
  ['not_approved', 'en', 'An update on your application', [`${OPEN.en} Fatima,`, 'Thank you for applying to Third Pillar Charity. After reviewing your application, we are not able to approve it at this time.',
    'If you have questions, please contact us on WhatsApp or call +20 2 555 0100.']],
  ['not_approved', 'ar', 'تحديث بشأن طلبكم', [`${OPEN.ar} فاطمة،`, 'شكراً لتقديمكم طلباً لدى مؤسسة ثيرد بيلر. بعد مراجعة الطلب، لا يمكننا الموافقة عليه في الوقت الحالي.', 'للاستفسار، يرجى التواصل معنا عبر واتساب أو الاتصال على +20 2 555 0100.']],
];

describe('family emails: the owner’s wording', () => {
  it.each(DOC)('%s (%s)', (purpose, lang, subject, lines) => {
    const m = mail(purpose, lang);
    expect(m.subject).toBe(subject);
    const text = plain(m.text).split('\n');
    for (const line of [...lines, ...CLOSE[lang]]) expect(text).toContain(line);
    expect(m.html).toContain(`<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">`);
    expect(m.html).toContain('https://example.org/privacy');
    expect(plain(m.text)).toContain('12 Nile St, Cairo');
    expect(m.html + m.text + m.subject).not.toMatch(/\{\{|\}\}|undefined|null|\[(phone|postal|email|رقم)/);
    expect(m.qr).toBe(purpose === 'approval_digital_id' ? 'tp1.ABC_def-123' : null);
  });

  it('missing contact details leave their words out, never a placeholder', () => {
    for (const [purpose, lang] of DOC) {
      const m = mail(purpose, lang, { contact: none });
      expect(m.html + m.text).not.toMatch(/ or call|اتصل|الاتصال على|Privacy|الخصوصية|· *(<|\n|$)/);
    }
    expect(mail('not_approved', 'en', { contact: none }).text).toContain('If you have questions, please contact us on WhatsApp.');
  });

  it('the upload line of "received" appears only with a link', () => {
    expect(mail('application_received', 'en').text).not.toContain('Some documents');
    expect(mail('application_received', 'en', { link: LINK }).text).toContain(`Some documents are still needed. You can upload them here: ${LINK}`);
  });

  it('approval: no distribution, programs or covered names -> their blocks are left out', () => {
    const m = mail('approval_digital_id', 'en', { data: { name: data.name, familyId: 'TP-GZ-1', householdId: data.householdId, programs: [], covers: [] } });
    expect(m.text).not.toMatch(/NEXT DISTRIBUTION|Programs|Covers|Please bring/);
  });

  it('a distribution with no hours shows the date alone; only an https map link becomes a link', () => {
    const at = (d: object) => mail('distribution_reminder', 'en', { data: { ...data, distribution: { ...data.distribution!, ...d } } });
    expect(at({ start: undefined, end: undefined }).text.split('\n')).toContain('Wed 16 Dec 2026');
    expect(plain(at({ end: undefined }).text).split('\n')).toContain('Wed 16 Dec 2026 · 09:00');
    expect(at({ mapUrl: 'javascript:alert(1)' }).html).not.toContain('javascript:');
  });

  it('a waiting list with no program, and a person with no name, still read well', () => {
    const m = mail('waiting_list', 'en', { data: { name: { en: null, ar: null }, householdId: data.householdId, programs: [] } });
    expect(m.text).toContain('has been reviewed and added to the waiting list.');
    expect(m.text).toContain(`${OPEN.en},`);
  });

  it('escapes names, programs and links', () => {
    const m = mail('approval_digital_id', 'en', { link: 'https://a.example/id#t"><b>', data: { ...data, name: { en: '<script>x</script>', ar: null }, programs: [{ en: 'Food & "Care"', ar: '' }] } });
    expect(m.html).not.toContain('<script>');
    expect(m.html).not.toContain('"><b>');
    expect(m.html).toContain('Food &amp; &quot;Care&quot;');
  });

  it('an English address and a phone number keep their order inside an Arabic email', () => {
    const m = mail('approval_digital_id', 'ar');
    for (const out of [m.html, m.text]) {
      expect(out).toContain('\u206812 Nile St, Cairo\u2069');
      expect(out).toContain('\u2066+20\u00a02\u00a0555\u00a00100\u2069');
    }
  });

  it('says nothing sensitive', () => {
    for (const [purpose, lang] of DOC) expect(mail(purpose, lang).html).not.toMatch(/zakat|income|medical|زكاة|الدخل|طبي/i);
  });
});

/** The pictures in the owner's document: the label beside the logo and the heading, which is not always the subject. */
const LOOK: Array<[MessagePurpose, 'en' | 'ar', string, string]> = [
  ['invitation', 'en', 'INVITATION', 'Apply for assistance'], ['invitation', 'ar', 'دعوة', 'التقديم للحصول على مساعدة'],
  ['application_received', 'en', 'APPLICATION', 'Application received'], ['application_received', 'ar', 'الطلب', 'تم استلام الطلب'],
  ['approval_digital_id', 'en', 'FAMILY ID', 'Your application has been approved'], ['approval_digital_id', 'ar', 'بطاقة العائلة', 'تمت الموافقة على طلبكم'],
  ['distribution_reminder', 'en', 'REMINDER', 'Reminder: aid distribution'], ['distribution_reminder', 'ar', 'تذكير', 'تذكير: موعد توزيع المساعدات'],
  ['additional_document', 'en', 'DOCUMENTS', 'An additional document is needed'], ['additional_document', 'ar', 'الوثائق', 'مطلوب وثيقة إضافية'],
  ['waiting_list', 'en', 'WAITING LIST', 'You are on the waiting list'], ['waiting_list', 'ar', 'قائمة الانتظار', 'طلبكم على قائمة الانتظار'],
  ['not_approved', 'en', 'APPLICATION', 'An update on your application'], ['not_approved', 'ar', 'الطلب', 'تحديث بشأن طلبكم'],
];

describe('family emails: the owner’s pictures', () => {
  it.each(LOOK)('%s (%s): label, heading, and the team in bold', (purpose, lang, label, heading) => {
    const { html } = mail(purpose, lang);
    expect(html).toMatch(new RegExp(`<td data-part="label"[^>]*>${label}</td>`));
    expect(html).toMatch(new RegExp(`<h1[^>]*>${heading}</h1>`));
    expect(html).toContain(`<strong>${CLOSE[lang][2]}</strong>`);
  });

  it('received: the reference in its own box, and the upload line with a named link', () => {
    for (const [lang, label, keep, line, link] of [
      ['en', 'YOUR REFERENCE NUMBER', 'Please keep it for any questions.', 'Some documents are still needed. You can upload them here: ', 'Upload documents'],
      ['ar', 'رقمك المرجعي', 'يرجى الاحتفاظ به لأي استفسار.', 'لا تزال بعض الوثائق مطلوبة. يمكنكم رفعها هنا: ', 'رفع الوثائق'],
    ] as const) {
      const m = mail('application_received', lang, { link: LINK });
      expect(m.html).toContain(`>${label}</div>`);
      expect(m.html).toContain('>TP-0A1B2C3D</div>');
      expect(m.html).toContain(keep);
      expect(m.html).toMatch(new RegExp(`${line}<a href="${LINK}"[^>]*>${link}</a>`));
      expect(m.text).toContain(`${line}${LINK}`);
    }
  });

  it('"Need help?" alone is bold, and so are the programs of the waiting list', () => {
    expect(mail('approval_digital_id', 'en').html).toMatch(/<strong[^>]*>Need help\?<\/strong> Message us/);
    expect(mail('approval_digital_id', 'ar').html).toMatch(/<strong[^>]*>هل تحتاجون مساعدة؟<\/strong> راسلونا/);
    expect(mail('waiting_list', 'en').html).toContain('for <strong>Widow Support, Orphan Sponsorship</strong>.');
  });

  it('the distribution box holds what to bring, and the place over two lines', () => {
    for (const purpose of ['approval_digital_id', 'distribution_reminder'] as const) {
      const box = mail(purpose, 'en').html.split('data-part="distribution"')[1]!.split('</table></td></tr>')[0]!;
      expect(box).toContain('Please bring your National ID Card/Passport &amp; Charity Digital ID.');
      expect(box).toMatch(/Community centre\u2069<br>\u2068Deir al-Balah/);
      expect(box).toContain('/brand/email-calendar.png');
      expect(box).toContain('/brand/email-pin.png');
    }
  });

  it('each missing document is a row of one box', () => {
    const { html } = mail('additional_document', 'en');
    const box = html.split('data-part="list"')[1]!.split('</table>')[0]!;
    expect(box).toContain('Birth certificate');
    expect(box).toContain('National ID');
  });

  it('a first name of two words is not cut in half', () => {
    const greet = (en: string, ar: string) => [mail('waiting_list', 'en', { data: { ...data, name: { en, ar } } }).text, mail('waiting_list', 'ar', { data: { ...data, name: { en, ar } } }).text].map((t) => t.split('\n')[0]);
    expect(greet('Abdul Rahman Saleh', 'عبد الرحمن صالح')).toEqual([`${OPEN.en} Abdul Rahman,`, `${OPEN.ar} عبد الرحمن،`]);
    expect(greet('Abu Bakr Saleh', 'أبو بكر صالح')).toEqual([`${OPEN.en} Abu Bakr,`, `${OPEN.ar} أبو بكر،`]);
    expect(greet('Noor Saleh', 'نور صالح')).toEqual([`${OPEN.en} Noor,`, `${OPEN.ar} نور،`]);
  });
});

describe('the unsubscribe link', () => {
  it.each([...new Set(DOC.map(([purpose]) => purpose))])('is the last line of %s, in both languages', (purpose) => {
    for (const [lang, label] of [['en', 'Unsubscribe from these emails'], ['ar', 'إلغاء الاشتراك في هذه الرسائل']] as const) {
      const m = mail(purpose, lang, { contact: none });
      expect(m.text.trimEnd().split('\n').at(-1)).toBe(`${label}: ${STOP}`);
      expect(m.html).toContain(`<a href="${STOP}"`);
      expect(m.html).toContain(`>${label}</a>`);
    }
  });
});
