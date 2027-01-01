export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** A family email: sent from, and answered to, the charity's own address (SES_FAMILY_FROM). */
  family?: boolean;
  /** Where the mail program's own unsubscribe button posts to (List-Unsubscribe, one click). Every family email has one. */
  unsubscribe?: string;
  /** Images shown inside the message (`cid:<cid>`), never at a web address. */
  inline?: Array<{ cid: string; fileName: string; contentType: string; data: Uint8Array }>;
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
