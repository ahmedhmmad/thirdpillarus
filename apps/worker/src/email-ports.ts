export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** Sends one email. The SES implementation lives in ses-email-sender.ts; tests use a fake. */
export interface EmailSender {
  send(msg: OutgoingEmail): Promise<{ messageId: string }>;
}

export interface Alert {
  alert: 'email_send_failed' | 'job_failed' | 'watch_stale';
  [k: string]: unknown;
}
/** Every alert is one JSON log line {"alert":"<kind>", ...}; Task 14 alarms on that pattern. */
export type AlertHook = (alert: Alert) => void | Promise<void>;
export const jsonAlert: AlertHook = (a) => console.error(JSON.stringify(a));
