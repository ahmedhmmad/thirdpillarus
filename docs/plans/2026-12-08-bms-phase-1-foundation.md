# BMS Phase 1: Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deployed, bilingual staff system where invited staff sign in with TOTP and manage users, per-country roles, countries, programs and hand-entered rates, with every change in a tamper-evident audit log.

**Architecture:** A TypeScript monorepo. A NestJS API and a pg-boss worker run in Docker Compose on one EC2 t4g.small, behind CloudFront, with RDS PostgreSQL 16. Country isolation is enforced twice, by API permission checks and by PostgreSQL RLS. The React web app is served from S3 through CloudFront. Everything is defined in AWS CDK.

**Tech Stack:** pnpm workspaces, TypeScript 5, NestJS 10, Kysely, Zod, pg-boss, React 18 + Vite + TanStack Query + i18next (ICU), Vitest, Testcontainers (postgres:16), Playwright, AWS CDK v2, GitHub Actions.

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md`. Roadmap: `docs/plans/2026-12-08-bms-implementation-roadmap.md`.

## Global Constraints
- Region `us-east-1`. Weekly snapshot copy to `us-west-2`.
- Money is `amount_minor bigint` + `currency char(3)`. Never floats. Amounts cross the API as strings. JOD has 3 minor digits; ILS, EGP and USD have 2.
- Rates: `usd_per_unit numeric(20,10)`. USD equivalents round **half-to-even** to whole cents.
- Times are stored as `timestamptz` in UTC and shown in the record's country time zone (Africa/Cairo, Asia/Gaza, Asia/Hebron).
- Every table has UUID `id`, `created_at`, `created_by`.
- RLS policies take the form `country_id = ANY ((SELECT app.staff_country_ids()))`. Global reference rows (`country_id IS NULL`) can be read by every country.
- The app's database role has no UPDATE, DELETE or TRUNCATE on `rates` or `audit_log`, and owns no tables.
- Number and date formatting uses the locale `ar-u-nu-latn`. Formatted output never contains ٠–٩.
- Only logical CSS properties (enforced by lint).
- Starting web bundle under 200 KB compressed. At most 2 API calls per screen.
- Web session: `httpOnly`, `Secure`, `SameSite=Lax` cookie plus a CSRF token, idle timeout 30 min, ended within 5 min of deactivation.
- Connection budget: API pool 8, worker 4, pg-boss 4.
- Test runner: Vitest. Database tests use a real PostgreSQL 16 through Testcontainers. *My call (left to the builder in §11).*

## Review Focus
1. **Arabic-Indic digits typed into a rate or amount field** (`٣٫٥`) are accepted and converted, never rejected or misread. Test in Task 2.
2. **A user who holds roles in two countries** sees both countries' rows, and no rows from a third. Test in Task 5.
3. **A per-person override that tries to grant a locked permission** (rates, ledger, zakat settings, users) has no effect. Test in Task 8.
4. **A second rate for the same date, currency and country** is stored as a correction (a new row that supersedes the old one), and the original is never changed. Test in Task 7.
5. **A request that reaches the EC2 instance without the CloudFront origin header** gets 403, even on `/health`, except the internal health check on localhost. Test in Task 6.

---

### Task 1: Monorepo, CI and test harness

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.eslintrc.cjs`, `vitest.workspace.ts`
- Create: `packages/test-db/src/index.ts` (Testcontainers helper)
- Create: `.github/workflows/ci.yml`
- Test: `packages/test-db/src/index.test.ts`

**Interfaces:**
- Produces: `startTestDb(): Promise<{ url: string; migrate(): Promise<void>; asRole(role: DbRole, countryIds?: string[], userId?: string): Kysely<DB>; stop(): Promise<void> }>`, with `type DbRole = 'app_api' | 'app_worker' | 'app_hooks' | 'app_public' | 'app_migrator'`.

