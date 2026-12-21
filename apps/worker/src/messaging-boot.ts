/**
 * Starts the Twilio config cache. A failure (SSM, KMS, bad config row) must not stop the worker: email, imports, PDFs and the
 * rest do not need Twilio. Returns false after logging (the error's class name only: its text could echo a name or value), and the caller then leaves the messaging jobs out.
 */
export async function startMessagingConfig(cache: { start(): Promise<void> } | undefined, log: (line: Record<string, unknown>) => void): Promise<boolean> {
  if (!cache) return false;
  try {
    await cache.start();
    return true;
  } catch (e) {
    log({ level: 'error', event: 'messaging.config_start_failed', kind: e instanceof Error ? e.name : 'unknown', note: 'messaging jobs are not run until the worker restarts' });
    return false;
  }
}
