/**
 * Phase 3c staging smoke (written for the operator; NOT run in CI, never run by the overnight work, and not run against
 * staging by whoever wrote it: 3c is not deployed yet).
 *
 *   APP_ENV=staging SMOKE_API_URL=https://staging.thirdpillar.us SMOKE_COUNTRY_ID=<gz uuid> SMOKE_PROGRAM_ID=<one-off program uuid> \
 *   SMOKE_HOUSEHOLD_ID=<a test family tagged smoke-3c> SMOKE_SESSION=<bms_session cookie> SMOKE_CSRF=<bms_csrf cookie> \
 *   SMOKE_ID_TOKEN=<Cognito ID token from the FieldClient app client> SMOKE_FIELD_PUBLIC_KEY=<base64 public key> \
 *   npx tsx scripts/staging-smoke-3c.ts
 *
 * Needs, all made by the operator first (see docs/runbooks/first-deploy.md, "Phase 3c"):
 *  - 3c deployed to staging, and the SSM parameter /bms/field-signing-key created BEFORE that deploy (the API refuses to
 *    boot without it); SMOKE_FIELD_PUBLIC_KEY is the matching public key printed by scripts/field-signing-key.ts;
 *  - a Country Manager signed in to staging in a browser (the two cookies), and an ID token of the same person from the
 *    FieldClient app client (sign in through its hosted UI and copy the id_token from the callback);
 *  - one test family (household) of that country, created by hand and named smoke-3c. It gets one handover.
 *
 * The script refuses unless APP_ENV=staging and the host is staging.thirdpillar.us. It makes a location and a distribution tagged
 * `smoke-3c`, lists the family, registers a test device, downloads the package, checks its Ed25519 signature and every chunk's
 * SHA-256, sends one sync batch with one test handover, sends it again (it must answer `replay`) and prints the ids. It
 * removes nothing: staging has no delete for these rows. Cancel the distribution and deactivate the location from the
 * screens, revoke the test device from the user's Devices tab. The handover stays in the audit trail; that is the point.
 */
import { createHash, randomUUID } from 'node:crypto';
import { PackageChunkSchema, PackageManifestSchema, SyncResultSchema, type PackageManifest } from '../packages/shared/src/index';
import { verifyManifest } from '../apps/api/src/modules/field/signing';

const TAG = 'smoke-3c';
const STAGING_HOST = 'staging.thirdpillar.us';

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`staging-smoke-3c: ${name} is required (see the header of this file).`);
    process.exit(2);
  }
  return v;
}

if (process.env.APP_ENV !== 'staging') {
  console.error(`staging-smoke-3c: refusing to run: APP_ENV is "${process.env.APP_ENV ?? ''}", not "staging". This script creates test rows and may only run against staging.`);
  process.exit(2);
}
const base = need('SMOKE_API_URL').replace(/\/$/, '');
const host = new URL(base).hostname;
// Only the exact staging app host.
if (host !== STAGING_HOST) {
  console.error(`staging-smoke-3c: refusing to run: ${host} is not the staging app host (${STAGING_HOST}). This script creates test rows and may only run against staging.`);
  process.exit(2);
}
const country = need('SMOKE_COUNTRY_ID');
const program = need('SMOKE_PROGRAM_ID');
const household = need('SMOKE_HOUSEHOLD_ID');
const session = need('SMOKE_SESSION');
const csrf = need('SMOKE_CSRF');
const idToken = need('SMOKE_ID_TOKEN');
const publicKey = need('SMOKE_FIELD_PUBLIC_KEY');
const APP_VERSION = process.env.SMOKE_APP_VERSION ?? '1.0.0';
const deviceId = randomUUID();
const created: { kind: string; id: string; name: string }[] = [];
let bearer = '';

const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

async function request(method: 'GET' | 'POST', p: string, headers: Record<string, string>, body?: object): Promise<{ text: string; json: unknown }> {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-country-id': country, origin: base, ...(method === 'POST' ? { 'Idempotency-Key': randomUUID() } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${text}`);
  return { text, json: text ? JSON.parse(text) : {} };
}
/** The web side, as a Country Manager's browser session. */
const web = async <T>(method: 'GET' | 'POST', p: string, body?: object): Promise<T> =>
  (await request(method, p, { cookie: `bms_session=${session}; bms_csrf=${csrf}`, 'x-csrf-token': csrf }, body)).json as T;
/** The phone side: bearer token and device headers, as the app sends them. */
const phone = (method: 'GET' | 'POST', p: string, body?: object) =>
  request(method, p, { authorization: `Bearer ${bearer}`, 'x-device-id': deviceId, 'x-app-version': APP_VERSION }, body);