- [ ] **Step 1: Write the failing test** `startTestDb › runs migrations and connects as app_api`. It asserts that `select current_user` returns `app_api`.
- [ ] **Step 2: Run** `pnpm -w test packages/test-db`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the workspace and the helper: a `postgres:16` container, migrations run as `app_migrator` (Task 3 supplies the runner, so stub it with an empty migration list for now), and `asRole` connecting with `SET ROLE` and `set_config('app.country_ids', ...)` and `set_config('app.user_id', ...)`.
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Add CI** with these jobs: `lint`, `typecheck`, `test` (with Docker), and `i18n-keys` (added in Task 12). Lint includes `eslint-plugin-css-logical` for `apps/web`.
- [ ] **Step 6: Commit** `chore: monorepo, CI and test database harness`.

### Task 2: Money and digits in `packages/shared`

**Files:**
- Create: `packages/shared/src/money.ts`, `packages/shared/src/digits.ts`, `packages/shared/src/currencies.ts`
- Test: `packages/shared/src/money.test.ts`, `packages/shared/src/digits.test.ts`

**Interfaces:**
- Produces:
  - `CURRENCY_DIGITS: Record<'USD'|'EGP'|'ILS'|'JOD', 2|3>`
  - `class Money { readonly minor: bigint; readonly currency: CurrencyCode; static parse(text: string, c: CurrencyCode): Money; toString(): string; add(m: Money): Money /* throws CurrencyMismatchError */; }`
  - `toUsdMinor(m: Money, usdPerUnit: string /* numeric(20,10) as text */): bigint` (half-to-even, to cents)
  - `normalizeDigits(s: string): string` (Arabic-Indic and Persian digits → ASCII, `٫` → `.`, `٬` → removed)
  - `MoneySchema: z.ZodType<{ amount: string; currency: CurrencyCode }>`

- [ ] **Step 1: Write failing tests:**
```ts
expect(Money.parse('12.345', 'JOD').minor).toBe(12345n);
expect(() => Money.parse('12.345', 'ILS')).toThrow(/too many decimals/);
expect(() => Money.parse('1', 'EGP').add(Money.parse('1', 'ILS'))).toThrow(CurrencyMismatchError);
expect(toUsdMinor(Money.parse('0.05', 'ILS'), '0.5000000000')).toBe(2n);  // 2.5 cents → 2 (even)
expect(toUsdMinor(Money.parse('0.07', 'ILS'), '0.5000000000')).toBe(4n);  // 3.5 → 4
expect(toUsdMinor(Money.parse('1.000', 'JOD'), '1.4104372355')).toBe(141n);
expect(normalizeDigits('٣٫٥')).toBe('3.5');
expect(normalizeDigits('۱۲')).toBe('12');
expect(Money.parse(normalizeDigits('١٢٬٣٤٥٫٦'), 'EGP').toString()).toBe('12345.60');
```
- [ ] **Step 2: Run** `pnpm test packages/shared`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use `bigint` arithmetic only. For `toUsdMinor`, scale the rate to an integer with 10 decimals, multiply, and divide with half-to-even rounding on the remainder.
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): Money type, half-even USD conversion, digit normalization`.

### Task 3: Migrations, database roles and the identity and reference schema

**Files:**
- Create: `db/migrations/0001_roles.sql`, `0002_reference.sql`, `0003_identity.sql`, `db/migrate.ts`
- Test: `db/migrations.test.ts`

**Interfaces:**
- Produces:
  - Database roles: `app_owner` (owns tables, NOLOGIN), `app_migrator`, `app_api`, `app_worker`, `app_hooks`, `app_public`. None has `BYPASSRLS`.
  - Tables:
    - `currencies(code char(3) pk, minor_digits smallint)`, seeded with USD 2, EGP 2, ILS 2, JOD 3.
    - `countries(id, code, name_ar, name_en, currency, phone_code, time_zone, settings jsonb, locked_at)`, seeded with EG, GZ and WB.
    - `programs(...)` and `program_countries(program_id, country_id)`.
    - `users(id, email citext unique, cognito_sub unique, name_ar, name_en, locale, deactivated_at)`.
    - `user_country_roles(user_id, country_id, role)`, where `role` is in `('system_admin','country_manager','finance','case_worker','intake_only','view_only','sharia_reviewer')`.
    - `user_permission_overrides(user_id, country_id, permission, effect)`.
  - `db/migrate.ts` exports `migrate(url: string): Promise<void>`. It applies files in order, records them in `schema_migrations`, and refuses to run if a file applied earlier has changed (sha256 check).

- [ ] **Step 1: Write failing tests:**
  - `migrate is idempotent`: running it twice applies 0 new files.
  - `edited applied migration is refused`.
  - `app_api cannot DROP or ALTER tables`.
  - `JOD has 3 minor digits`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Write the SQL and the runner.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): roles, reference and identity schema, migration runner`.

