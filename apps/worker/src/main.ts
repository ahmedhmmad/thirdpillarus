import { CompiledQuery, Kysely, PostgresDialect } from 'kysely';
import { parseAllowedRecipients, senderMode } from './recipient-allowlist';
import pg from 'pg';
import { ConfigCache, FakeTwilio, FetchTwilio, ssmSecretStore } from '@bms/messaging';
import { KMSClient } from '@aws-sdk/client-kms';
import { kmsOpener, linkResolver } from './messaging/link';
import { checkWatchHeartbeat, createBoss, registerJobs, startBoss, WORKER_POOL_SIZE } from './boss';
import { startMessagingConfig } from './messaging-boot';
import { jsonAlert } from './email-ports';
import { S3FileStore, S3ObjectStore } from './s3-object-store';
import { SesEmailSender } from './ses-email-sender';

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}

/**
 * What family messages are sent through. Real Twilio is called only when TWILIO_MODE=live is set on purpose: anything else (unset,
 * staging, development) uses the fake, which accepts every message and sends nothing. Messaging also ships paused.
 */
function messageSender(log: (line: Record<string, unknown>) => void, allowed: ReadonlySet<string> | null): FetchTwilio | FakeTwilio {
  const mode = senderMode(process.env.TWILIO_MODE, allowed, process.env.MESSAGING_ALL_RECIPIENTS);
  if (mode === 'refused') log({ level: 'error', event: 'messaging.live_refused', note: 'TWILIO_MODE=live needs MESSAGING_ALLOWED_RECIPIENTS, or MESSAGING_ALL_RECIPIENTS=yes in production: using the fake' });
  log({ event: 'messaging.sender', mode: mode === 'live' ? 'live' : 'fake', allowlist: allowed ? allowed.size : 'none' });
  return mode === 'live' ? new FetchTwilio() : new FakeTwilio();
}

async function main(): Promise<void> {
  const url = need('DATABASE_URL');
  const allowedRecipients = parseAllowedRecipients(process.env.MESSAGING_ALLOWED_RECIPIENTS); // a malformed list stops the worker here
  // Staff emails carry a link to the web app: refuse to run in a deployed environment without it.
  if (!process.env.APP_BASE_URL && process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') throw new Error('APP_BASE_URL is required');
  // The PDF exports are written to the files bucket (outside tests, a missing bucket would fail every export at the upload).
  if (!process.env.FILES_BUCKET && process.env.NODE_ENV !== 'test') throw new Error('FILES_BUCKET is required');
  const role = process.env.DB_ROLE ?? 'app_worker';
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error(`Invalid role name: ${role}`);
  const db = new Kysely({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: url, max: WORKER_POOL_SIZE }),
      onCreateConnection: async (c) => {
        await c.executeQuery(CompiledQuery.raw(`set role ${role}`));
      },
    }),
  });
  // pg-boss manages its own schema, so it connects as the migration-capable owner role.
  const bossUrl = process.env.BOSS_DATABASE_URL ?? url;
  const boss = createBoss(bossUrl);
  await startBoss(boss, bossUrl);
  const region = process.env.AWS_REGION;
  // The Twilio set (read by version from SSM, reloaded on notification) for the daily sync. Without the key alias the sync is not run.
  const alias = process.env.MESSAGING_KEY_ALIAS;
  const configCache = alias ? new ConfigCache(db, ssmSecretStore(region, alias), url) : undefined;
  const log = (l: Record<string, unknown>): void => console.log(JSON.stringify(l));
  let messagingOn = await startMessagingConfig(configCache, log);
  // Messages carry links by reference; without the ID-number key the worker cannot build them. Outside test and development that is a
  // configuration error: say so once and leave the messaging jobs out (everything else still runs), instead of holding every row.
  if (messagingOn && !process.env.ID_NUMBER_KEY_ID && process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') {
    log({ level: 'error', event: 'messaging.id_number_key_missing', note: 'ID_NUMBER_KEY_ID is not set: messaging jobs are not run until it is' });
    messagingOn = false;
  }
  await checkWatchHeartbeat(db, jsonAlert);
  await registerJobs(boss, {
    db,
    sender: new SesEmailSender({ from: need('SES_FROM'), familyFrom: process.env.SES_FAMILY_FROM || undefined }, region),
    s3: new S3ObjectStore(need('AUDIT_BUCKET'), region),
    files: process.env.FILES_BUCKET ? new S3FileStore(process.env.FILES_BUCKET, region) : undefined,
    alert: jsonAlert,
    messaging: configCache && messagingOn ? { config: configCache, twilio: new FetchTwilio(), sender: messageSender(log, allowedRecipients), allowedRecipients } : undefined,
    oxrAppId: process.env.OXR_APP_ID || undefined,
    baseUrl: process.env.APP_BASE_URL ?? 'http://localhost:5173', // unset only in test/development (guarded above)
    // Family messages that carry a link name its token; the worker unseals it with the ID-number key when it sends.
    links: process.env.ID_NUMBER_KEY_ID ? linkResolver(kmsOpener(new KMSClient({ region }), process.env.ID_NUMBER_KEY_ID), process.env.APP_BASE_URL ?? 'http://localhost:5173') : undefined,
  });
  const stop = async (): Promise<void> => {
    await boss.stop({ graceful: true });
    await configCache?.stop();
    await db.destroy();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
