// One-time operator script: creates the first System Admin of a new environment. See docs/runbooks/first-admin.md.
//   tsx apps/api/scripts/create-first-admin.ts --email <email> --name-en <name> [--name-ar <name>] [--locale ar|en]
// Env: DATABASE_URL (the API's login, bms_api), COGNITO_USER_POOL_ID, AWS_REGION. AWS credentials come from the
// operator's own sign-in (aws sso login). Refuses (exit 2) while any active user holds system_admin.
// Prints the temporary password once, to stdout. Nothing else it writes contains the password.
import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { generateTemporaryPassword } from '@bms/shared';
import { createDb } from '../src/platform/db';
import { CognitoIdentityProvider } from '../src/modules/identity/cognito.identity-provider';
import { createFirstAdmin, FirstAdminRefused } from '../src/modules/identity/first-admin';

function fail(msg: string, code = 1): never {
  console.error(`create-first-admin: ${msg}`);
  process.exit(code);
}

let args;
try {
  args = parseArgs({
    options: { email: { type: 'string' }, 'name-en': { type: 'string' }, 'name-ar': { type: 'string' }, locale: { type: 'string' } },
    strict: true,
  }).values;
} catch (e) {
  fail((e as Error).message, 64);
}
if (!args.email || !args['name-en']) fail('--email and --name-en are required', 64);
if (args.locale !== undefined && args.locale !== 'ar' && args.locale !== 'en') fail('--locale must be ar or en', 64);

const url = process.env.DATABASE_URL;
const poolId = process.env.COGNITO_USER_POOL_ID;
const region = process.env.AWS_REGION;
if (!url || !poolId || !region) fail('DATABASE_URL, COGNITO_USER_POOL_ID and AWS_REGION are required', 64);

// Generated here, so this script can redact it from any error it prints.
const temporaryPassword = generateTemporaryPassword();
const db = createDb({ url, role: process.env.DB_ROLE ?? 'app_api', max: 1 });
try {
  const out = await createFirstAdmin(db, new CognitoIdentityProvider(poolId, region), {
    email: args.email,
    nameEn: args['name-en'],
    nameAr: args['name-ar'],
    locale: args.locale as 'ar' | 'en' | undefined,
  }, () => temporaryPassword);
  console.log(`Created the first System Admin ${args.email.trim().toLowerCase()} (user id ${out.userId}).`);
  console.log(`Temporary password (shown once; give it to the person over a separate channel): ${out.temporaryPassword}`);
  console.log('At first sign-in they must choose a new password. Two-step sign-in (TOTP) is optional; they can turn it on under Two-step sign-in.');
} catch (e) {
  await db.destroy();
  if (e instanceof FirstAdminRefused) fail(`refused: ${e.message}`, 2);
  // Never echo the connection string (it contains the database password) or the temporary password.
  fail(String((e as Error).message ?? e).split(url).join('<redacted>').split(temporaryPassword).join('<redacted>'));
}
await db.destroy();