### Task 4: Audit log (generic trigger, add-only, nightly export)

**Files:**
- Create: `db/migrations/0004_audit.sql`, `apps/worker/src/jobs/audit-export.ts`
- Test: `db/audit.test.ts`, `apps/worker/src/jobs/audit-export.test.ts`

**Interfaces:**
- Produces:
  - `audit_log(id bigserial, at, table_name, row_id, action, before jsonb, after jsonb, changed_fields text[], user_id, request_id, kind 'row'|'business', reason, context jsonb)`
  - `app.attach_audit(table regclass, sensitive_columns text[] default '{}')`. Every business table calls it in its migration.
  - `app.audit_business(kind text, reason text, context jsonb)` (SECURITY DEFINER)
  - The API sets `app.user_id` and `app.request_id` with `set_config(..., true)` per transaction.
  - Worker job `audit.export-daily` (cron `15 0 * * *` UTC). It writes `audit/YYYY-MM-DD.jsonl.gz` to the Object Lock bucket. The first line is `{"prev_sha256": "<hash of the previous day's file>"}`.

- [ ] **Step 1: Write failing tests:**
  - `update on users writes before/after and user_id/request_id`.
  - `sensitive column change records only the field name`: attach with `{'name_ar'}` in the test. `before` and `after` must not contain the value, and `changed_fields` contains `'name_ar'`.
  - `app_api cannot update or delete audit_log`: expect a permission-denied error.
  - `export chains hashes`: day 2's `prev_sha256` equals the sha256 of day 1's file. Use an in-memory S3 stub here, since this is the one place a stub is fine.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** the trigger in plpgsql, `attach_audit` on `users`, `user_country_roles`, `user_permission_overrides`, `countries` and `programs`, and the export job.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(audit): generic audit trigger, business entries, chained nightly export`.

### Task 5: RLS and session country scope

**Files:**
- Create: `db/migrations/0005_rls.sql`
- Test: `db/rls.test.ts`

**Interfaces:**
- Produces:
  - `app.staff_country_ids() returns uuid[]` (STABLE). It reads `current_setting('app.country_ids', true)`, and returns empty when unset.
  - A policy helper convention: per table, `USING (country_id = ANY ((SELECT app.staff_country_ids())))`, plus `OR country_id IS NULL` on global reference tables, for reads only.
  - Phase 1 country-scoped tables: `user_country_roles`, `user_permission_overrides`, `program_countries`. `rates` gets its policy in Task 7.

- [ ] **Step 1: Write failing tests:**
  - `user scoped to GZ+WB sees both, not EG`: seed one row each. `asRole('app_api', [gz, wb])` returns 2 rows.
  - `no country setting sees nothing`.
  - `policy evaluates staff_country_ids once`: `EXPLAIN` contains `InitPlan`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** the policies with `ENABLE` and `FORCE ROW LEVEL SECURITY`.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): country RLS with once-per-query scope`.

### Task 6: API platform (transactions, origin guard, validation, idempotency, OpenAPI)

**Files:**
- Create: `apps/api/src/platform/{db.ts,tx.ts,origin.guard.ts,zod.pipe.ts,idempotency.interceptor.ts,openapi.ts,health.controller.ts}`, `apps/api/src/main.ts`
- Create: `db/migrations/0007_idempotency.sql`
- Test: `apps/api/test/platform.e2e.test.ts`

