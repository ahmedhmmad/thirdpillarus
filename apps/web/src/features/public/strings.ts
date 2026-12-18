import type { Lang } from './types';

/** The public page's own strings: the staff i18n files are not loaded here. Titles and the scan caption always show in both languages. */
export const TITLE = { en: 'Family ID Card for Third Pillar', ar: 'بطاقة العائلة – مؤسسة ثيرد بيلر' } as const;
export const SCAN = { en: 'Show this code to staff at distributions', ar: 'اعرض هذا الرمز على الموظفين عند التوزيع' } as const;
export const FAMILY_ID = { en: 'Family ID', ar: 'رقم العائلة' } as const;

const S = {
  en: {
    switchTo: 'العربية',
    switchLabel: 'Switch to Arabic',
    householdOf: 'household of {n}',
    spouse: 'Spouse card',
    next: 'Next distribution',
    later: 'Later distributions',
    programs: 'Programs',
    covers: 'Covers',
    since: 'Beneficiary since',
    save: 'Save to phone',
    saving: 'Saving…',
    saveFailed: 'The picture could not be made on this phone. Take a screenshot of the card instead.',
    homeScreen: 'To keep your card one tap away, open your browser menu and choose "Add to home screen".',
    loading: 'Opening your card…',
    qrAlt: 'QR code for the family ID',
    photoAlt: 'Photo of the card holder',
    invalidTitle: 'This link is not valid',
    invalidBody: 'The link may have been replaced or cancelled, or it was copied incompletely. Ask Third Pillar for a new link.',
    limitedTitle: 'Too many attempts',
    limitedBody: 'Please wait a minute, then open the link again.',
    limitedHourBody: 'Too many attempts. Try again in an hour.',
    errorTitle: 'Your card could not be opened',
    errorBody: 'Check your internet connection and try again.',
    retry: 'Try again',
  },
  ar: {
    switchTo: 'English',
    switchLabel: 'التبديل إلى الإنجليزية',
    householdOf: 'أسرة من {n}',
    spouse: 'بطاقة الزوج أو الزوجة',
    next: 'التوزيع القادم',
    later: 'توزيعات قادمة أخرى',
    programs: 'البرامج',
    covers: 'يشمل',
    since: 'مستفيد منذ',
    save: 'حفظ على الهاتف',
    saving: 'جارٍ الحفظ…',
    saveFailed: 'تعذّر إنشاء الصورة على هذا الهاتف. التقط صورة للشاشة بدلًا من ذلك.',
    homeScreen: 'لتبقى بطاقتك على بُعد نقرة واحدة، افتح قائمة المتصفح واختر «إضافة إلى الشاشة الرئيسية».',
    loading: 'جارٍ فتح بطاقتك…',
    qrAlt: 'رمز QR لرقم العائلة',
    photoAlt: 'صورة حامل البطاقة',
    invalidTitle: 'هذا الرابط غير صالح',
    invalidBody: 'ربما تم استبدال الرابط أو إلغاؤه، أو نُسخ ناقصًا. اطلب رابطًا جديدًا من ثيرد بيلر.',
    limitedTitle: 'محاولات كثيرة جدًا',
    limitedBody: 'انتظر دقيقة ثم افتح الرابط مرة أخرى.',
    limitedHourBody: 'محاولات كثيرة جدًا. حاول مرة أخرى بعد ساعة.',
    errorTitle: 'تعذّر فتح بطاقتك',
    errorBody: 'تحقق من اتصالك بالإنترنت ثم حاول مرة أخرى.',
    retry: 'حاول مرة أخرى',
  },
} as const;

export type StringKey = keyof (typeof S)['en'];

export function text(lang: Lang, key: StringKey, vars: Record<string, string | number> = {}): string {
  return Object.entries(vars).reduce((s: string, [k, v]) => s.replace(`{${k}}`, String(v)), S[lang][key]);
}

const DAY: Record<Lang, Intl.DateTimeFormat> = {
  en: new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' }),
  ar: new Intl.DateTimeFormat('ar-u-nu-latn', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' }),
};
const FULL: Record<Lang, Intl.DateTimeFormat> = {
  en: new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
  ar: new Intl.DateTimeFormat('ar-u-nu-latn', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
};
// A calendar date has no time zone: read it as noon UTC so no zone can move it to the next or previous day.
const at = (ymd: string): Date => new Date(`${ymd}T12:00:00Z`);

/** "Thu 30 Oct" */
export const formatDay = (ymd: string, lang: Lang): string => DAY[lang].format(at(ymd)).replace(',', '');
/** "14 Feb 2026" */
export const formatFullDate = (ymd: string, lang: Lang): string => FULL[lang].format(at(ymd));
