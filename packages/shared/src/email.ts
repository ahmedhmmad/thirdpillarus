/**
 * Staff email contract shared by the API (queues) and the worker (renders and sends).
 * Staff emails NEVER carry beneficiary names or zakat status: templates may only use
 * the variables below, and the API refuses anything else before it reaches the outbox.
 */
export const STAFF_EMAIL_VARS = ['recipientName', 'link', 'count'] as const;
export type StaffEmailVar = (typeof STAFF_EMAIL_VARS)[number];
export type StaffEmailVars = Partial<Record<StaffEmailVar, string | number>>;

export const STAFF_EMAIL_TEMPLATES = ['invite', 'status_changes', 'rate_stale'] as const;
export type StaffEmailTemplate = (typeof STAFF_EMAIL_TEMPLATES)[number];

export const EMAIL_SEND_QUEUE = 'email.send';
export const AUDIT_EXPORT_QUEUE = 'audit.export-daily';
/** Completed jobs stay queryable for this long (pg-boss 12 has no separate archive). */
export const JOB_RETENTION_SECONDS = 14 * 24 * 60 * 60;

export const EMAIL_SUBJECTS: Record<StaffEmailTemplate, Record<'ar' | 'en', string>> = {
  invite: { en: 'You have been invited to the BMS', ar: 'تمت دعوتك إلى نظام إدارة المستفيدين' },
  status_changes: { en: 'Updates are waiting for you in the BMS', ar: 'توجد تحديثات بانتظارك في النظام' },
  rate_stale: { en: 'An exchange or metal rate needs updating', ar: 'يلزم تحديث سعر الصرف أو سعر المعدن' },
};

/** The template file name for a template id (underscores become dashes). */
export const templateFileName = (t: StaffEmailTemplate, locale: 'ar' | 'en'): string => `${t.replace(/_/g, '-')}.${locale}.mjml`;