**Interfaces:**
- Produces:
  - `withTx<T>(ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T>`, where `RequestCtx = { userId: string; countryIds: string[]; requestId: string }`. It opens the transaction and sets `app.user_id`, `app.request_id` and `app.country_ids` (local to the transaction).
  - `@Permission(p: PermissionName, scope: 'country'|'global')`, a decorator that every route must carry.
  - `OriginGuard`: rejects with 403 unless the `x-origin-secret` header matches SSM `/bms/origin-secret` (cached for 5 min, accepting the current and previous values so it can rotate). `/health` from `127.0.0.1` is exempt.
  - `IdempotencyInterceptor` on routes marked `@Idempotent()`. It stores `(user_id, key, request_sha256, response, created_at)`, kept for 7 days.

- [ ] **Step 1: Write failing tests:**
  - `request without origin header → 403` (Review Focus 5).
  - `every route declares @Permission`: walk the Nest router and fail on any route without it.
  - `idempotent replay returns same body; same key different body → 422`.
  - `withTx sets app.country_ids visible to RLS`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** Use `pg` with a pool of max 8.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): transactions with session scope, origin guard, idempotency, OpenAPI`.

### Task 7: Rates (schema, metal conversion, confirmation checks)

**Files:**
- Create: `db/migrations/0006_rates.sql`, `packages/shared/src/metals.ts`, `apps/api/src/modules/rates/{rates.service.ts,rates.controller.ts,rates.schemas.ts}`
- Test: `packages/shared/src/metals.test.ts`, `apps/api/src/modules/rates/rates.service.test.ts`

**Interfaces:**
- Consumes: `Money` and `normalizeDigits` (Task 2), `withTx` and `@Permission` (Task 6), and `attach_audit` (Task 4).
- Produces:
  - Table `rates(id, rate_date date, currency char(3), country_id uuid null, usd_per_unit numeric(20,10), source 'manual'|'feed', status 'proposed'|'confirmed', supersedes_id uuid null, reason text null, created_by, created_at)`, with:
    - `UNIQUE NULLS NOT DISTINCT (rate_date, currency, country_id) WHERE supersedes_id IS NULL`
    - `CHECK (country_id IS NULL OR currency IN ('XAU','XAG'))`
    - `app_api` gets INSERT and SELECT only. `app.confirm_rate(id)` is SECURITY DEFINER and only moves `proposed` to `confirmed`.
  - `metalToUsdPerGram24k(input: { price: string; currency: CurrencyCode|'USD'; unit: 'gram'|'troy_ounce'; karat: 24|21|18; usdPerUnit?: string }): string`
  - `feedMetalToUsdPerGram(unitsPerUsd: string): string`, defined as `1 / value / 31.1034768`.
  - `RatesService.enter(input): Promise<RateRow>`, `RatesService.confirmDay(date, countryId|null, reasons): Promise<void>`, `RatesService.rateFor(currency, date, countryId?): Promise<{ id; usdPerUnit; stale: boolean } | null>` (the latest confirmed rate on or before the date, following corrections).
  - Permission: `rates` (locked to Finance, Task 8).

- [ ] **Step 1: Write failing tests:**
```ts
expect(feedMetalToUsdPerGram('0.0005')).toBe('64.3014931373');   // 1/0.0005/31.1034768, half-even to 10 dp
expect(metalToUsdPerGram24k({ price:'3200', currency:'EGP', unit:'gram', karat:21, usdPerUnit:'0.0200000000' }))
  .toBe('73.1428571429');                                          // 3200 × 0.02 × 24/21
expect(metalToUsdPerGram24k({ price:'2000', currency:'USD', unit:'troy_ounce', karat:24 }))
  .toBe('64.3014931373');