async function main(): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);

  // 1. A location and a scheduled distribution with the test family on its list (the web side).
  const loc = await web<{ id: string }>('POST', '/api/locations', { name: `${TAG} hall`, address: `${TAG} test address`, mapUrl: 'https://maps.google.com/?q=31.5,34.46' });
  created.push({ kind: 'location', id: loc.id, name: `${TAG} hall` });
  const dist = await web<{ id: string; refCode?: string }>('POST', '/api/distributions', {
    programId: program, title: `${TAG} distribution`, status: 'scheduled', date: today, locationId: loc.id,
    fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household', currency: 'USD',
    items: [{ kind: 'cash', money: { amount: '1.00', currency: 'USD' } }], disclaimerEn: TAG, disclaimerAr: TAG,
  });
  created.push({ kind: 'distribution', id: dist.id, name: `${TAG} distribution ${dist.refCode ?? ''}`.trim() });
  await web('POST', `/api/distributions/${dist.id}/recipients`, { ids: [household] });

  // 2. The phone side: sign in with the FieldClient ID token (a bearer comes back, no cookie), register the device, read the settings.
  const exchanged = (await request('POST', '/api/auth/exchange', {}, { idToken, client: 'field', deviceId })).json as { token?: string };
  if (!exchanged.token) throw new Error('the sign-in exchange gave no bearer token (is the ID token from the FieldClient app client?)');
  bearer = exchanged.token;
  await phone('POST', '/api/field/devices', { deviceId, platform: 'android', model: `${TAG} test device`, osVersion: '14', appVersion: APP_VERSION });
  created.push({ kind: 'device', id: deviceId, name: `${TAG} test device (revoke it from the user's Devices tab)` });
  const config = (await phone('GET', '/api/field/config')).json as { minAppVersion?: string; onlineTimeoutMs?: number };
  if (typeof config.onlineTimeoutMs !== 'number') throw new Error('GET /api/field/config did not answer the field settings');

  // 3. Download one package and check it as the app does: the signature, then every chunk against the manifest.
  const manifest = PackageManifestSchema.parse((await phone('POST', `/api/field/distributions/${dist.id}/package`)).json) as PackageManifest;
  if (!verifyManifest(manifest, publicKey)) throw new Error('the package signature does not verify with SMOKE_FIELD_PUBLIC_KEY: the app built with that key would refuse this package');
  const recipients: ReturnType<typeof PackageChunkSchema.parse>['recipients'] = [];
  for (let i = 0; i < manifest.chunkCount; i++) {
    const chunk = await phone('GET', `/api/field/packages/${manifest.packageId}/chunks/${i}`);
    if (sha(chunk.text) !== manifest.chunkSha256[i]) throw new Error(`chunk ${i} does not match its hash in the manifest`);
    recipients.push(...PackageChunkSchema.parse(chunk.json).recipients);
  }
  const recipient = recipients[0];
  if (!recipient) throw new Error('the package holds no recipient: is the test family eligible and listed?');
  const collector = recipient.people.find((p) => p.mayCollect);
  if (!collector) throw new Error('the test family has no person who may collect (it needs a living head)');
  await phone('POST', `/api/field/packages/${manifest.packageId}/complete`);

  // 4. One sync batch with one test handover, sent twice: accepted (or accepted for review), then a replay.
  const item = {
    type: 'collection' as const, distributionId: dist.id,
    collection: {
      id: randomUUID(), recipientId: recipient.id, method: 'manual', mode: 'offline', deviceTime: new Date().toISOString(),
      collectedByPersonId: collector.id, identityChecked: true, receipt: 'paper', eligibilityId: recipient.eligibilityId, deviceId,
    },
  };
  const send = async () => SyncResultSchema.parse((await phone('POST', '/api/field/sync', { batchId: randomUUID(), deviceId, items: [item] })).json).items[0]!;
  const first = await send();
  if (first.status !== 'accepted') throw new Error(`the test handover was not accepted: ${JSON.stringify(first)}`);
  const again = await send();
  if (again.status !== 'replay') throw new Error(`the same handover sent again must answer replay, not ${JSON.stringify(again)}`);
  console.log(`staging-smoke-3c: OK (package ${manifest.chunkCount} chunk(s), signature verified, handover ${first.status}${first.flags?.length ? ` with ${first.flags.join(', ')}` : ''}, resend ${again.status})`);
}

main()
  .catch((e) => {
    console.error(`staging-smoke-3c: FAILED: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    console.log(`Rows created (tag ${TAG}); remove what the screens allow (cancel the distribution, deactivate the location, revoke the device):`);
    for (const c of created) console.log(`  ${c.kind}\t${c.id}\t${c.name}`);
  });
