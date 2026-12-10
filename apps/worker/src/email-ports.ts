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

/** Called when an email needs a human: a stuck/failed send, or a job that ran out of retries. */
export type AlertHook = (alert: { kind: 'email_send_failed' | 'job_failed'; detail: string; outboxId?: string; jobId?: string }) => void | Promise<void>;