```
  Service tests, against the real database:
  - `confirmDay refuses when only gold is present`.
  - `ratio 25 is blocked, ratio 120 warns, ratio 80 passes`.
  - `>10% change without reason is refused; with reason passes`.
  - `second entry for same date/currency is stored with supersedes_id, original row unchanged` (Review Focus 4).
  - `rateFor returns the latest confirmed on or before date, using the correction`.
  - `app_api cannot UPDATE rates`.
  - `rateFor flags stale when the rate is more than 3 days old` (returns `{ stale: true }` and queues a Finance alert; saving is not blocked).
  - `a local metal price for EG is visible to EG staff only; a global rate is visible to all countries`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** Use decimal arithmetic only (`decimal.js`, precision 30), and round results half-to-even to 10 decimals to fit `numeric(20,10)`. Call `app.attach_audit('rates')`. The plausible-range bounds are country settings with starting values gold 20–500 and silver 0.2–10 USD per gram. *My call, as a builder setting (§11).*
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(rates): immutable rates, metal conversion, confirmation checks`.

### Task 8: Permission engine

**Files:**
- Create: `packages/shared/src/permissions.ts`, `apps/api/src/modules/identity/permissions.service.ts`
- Test: `apps/api/src/modules/identity/permissions.service.test.ts`

**Interfaces:**
- Produces:
  - `PERMISSIONS`: the 17 from the mockup plus `approve_applications`, `approve_overrides`, `rates`, `ledger_record_spend`, `ledger_payout_revoke` (§3).
  - `ROLE_PERMISSIONS: Record<Role, PermissionName[]>`
  - `LOCKED: Record<PermissionName, Role[]>`, containing: `document_types`, `country_settings`, `programs`, `users` → system_admin; `zakat_settings` → system_admin, sharia_reviewer; `rates`, `ledger_record_spend`, `ledger_payout_revoke` → finance; `approve_applications`, `approve_overrides` → country_manager, system_admin.
  - `PermissionsService.can(userId, countryId, p): Promise<boolean>`
  - `PermissionsService.countriesWith(userId, p): Promise<string[]>`
  - `medical` is off for every role and granted only by override.

- [ ] **Step 1: Write failing tests:**
  - `case worker in GZ can intake in GZ, not in EG`.
  - `override grant of rates to a case worker has no effect` (Review Focus 3).
  - `override revoke removes a role permission`.
  - `system_admin does not hold rates`.
  - `medical only via override`.
  - `sharia_reviewer holds only zakat_settings plus the zakat read permissions`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** it. Results are cached per request.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(identity): permission engine with locked permissions`.

### Task 9: Authentication and sessions

**Files:**
- Create: `apps/api/src/modules/auth/{auth.controller.ts,session.service.ts,csrf.guard.ts}`, `db/migrations/0008_sessions.sql`
- Test: `apps/api/src/modules/auth/auth.e2e.test.ts`

**Interfaces:**
- Consumes: `PermissionsService` (Task 8), `withTx` (Task 6).
- Produces:
  - `POST /api/auth/exchange { idToken }`: verifies the Cognito JWT (with `aws-jwt-verify`), requires a matching non-deactivated `users.cognito_sub` or invited email, and sets the `bms_session` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`) plus a `bms_csrf` cookie.
  - `POST /api/auth/logout`
  - `SessionGuard`: idle timeout of 30 min, sliding. It re-checks `deactivated_at` and `countries.locked_at` at most every 60 s, so sessions end within 5 min.
  - `CsrfGuard`: state-changing methods must echo `bms_csrf` in `x-csrf-token`.
  - Table `sessions(id, user_id, created_at, last_seen_at, ended_at)`.

