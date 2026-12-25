/**
 * Phase 4a staging smoke (written for the operator; NOT run in CI and NOT run by the overnight work).
 *
 *   BMS_SESSION_FILE=<path> npx tsx scripts/staging-smoke-4a.ts
 *   (optional) SMOKE_COUNTRY_CODE=EG to pick the country; otherwise the first country where you hold both `dashboard` and `export`.
 *
 * Sign in to staging in a browser as a user who holds `export`, and save the two cookies to a file kept outside the repository.
 * The file holds either JSON `{"session":"<bms_session>","csrf":"<bms_csrf>"}` or the cookie text `bms_session=...; bms_csrf=...`.
 * The script talks only to https://staging.thirdpillar.us (it refuses any other host) and prints no cookie value.
 * What it does: reads /api/me; loads the dashboard for every country you can export from; requests a `month` PDF in English with
 * the snapshot versions the dashboard returned and a new Idempotency-Key; polls until the export is `done` (up to 3 minutes); asks
 * for the download link; fetches it and checks the body starts with `%PDF-`. It creates one export row and one audit trail; nothing else.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DashboardResponseSchema, ExportSchema } from '../packages/shared/src/index';

const STAGING_HOST = 'staging.thirdpillar.us';
const BASE = `https://${STAGING_HOST}`;
const POLL_MS = 2_000;
const LIMIT_MS = 3 * 60_000;

function fail(msg: string): never {
  console.error(`staging-smoke-4a: ${msg}`);
  process.exit(2);
}

const requested = process.env.SMOKE_API_URL;
if (requested && new URL(requested).hostname !== STAGING_HOST) {
  fail(`refusing to run: ${new URL(requested).hostname} is not the staging app host (${STAGING_HOST}). This script may only run against staging.`);
}
const file = process.env.BMS_SESSION_FILE;
if (!file) fail('BMS_SESSION_FILE is required: the path of a file holding your staging bms_session and bms_csrf cookies (see the header of this file).');

function readCookies(path: string): { session: string; csrf: string } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8').trim();
  } catch {
    return fail(`cannot read the file named by BMS_SESSION_FILE.`);
  }
  let session: string | undefined;
  let csrf: string | undefined;
  try {
    const j = JSON.parse(text) as { session?: string; csrf?: string };
    session = j.session;
    csrf = j.csrf;
  } catch {
    for (const part of text.split(/;\s*/)) {
      const [k, ...v] = part.split('=');
      if (k?.trim() === 'bms_session') session = v.join('=').trim();
      if (k?.trim() === 'bms_csrf') csrf = v.join('=').trim();
    }
  }
  if (!session || !csrf) return fail('the session file must hold both a bms_session and a bms_csrf cookie.');
  return { session, csrf };
}
const { session, csrf } = readCookies(file);

async function call<T>(method: 'GET' | 'POST', path: string, country: string | null, body?: object): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      cookie: `bms_session=${session}; bms_csrf=${csrf}`,
      'x-csrf-token': csrf,
      origin: BASE,
      'accept-language': 'en',
      ...(country ? { 'x-country-id': country } : {}),
      ...(body ? { 'content-type': 'application/json', 'Idempotency-Key': randomUUID() } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

interface Me { countries: Array<{ countryId: string; code: string; permissions: string[] }> }

async function main(): Promise<void> {
  const me = await call<Me>('GET', '/api/me', null);
  const wanted = process.env.SMOKE_COUNTRY_CODE;
  const mine = me.countries.filter((c) => c.permissions.includes('dashboard') && c.permissions.includes('export') && (!wanted || c.code === wanted));
  if (mine.length === 0) throw new Error(`no country where you hold both dashboard and export${wanted ? ` (${wanted})` : ''}; sign in as a Country Manager.`);
  const ids = mine.map((c) => c.countryId);
  console.log(`countries: ${mine.map((c) => c.code).join(', ')}`);

  // 1. the dashboard (x-country-id is one of the chosen countries; the handler checks them all)
  const qs = `countryIds=${ids.join(',')}&period=month`;
  const dash = DashboardResponseSchema.parse(await call<unknown>('GET', `/api/dashboard?${qs}`, ids[0]!));
  console.log(`dashboard: ${dash.countries.length} country(ies), as of ${dash.combined.asOf}`);

  // 2. a month PDF in English with exactly the snapshot versions on screen and a new Idempotency-Key (added by call())
  const versions = dash.countries.filter((c) => c.snapshotVersion).map((c) => ({ countryId: c.countryId, version: c.snapshotVersion! }));
  const created = await call<{ id: string }>('POST', '/api/reports/exports', ids[0]!, {
    kind: 'dashboard', countryIds: ids, period: { kind: 'month' }, sections: ['key_figures', 'applications', 'people_served', 'assistance'],
    lang: 'en', displayTimeZone: 'UTC', ...(versions.length ? { snapshotVersions: versions } : {}),
  });
  console.log(`export requested: ${created.id}`);

  // 3. poll until done, within 3 minutes
  const t0 = Date.now();
  let status = 'queued';
  for (;;) {
    const x = ExportSchema.parse(await call<unknown>('GET', `/api/reports/exports/${created.id}`, null));
    status = x.status;
    if (status === 'done') break;
    if (status === 'failed') throw new Error(`the export failed: ${x.error ?? 'unknown'} ${JSON.stringify(x.errorParams ?? {})}`);
    if (Date.now() - t0 > LIMIT_MS) throw new Error(`the export was still ${status} after 3 minutes`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  console.log(`export done in ${Math.round((Date.now() - t0) / 1000)} s`);

  // 4. the download link, then the file itself (no cookies go to the storage host)
  const { url } = await call<{ url: string }>('GET', `/api/reports/exports/${created.id}/download`, null);
  const link = new URL(url);
  if (link.protocol !== 'https:') throw new Error('the download link is not https');
  const res = await fetch(link);
  if (!res.ok) throw new Error(`the download from ${link.hostname} returned ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('the downloaded file does not start with %PDF-');
  console.log(`download ok: ${bytes.length} bytes from ${link.hostname}`);
  console.log('staging-smoke-4a: OK');
}

main().catch((e) => {
  console.error(`staging-smoke-4a: FAILED: ${(e as Error).message}`);
  process.exitCode = 1;
});
