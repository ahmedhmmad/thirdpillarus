/**
 * Staff email contract shared by the API (queues) and the worker (renders and sends).
 * Staff emails NEVER carry beneficiary names or zakat status: templates may only use
 * the variables below, and the API refuses anything else before it reaches the outbox.
 */
export const STAFF_EMAIL_VARS = ['recipientName', 'link', 'count', 'actorName'] as const;
export type StaffEmailVar = (typeof STAFF_EMAIL_VARS)[number];
export type StaffEmailVars = Partial<Record<StaffEmailVar, string | number>>;

export const STAFF_EMAIL_TEMPLATES = ['invite', 'status_changes', 'rate_stale', 'zakat_changes', 'misuse_alert'] as const;
export type StaffEmailTemplate = (typeof STAFF_EMAIL_TEMPLATES)[number];

/** Name-free staff email sent once per case worker after the daily zakat recheck changed something. */
export const STAFF_EMAIL_ZAKAT_CHANGES = 'zakat_changes' as const satisfies StaffEmailTemplate;

export const EMAIL_SEND_QUEUE = 'email.send';
export const AUDIT_EXPORT_QUEUE = 'audit.export-daily';
export const ZAKAT_RECHECK_QUEUE = 'zakat.recheck';
/** Commits a validated import batch. The payload carries only the batch id: the worker takes the country and user from the batch row. */
export const IMPORT_COMMIT_QUEUE = 'import.commit';
export type ImportCommitJob = { batchId: string };
/** `daily` is the 03:30 UTC cron over every country. */
export type ZakatRecheckReason = 'rates' | 'settings' | 'daily';
/** Job payload of `zakat.recheck`: countryId null = every country. */
export type ZakatRecheckJob = { countryId: string | null; reason: ZakatRecheckReason };
/** Resolves the pending_rate flag of events a confirmed rate now covers (app.sweep_pending_rates). */
export const PENDING_RATE_SWEEP_QUEUE = 'money.pending-rate-sweep';
/** Job payload of `money.pending-rate-sweep`: currency null = every currency (the daily 02:30 UTC run). */
export type PendingRateSweepJob = { currency: string | null };
/** The singleton key of a sweep: at most one waiting sweep per currency (the queue policy is `stately`). */
export const pendingRateSweepKey = (currency: string | null): string => currency ?? '*';
/** Completed jobs stay queryable for this long (pg-boss 12 has no separate archive). */
export const JOB_RETENTION_SECONDS = 14 * 24 * 60 * 60;

export const EMAIL_SUBJECTS: Record<StaffEmailTemplate, Record<'ar' | 'en', string>> = {
  invite: { en: 'You have been invited to the BMS', ar: 'تمت دعوتك إلى نظام إدارة المستفيدين' },
  status_changes: { en: 'Updates are waiting for you in the BMS', ar: 'توجد تحديثات بانتظارك في النظام' },
  rate_stale: { en: 'An exchange or metal rate needs updating', ar: 'يلزم تحديث سعر الصرف أو سعر المعدن' },
  zakat_changes: { en: 'Changes are waiting for your review in the BMS', ar: 'توجد تغييرات بانتظار مراجعتك في النظام' },
  misuse_alert: { en: 'Unusual activity in the BMS: please check', ar: 'نشاط غير معتاد في النظام: يرجى التحقق' },
};

/** The template file name for a template id (underscores become dashes). */
export const templateFileName = (t: StaffEmailTemplate, locale: 'ar' | 'en'): string => `${t.replace(/_/g, '-')}.${locale}.mjml`;

/** Phase 4a reporting queues. Payloads carry ids only: the worker reads everything else from the database. */
export const REPORT_REFRESH_QUEUE = 'reporting.refresh';
export const REPORT_PDF_QUEUE = 'reporting.pdf';
export const REPORT_SWEEP_QUEUE = 'reporting.sweep';

/** Phase 3c: deletes expired offline-package snapshots of the field app (hourly, no payload). */
export const FIELD_PACKAGE_PURGE_QUEUE = 'field.package-purge';

/** Phase 4b: deletes public application drafts 7 days after their last save (daily, no payload). */
export const PUBLIC_DRAFT_EXPIRY_QUEUE = 'public.draft-expiry';
/** Phase 5b: recomputes every person's automatic tags (daily 02:00 UTC, no payload). */
export const RETAG_NIGHTLY_QUEUE = 'tags.retag-nightly';
/** Daily, after the retag: opens a Program suggestion for a family that newly matches a program (no payload). */
export const PROGRAM_SUGGESTIONS_QUEUE = 'programs.suggestions-nightly';
/** Daily: opens the yearly outside aid reviews that are due within 30 days (no payload). */
export const OUTSIDE_AID_REVIEW_QUEUE = 'outside-aid.review-nightly';
/** Daily: invitations past their expiry date are marked expired. */
export const INVITATION_EXPIRY_QUEUE = 'invitations.expiry';
/** Every 15 minutes: the misuse alerts (app.misuse_check), and openings older than 90 days are deleted (no payload). */
export const MISUSE_CHECK_QUEUE = 'audit.misuse-check';
/** The daily rates feed (06:30 UTC): proposes FX and metal rates for Finance to confirm. */
export const RATES_FEED_QUEUE = 'rates.feed';

/** Phase 4b: reads Twilio senders and templates into the database once a day (no payload; the API also syncs on save and on demand). */
export const MESSAGING_SYNC_QUEUE = 'messaging.sync';

/** Options of the `reporting.refresh` queue, in one place: the worker and the API both create it, idempotently. Stately: one waiting refresh (singleton key 'all'), a send while one runs queues the follow-up. */
export const REPORT_REFRESH_QUEUE_OPTIONS = {
  policy: 'stately', retryLimit: 2, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS,
} as const;

/** Options of the `reporting.pdf` queue (call 16), in one place: the worker and the API both create it, idempotently. */
export const REPORT_PDF_QUEUE_OPTIONS = { retryLimit: 2, retryDelay: 30, expireInSeconds: 180, deleteAfterSeconds: JOB_RETENTION_SECONDS } as const;

/** Phase 4b: sends one family WhatsApp/SMS from the outbox (payload: the outbox id) and, once a minute, hands the rows that are due to it and settles stuck ones. */
export const SEND_HOUSEHOLD_QUEUE = 'send-household-message';
export const MESSAGING_DISPATCH_QUEUE = 'messaging.dispatch';
export const MESSAGING_RECONCILE_QUEUE = 'messaging.reconcile';
export const MESSAGING_FALLBACK_QUEUE = 'messaging.fallback';
/** Phase 4c: copies the attachments of one family reply to S3, then deletes them from Twilio (payload: the SID and the webhook's media URLs). */
export const INBOUND_MEDIA_QUEUE = 'messaging.inbound-media';
export type InboundMediaJob = { sid: string; media: Array<{ url: string; contentType: string }> };

/** Phase 4b: runs an authorized legacy consent migration batch (the payload carries only the batch id). */
export const CONSENT_MIGRATION_QUEUE = 'consent.migration';
export type ConsentMigrationJob = { batchId: string };