- [ ] **Step 1: Write failing tests.** Sign test JWTs with a local JWKS.
  - `uninvited email → 403`.
  - `deactivated user's session ends within 60 s`.
  - `POST without CSRF → 403`.
  - `idle 31 min → 401`.
  - `cookie flags are HttpOnly, Secure, SameSite=Lax`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** it.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): Cognito exchange, session cookie, CSRF, deactivation`.

### Task 10: Users, roles, countries and programs endpoints

**Files:**
- Create: `apps/api/src/modules/identity/{users.controller.ts,users.service.ts}`, `apps/api/src/modules/reference/{countries.*,programs.*}`, `packages/shared/src/schemas/{users,countries,programs}.ts`
- Test: `apps/api/src/modules/identity/users.e2e.test.ts`, `apps/api/src/modules/reference/reference.e2e.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 6, 8 and 9.
- Produces:
  - `GET/POST /api/users`, `POST /api/users/:id/roles`, `DELETE /api/users/:id/roles/:countryId/:role`, `POST /api/users/:id/overrides`, `POST /api/users/:id/deactivate`. All require `users`. Invite creates the Cognito user through `AdminCreateUser` (an `IdentityProvider` interface, faked in tests) and sends the invite email through Task 11.
  - `GET /api/countries` (any signed-in user), `PATCH /api/countries/:id/settings` (`country_settings`).
  - `GET/POST /api/programs`, `POST /api/programs/:id/countries` (`programs`).
  - List endpoints use cursor pagination: `?cursor=&limit=` (default 50, max 200), returning `{ items, nextCursor }`.
  - Each grant, revoke and override writes `app.audit_business('role_change', reason, ...)`.
  - Lockdown: `POST /api/countries/:id/lock` by one system admin. `POST /api/countries/:id/unlock` needs two different system admins within 24 h (`country_unlock_approvals`).

- [ ] **Step 1: Write failing tests:**
  - `granting a role writes a business audit entry with reason`.
  - `limit=500 is clamped to 200`.
  - `unlock by same admin twice is refused; by a second admin succeeds`.
  - `lock ends that country's sessions`.
  - `country manager cannot create users`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** the endpoints.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(identity,reference): users, roles, overrides, countries, programs, lockdown`.

### Task 11: Worker, pg-boss and staff email through SES

**Files:**
- Create: `apps/worker/src/{main.ts,boss.ts}`, `apps/worker/src/jobs/send-email.ts`, `apps/api/src/modules/notify/{notify.service.ts}`, `db/migrations/0009_outbox.sql`, `packages/shared/src/email-templates/{invite,status-changes}.{ar,en}.mjml`
- Test: `apps/worker/src/jobs/send-email.test.ts`, `apps/api/src/modules/notify/notify.service.test.ts`

**Interfaces:**
- Produces:
  - Table `outbox_messages(id, idempotency_key unique, channel 'email'|'whatsapp'|'sms', recipient_kind 'staff'|'household', template, vars jsonb, status 'queued'|'sending'|'sent'|'delivered'|'read'|'failed', provider_id, cost_minor, ...)`
  - `NotifyService.queueStaffEmail(tx, { userId, template: 'invite'|'status_changes', vars, idempotencyKey }): Promise<void>`. It inserts the row **and** its pg-boss job in the same `tx`, using pg-boss's `db` option.
  - **Staff email templates may only use the variables `{recipientName, link, count}`.** They never contain beneficiary names or zakat status (§5, the approved change to item 14).
  - Job `email.send`: marks the row `sending`, calls SES, and stores the `MessageId`. A row found in `sending` on a retry is not resent until it has been checked (SES has no lookup, so mark it `failed` and alert).
  - pg-boss archive retention of 14 days. An alert fires on a job that ends `failed` after its last retry.

- [ ] **Step 1: Write failing tests:**
  - `queue + rollback leaves no row and no job`.
  - `same idempotency key queued twice sends once`.
  - `template with a non-allowlisted var is refused`.
  - `crash after SES accepted (row in sending) is not resent`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** it, with the SES client behind an interface that's faked in tests.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(notify): transactional outbox, pg-boss worker, SES staff email`.

### Task 12: Web app shell, i18n and RTL

**Files:**
- Create: `apps/web/` (Vite), `apps/web/src/i18n/{index.ts,format.ts}`, `packages/shared/src/i18n/{ar,en}.json`, `apps/web/src/app/{Shell.tsx,routes.tsx}`, `apps/web/public/fonts/*` (subset with `--layout-features='*'`), `scripts/check-i18n-keys.ts`, `scripts/export-arb.ts`
- Test: `apps/web/src/i18n/format.test.ts`, `apps/web/e2e/shell.spec.ts`

