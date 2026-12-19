/**
 * The family's approval and digital ID email (ApprovalEmail.dc.html, design 5.2 and 12.3): English or Arabic by the household's language, one
 * table-based 600 px layout that works with images blocked (the button is text, there is no QR image), Noto Naskh Arabic first with Tahoma and
 * Arial after it for the clients that do not load web fonts. Neutral content: the first name, the family ID and the link, nothing else about
 * the family (no programs, members, amounts, zakat status or ID numbers). The link is passed in by the worker and is never stored.
 */
export interface ApprovalEmailInput {
  language: 'ar' | 'en';
  firstName: string | null;
  refCode: string | null;
  link: string;
  orgShortName: string;
}

export interface RenderedEmail { subject: string; html: string; text: string }

interface Words {
  subject: string;
  greeting: (name: string) => string;
  headline: string;
  intro: string;
  idLabel: string;
  button: string;
  hint: string;
  help: string;
  signoff: string;
  team: string;
  notice: string;
  stop: string;
  badge: string;
}

const WORDS: Record<'ar' | 'en', Words> = {
  en: {
    subject: 'Your application has been approved – your Family ID is ready',
    greeting: (n) => (n ? `Dear ${n},` : 'Hello,'),
    headline: 'Your application has been approved',
    intro: 'We are pleased to tell you that your family’s application to Third Pillar has been approved. Your digital Family ID is ready. Please keep this email.',
    idLabel: 'FAMILY ID',
    button: 'Open my digital ID',
    hint: 'Save the page to your phone. It works even if images in this email are blocked.',
    help: 'Need help? Message us on WhatsApp or tell our staff at your next visit.',
    signoff: 'With best wishes,',
    team: 'The Third Pillar team',
    notice: 'This message was sent once because your family was approved. It contains a link to your Family ID, so please do not forward it.',
    stop: 'If you do not want to receive emails from us, tell our staff and we will stop.',
    badge: 'FAMILY ID',
  },
  ar: {
    subject: 'تمت الموافقة على طلبكم – بطاقة العائلة جاهزة',
    greeting: (n) => (n ? `مرحبًا ${n}،` : 'مرحبًا،'),
    headline: 'تمت الموافقة على طلبكم',
    intro: 'يسعدنا إبلاغكم بأنه تمت الموافقة على طلب أسرتكم لدى ثيرد بيلر. بطاقة العائلة الرقمية جاهزة، يرجى الاحتفاظ بهذه الرسالة.',
    idLabel: 'رقم العائلة',
    button: 'فتح بطاقتي الرقمية',
    hint: 'احفظوا الصفحة على هاتفكم. تعمل حتى لو تم حظر الصور في هذه الرسالة.',
    help: 'هل تحتاجون مساعدة؟ راسلونا عبر واتساب أو أخبروا موظفينا في زيارتكم القادمة.',
    signoff: 'مع أطيب التمنيات،',
    team: 'فريق ثيرد بيلر',
    notice: 'أُرسلت هذه الرسالة مرة واحدة لأن أسرتكم تمت الموافقة عليها. تحتوي على رابط بطاقة العائلة، لذا يرجى عدم إعادة توجيهها.',
    stop: 'إن لم ترغبوا في استلام رسائل بريد إلكتروني منا فأخبروا موظفينا وسنتوقف.',
    badge: 'بطاقة العائلة',
  },
};

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function renderApprovalEmail(i: ApprovalEmailInput): RenderedEmail {
  const w = WORDS[i.language];
  const rtl = i.language === 'ar';
  const dir = rtl ? 'rtl' : 'ltr';
  const align = rtl ? 'right' : 'left';
  const font = rtl ? "'Noto Naskh Arabic', Tahoma, Arial, sans-serif" : 'Arial, Helvetica, sans-serif';
  const name = i.firstName?.trim() ?? '';
  const ref = i.refCode?.trim() ?? '';
  const link = esc(i.link);

  const html = `<!doctype html>
<html lang="${i.language}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(w.subject)}</title></head>
<body style="margin:0;padding:0;background:#F7F3EC">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F7F3EC"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="width:100%;max-width:600px;background:#FFFFFF;border-radius:10px;font-family:${font};color:#1A1F36;text-align:${align}">
<tr><td style="background:#02155A;padding:20px 28px;border-radius:10px 10px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-family:${font};font-size:18px;font-weight:700;color:#FDF5E8;text-align:${align}">${esc(i.orgShortName)}</td>
<td style="font-family:${font};font-size:12px;font-weight:700;letter-spacing:${rtl ? '0' : '0.08em'};color:#EFD3B0;text-align:${rtl ? 'left' : 'right'}">${esc(w.badge)}</td>
</tr></table></td></tr>
<tr><td style="padding:28px 28px 8px;text-align:${align}">
<div style="font-family:${font};font-size:24px;font-weight:700;color:#02155A;line-height:1.4">${esc(w.headline)}</div>
<div style="font-family:${font};font-size:16px;line-height:1.8;padding-top:12px">${esc(w.greeting(name))}<br>${esc(w.intro)}</div>
</td></tr>
<tr><td style="padding:12px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#02155A;border-radius:12px"><tr><td style="padding:18px;text-align:center">${
    ref ? `<div style="font-family:${font};font-size:12px;font-weight:700;letter-spacing:${rtl ? '0' : '0.12em'};color:#EFD3B0">${esc(w.idLabel)}</div>
<div dir="ltr" style="font-family:'Courier New',monospace;font-size:18px;font-weight:700;color:#FDF5E8;padding:4px 0 14px">${esc(ref)}</div>` : ''}
<a href="${link}" style="display:block;padding:14px 18px;border-radius:8px;background:#EFD3B0;color:#02155A;font-family:${font};font-size:16px;font-weight:700;text-decoration:none;text-align:center">${esc(w.button)}</a>
<div style="font-family:${font};font-size:13px;color:#E6DCCB;padding-top:12px;line-height:1.6">${esc(w.hint)}</div>
</td></tr></table></td></tr>
<tr><td style="padding:8px 28px 24px;font-family:${font};font-size:15px;line-height:1.8;text-align:${align}">
<div>${esc(w.help)}</div>
<div style="padding-top:8px">${esc(w.signoff)}<br><strong>${esc(w.team)}</strong></div>
</td></tr>
<tr><td style="background:#F1EADF;padding:18px 28px;border-radius:0 0 10px 10px;font-family:${font};font-size:12px;line-height:1.7;color:#5A6070;text-align:${align}">
<div>${esc(w.notice)}</div><div style="padding-top:6px">${esc(w.stop)}</div>
</td></tr>
</table></td></tr></table>
</body></html>`;

  const text = [w.greeting(name), w.intro, ref ? `${w.idLabel}: ${ref}` : '', `${w.button}: ${i.link}`, w.help, `${w.signoff} ${w.team}`, w.notice, w.stop].filter(Boolean).join('\n\n');
  return { subject: w.subject, html, text };
}
