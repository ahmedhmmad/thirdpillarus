import { redactForLog } from '@bms/messaging';

/**
 * Starts the Twilio config cache. A failure (SSM, KMS, bad config row) must not stop the worker: email, imports, PDFs and the
 * rest do not need Twilio. Returns false after logging (message text only, scrubbed), and the caller then leaves the messaging jobs out.
 */
export async function startMessagingConfig(cache: { start(): Promise<void> } | undefined, log: (line: Record<string, unknown>) => void): Promise<boolean> {
  if (!cache) return false;
  try {
    await cache.start();
    return true;
  } catch (e) {
    log({ level: 'error', event: 'messaging.config_start_failed', detail: redactForLog(e instanceof Error ? e.message : String(e)).slice(0, 200), note: 'messaging jobs are not run until the worker restarts' });
    return false;
  }
}