**Interfaces:**
- Consumes: the OpenAPI client generated from Task 6 (`openapi-typescript`).
- Produces:
  - `formatNumber(n, lang)`, `formatMoney(m: Money, lang)` and `formatDate(d, countryTz, viewerTz, lang)`. They always use `ar-u-nu-latn` for Arabic, and append "(Gaza time)" when the zones differ.
  - `<Ltr>` for IDs, phone numbers, amounts and URLs. Typed text uses `dir="auto"`.
  - The shell sets `<html dir lang>` from the user's locale.
  - CI gates:
    - `check-i18n-keys` fails on any key missing from ar or en.
    - `size-limit` fails on an entry over 200 KB brotli.

- [ ] **Step 1: Write failing tests:**
  - `formatMoney(JOD 12.345, 'ar') contains no ٠-٩ and shows 12.345`.
  - `formatDate in Asia/Gaza for a viewer in America/New_York is labelled`.
  - The Playwright test `arabic user gets dir=rtl and chevrons flip`.
  - `missing ar key fails the check script`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** it. Fonts are IBM Plex Sans Arabic, League Spartan and the mockup's Latin fonts, self-hosted. Arabic line height comes from per-language tokens.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): shell, bilingual RTL, Latin-digit formatting, CI gates`.

### Task 13: Web screens for sign-in, users, countries, programs, rates and audit

