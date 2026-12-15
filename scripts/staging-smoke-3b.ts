/**
 * Phase 3b staging smoke (written for the operator; NOT run in CI and not run by the overnight work).
 *
 *   APP_ENV=staging SMOKE_API_URL=https://app.thirdpillar.us SMOKE_COUNTRY_ID=<gz uuid> SMOKE_PROGRAM_ID=<one-off program uuid> \
 *   SMOKE_SESSION=<bms_session cookie> SMOKE_CSRF=<bms_csrf cookie> npx tsx scripts/staging-smoke-3b.ts
 *
 * Sign in to staging as a Country Manager in a browser and copy the two cookies. The script refuses unless
 * APP_ENV=staging. It creates only rows tagged `smoke-3b` (a location, a partner, one pending distribution with its
 * default station) and prints their ids; it removes nothing. Staging has no delete for locations, partners or
 * distributions: deactivate the location and the partner, and cancel the distribution, from the screens.
 * No beneficiary rows are created or touched; add families by hand if you want to walk the table.
 */
import { randomUUID } from 'node:crypto';
import { CreateDistributionSchema, LocationSchema, PartnerSchema } from '../packages/shared/src/index';

const TAG = 'smoke-3b';

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`staging-smoke-3b: ${name} is required (see the header of this file).`);
    process.exit(2);
  }
  return v;
}

if (process.env.APP_ENV !== 'staging') {
  console.error(`staging-smoke-3b: refusing to run: APP_ENV is "${process.env.APP_ENV ?? ''}", not "staging". This script creates test rows and may only run against staging.`);
  process.exit(2);
}

const STAGING_HOST = 'app.thirdpillar.us';
const base = need('SMOKE_API_URL').replace(/\/$/, '');
const host = new URL(base).hostname;
// Only the exact staging app host; localhost only as a dry run against a local API, still with APP_ENV=staging.
if (host !== STAGING_HOST && host !== 'localhost' && host !== '127.0.0.1') {
  console.error(`staging-smoke-3b: refusing to run: ${host} is not the staging app host (${STAGING_HOST}). This script creates test rows and may only run against staging.`);
  process.exit(2);
}
const country = need('SMOKE_COUNTRY_ID');
const program = need('SMOKE_PROGRAM_ID');
const session = need('SMOKE_SESSION');
const csrf = need('SMOKE_CSRF');
const created: { kind: string; id: string; name: string }[] = [];

async function call<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      cookie: `bms_session=${session}; bms_csrf=${csrf}`,
      'x-csrf-token': csrf,
      'x-country-id': country,
      origin: base,
      ...(method === 'POST' ? { 'Idempotency-Key': randomUUID() } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

async function main(): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);

  const loc = await call<{ id: string }>('POST', '/api/locations', LocationSchema.parse({
    name: `${TAG} hall`, address: `${TAG} test address`, mapUrl: 'https://maps.google.com/?q=31.5,34.46',
  }));
  created.push({ kind: 'location', id: loc.id, name: `${TAG} hall` });

  const partner = await call<{ id: string }>('POST', '/api/partners', PartnerSchema.parse({
    name: `${TAG} partner`, type: 'foundation', country: 'Jordan', address: `${TAG} address`, contactName: TAG, contactEmail: 'smoke-3b@example.org', contactPhone: '+962 0',
  }));
  created.push({ kind: 'partner', id: partner.id, name: `${TAG} partner` });

  const dist = await call<{ id: string; refCode?: string; stations: { id: string }[] }>('POST', '/api/distributions', CreateDistributionSchema.parse({
    programId: program, title: `${TAG} distribution`, status: 'pending', date: today, locationId: loc.id,
    fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household', currency: 'ILS',
    items: [{ kind: 'cash', money: { amount: '1.00', currency: 'ILS' } }], disclaimerEn: TAG, disclaimerAr: TAG,
  }));
  created.push({ kind: 'distribution', id: dist.id, name: `${TAG} distribution ${dist.refCode ?? ''}`.trim() });

  const read = await call<{ id: string; stations: unknown[] }>('GET', `/api/distributions/${dist.id}`);
  if (read.id !== dist.id || read.stations.length < 1) throw new Error('the distribution did not come back with its default station');
  const list = await call<{ items: { id: string }[] }>('GET', '/api/distributions?limit=50');
  if (!list.items.some((i) => i.id === dist.id)) throw new Error('the new distribution is not in the list');
  const dashboard = await call<unknown>('GET', `/api/distributions/${dist.id}/funding-summary`);
  if (!dashboard) throw new Error('funding-summary returned nothing');
  console.log('staging-smoke-3b: OK');
}

main()
  .catch((e) => {
    console.error(`staging-smoke-3b: FAILED: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    console.log(`Rows created (tag ${TAG}); remove them from the screens (deactivate, cancel):`);
    for (const c of created) console.log(`  ${c.kind}\t${c.id}\t${c.name}`);
  });