**Files:**
- Create: `apps/web/src/features/{auth,users,countries,programs,rates,audit}/*`
- Create: `apps/api/src/modules/audit/audit.controller.ts`, which exposes `GET /api/audit` (permission `audit`, cursor-paginated, with sensitive values masked by the reader's permissions)
- Test: `apps/web/e2e/{users,rates}.spec.ts`

**Interfaces:**
- Consumes: the endpoints from Tasks 7, 9 and 10, and the audit table from Task 4. The visual reference is the mockup's `Users`, `Settings` and `Audit` screens.
- Produces: routes `/users`, `/countries`, `/programs`, `/rates` and `/audit`.

- [ ] **Step 1: Write failing tests:**
  - `Finance enters a 21k EGP gold price and sees USD/gram and nisab preview before saving`.
  - `entering ٣٫٥ in a rate field saves 3.5` (Review Focus 1).
  - `each screen makes ≤2 API calls on load`: count requests in Playwright.
  - `non-finance user does not see the rates entry form`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** the screens. The nisab preview shows "settings not set" until Phase 2's zakat settings exist.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): admin screens for users, countries, programs, rates, audit`.

### Task 14: AWS infrastructure in CDK

**Files:**
- Create: `infra/bin/bms.ts`, `infra/lib/{network,data,compute,edge,identity,backup,monitoring}-stack.ts`, `infra/compose/docker-compose.yml`
- Test: `infra/test/*.test.ts` (CDK assertions)

**Interfaces:**
- Produces: these stacks, parameterized by `env: 'prod'|'staging'`.
  - **Network:** a VPC with no NAT gateway, public and isolated subnets, and S3 and SSM VPC endpoints as needed. The EC2 security group allows inbound 443 only from the prefix list `com.amazonaws.global.cloudfront.origin-facing`.
  - **Data:** RDS PostgreSQL 16 `db.t4g.micro`, Single-AZ, 20 GB, backups kept 14 days, `pg_stat_statements`, and a weekly snapshot copy to `us-west-2`. S3 buckets: web, files (versioned, private), and audit (Object Lock COMPLIANCE, retention 7 years).
  - **Compute:** EC2 `t4g.small` with 2 GB swap in user data, SSM only (no key pair, port 22 closed), Patch Manager, and ECR repositories with scan on push. Compose memory limits: api 512 MB ×2 during deploys, worker 512 MB, plus the PDF concurrency of 1.
  - **Edge:** CloudFront with S3 for `/*` and the EC2 origin over HTTPS for `/api/*` and `/hooks/*`, uncached, with the custom header `x-origin-secret`. HTTP/3, Brotli, a 1-year immutable cache for hashed assets, and no cache on `index.html`.
  - **Identity:** a Cognito user pool with TOTP required, no self sign-up, Google and Microsoft identity providers, and emails through SES. A verified SES domain with DKIM.
  - **Backup:** an AWS Backup vault with Vault Lock. The cross-account copy is a parameter.
  - **Keys and secrets:** customer-managed KMS keys for RDS, S3, EBS and backups, a separate key for ID-number envelope encryption, and the ID HMAC key in Parameter Store (SecureString). The origin secret lives in Parameter Store and is rotated by a scheduled Lambda that updates CloudFront and SSM together. CloudTrail management events are on.
  - **Monitoring:** CloudWatch alarms for health, memory over 80% and OOM. AWS Budgets at 50%, 80% and 100% of $83 a month.
  - Optional constructs for GuardDuty threat detection and GuardDuty Malware Protection for S3. Malware Protection is enabled from the first upload feature, in Phase 2.

- [ ] **Step 1: Write failing CDK assertion tests:**
  - `EC2 SG has exactly one ingress: CloudFront prefix list on 443`.
  - `no NatGateway resource`.
  - `audit bucket ObjectLock COMPLIANCE`.
  - `Cognito MfaConfiguration ON with TOTP only`.
  - `RDS engine version 16 and BackupRetentionPeriod 14`.
  - `RDS, S3 and EBS use customer-managed KMS keys`.
  - `EC2 instance has no key pair and IMDSv2 is required`.
- [ ] **Step 2: Run** `pnpm --filter infra test`. Expected: FAIL.
- [ ] **Step 3: Implement** the stacks.
- [ ] **Step 4: Run** them. Expected: PASS. Also run `cdk synth` with no errors.
- [ ] **Step 5: Commit** `feat(infra): CDK stacks for network, data, compute, edge, identity, backup, monitoring`.

### Task 15: Deploy pipeline and restore drill

**Files:**
- Create: `.github/workflows/deploy.yml`, `infra/scripts/{deploy.sh,restore-drill.md}`, `docs/runbooks/incident.md`

**Interfaces:**
- Consumes: Task 14's outputs: ECR URIs, the instance id, the bucket and the distribution id.
- Produces: on a tag `v*`, the pipeline does this:
  - Builds the images and pushes them to ECR.
  - Waits for a clean ECR scan, with no critical findings.
  - Runs migrations as `app_migrator` through an SSM command. **Migrations must be backward-compatible** (add, then backfill, then remove in a later release), because the old and new API containers run side by side during a deploy.
  - Runs `docker compose pull && up -d` with a health check, and rolls back to the previous tag on failure.
  - Uploads the web build to S3 and invalidates `/index.html`.

- [ ] **Step 1: Deploy to staging.** Verify the web app loads through CloudFront, and that calling the EC2 IP directly times out.
- [ ] **Step 2: Run the restore drill** from `restore-drill.md` on staging: point-in-time restore into a new instance, repoint, and smoke test. Record the time taken, which must be under 1 h.
- [ ] **Step 3: Write** `incident.md`: who to call, lockdown, key rotation and regulator notification. Keep it to one page.
- [ ] **Step 4: Commit** `chore(deploy): pipeline, restore drill, incident runbook`.

---

## Parallel split (when more than one team)

| Workstream | Tasks | Starts after |
|---|---|---|
| W1 Platform | 1, 3, 4, 5, 14, 15 | Starts first, with Task 1 |
| Shared | 2, 8 (permission names) | Task 1 |
| W2 API | 6, 7, 9, 10, 11 | Task 3. Task 6 first: the others use `withTx` and `@Permission` |
| W3 Web | 12, 13 | Task 6's OpenAPI. Use stubs until Task 10 lands |

With one team, do the tasks in numeric order.

## Phase 1 done when
- All tests pass in CI, and staging passes the restore drill.
- Staging meets the spec's Cairo page-load target, and the slow-3G profile meets the Gaza target (§8), on the Phase 1 screens.
- A System Admin invites a Finance user. The Finance user signs in with TOTP and enters and confirms a day's rates, in Arabic, and the audit log shows each step.
