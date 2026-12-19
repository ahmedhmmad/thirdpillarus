# BMS Phase 4b: Reach (links, digital ID, automatic messages) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff invite or approve a family; the system sends a WhatsApp message (SMS or email as consented fallbacks), and the family opens one link and is straight into the application form or their digital family ID. Admins run Twilio from a settings page, and every message is consented, budgeted, quiet-hour aware and never sent twice.

**Architecture:**
- **New shared package `packages/messaging`:** the Twilio port, the fake Twilio, the SSM secret store and the config cache, used by both the API and the worker.
- **New API modules:**
  - `messaging`: settings, sync, consent, outbox queueing, webhooks, the Messages page API, and the legacy migration;
  - `public`: unauthenticated drafts, submit and digital ID, on an `app_public` pool through `security definer` functions;
  - `invitations`.
- **The worker gains sending, reconciliation, fallback, sync, expiry and bulk jobs.**
- **The web gains:**
  - public routes outside the signed-in Shell (`/apply/*`, `/id`);
  - staff screens matching the prototypes.
- **Existing code is extended:** the 3b tokens/scan code and the 3c phone package, feed and Dart classifier learn the `digital` kind and cardholders.

**Tech Stack:**
- **As in Phases 1–4a:** NestJS + Kysely on Postgres 16 with RLS, pg-boss, React + Vite, AWS CDK, and Flutter for the phone classifier.
- **New dependencies:**
  - `@aws-sdk/client-ssm` (already in the API; add to the worker);
  - `@aws-sdk/client-kms` (already used by `id-number.ts`);
  - `twilio` is **not** added. A thin `fetch` client keeps the bundle and the surface small.
  - the Noto Naskh Arabic woff2 files (OFL), self-hosted.

**Spec:**
- `docs/plans/2026-12-17-phase-4b-design.md`, **revision 3** (§12 wins over §1–11);
- `docs/plans/2026-12-17-phase-4b-review-response.md`: prototype mapping §B, conflicts §D;
- the base spec `docs/plans/2026-12-07-third-pillar-bms-design.md` §3, §4, §7, §9;
- prototypes in `Third Pillar – Beneficiary Management System-project/*.dc.html` (main tree `f:/ThirdpillarUS`).

## Global Constraints
**Carried over from earlier phases:**
- Every Phase 1–4a constraint still applies: the RLS form; `attach_audit` on new tables; `@Permission` on every staff route; en + ar keys for every string (`check:i18n`); keyset lists; UTC `timestamptz`; the starting web bundle under 200 KB compressed; no UPDATE or DELETE for `app_api` on append-only tables.
- **Every refusal says why and who or what is needed**, in the user's language. The API returns `{ error, message, params }`; each module gets an `*.errors.ts` and an `errors.i18n.test.ts`, as in `distributions/`.
- **Neutral wording** in everything a family sees: no aid, zakat or amounts visible to an onlooker.

**Secrets and messaging:**
- **Secrets are only in SSM** (`/bms/twilio/*`, `/bms/turnstile/*`), read **by explicit version**. Never in the DB, logs, audit rows, errors, API responses or exports. Task 3 adds a planted-secret test that later tasks extend.
- **Tokens:**
  - 32 random bytes, base64url, prefix `tp1.`;
  - the DB stores the SHA-256 hash, plus a KMS-encrypted copy only for `digital` and invitation tokens;
  - URLs carry tokens **only in the fragment**: `/id#<token>` and `/apply/i#<token>`;
  - no GET changes state.
- **Messaging stays off:**
  - the kill switches ship **on** (paused);
  - no real Twilio calls in tests or on staging: the fake Twilio is the default when `TWILIO_MODE` is not `live`;
  - nothing in this plan sends a real family message, runs the production legacy migration, changes DNS, turns on WAF or adds recurring cost beyond design §8.
- **Consent** is checked at every send point: first send, scheduled send, retry, fallback and manual resend. It is resolved per (person, contact point, channel, purpose) (design §5.5, §12.6, §12.7).
- **Money** for messages is `bigint` micro-dollars (`*_micros`, 1 = $0.000001).

**Data and fonts:**
- **Migrations continue at `0051`,** append-only, each with a test in `db/`. Nothing up to `0050` may be edited (it is applied on staging).
- **Fonts:**
  - Noto Naskh Arabic on beneficiary-facing surfaces (`/id`, `/apply/*`, the printed card, family emails);
  - IBM Plex Sans Arabic stays on staff screens;
  - Latin fonts stay League Spartan, Source Sans 3 and Oswald.

**Visuals:**
- **Screens match their named prototype** in en LTR and ar RTL. Playwright visual snapshots run at the widths the task names: beneficiary pages at 320, 360, 390, 412 and 430 px; staff pages at 1280 px.
- Mockup sample data is never shipped. Anything a prototype doesn't show follows the existing components and is listed in the rulings doc.

**Process and environment:**
- **Test runs:**
  - API and DB tests with `--maxWorkers=2`, one DB suite at a time (Podman, 2 GiB);
  - Flutter with `PUB_CACHE` and `GRADLE_USER_HOME` on D:.
- **Never push, merge, deploy or run `cdk deploy`** from a task.

## Review Focus
1. **Many families behind one public IP** (a carrier or a shared Wi-Fi) must each open their ID and finish an application. **Test owned by:** Task 12 (`shared IP: 100 tokens from one IP all open`) and Task 13 (`shared IP: 20 drafts from one IP all submit`).
2. **A message whose send outcome is unknown** (a timeout after Twilio accepted it) must never be sent again or fall back automatically. **Test owned by:** Task 8 (`unknown outcome with two candidate messages stays awaiting_investigation`).
3. **A household with two cardholders** must never collect twice, online, offline, or across two phones. **Test owned by:** Task 10 (`two holders, two phones offline: second becomes collected-twice exception, not a second collection`).
4. **STOP from a number shared by two households** must suppress both at once, and START must restore neither automatically. **Test owned by:** Task 8 (`START on a shared number opens follow-up and restores nothing`).
5. **An invitation resent to the same person after they filled in 3 steps** keeps their answers. **Test owned by:** Task 14 (`resend to same phone carries draft; resend to new phone does not`).

## Calls made in this plan (overturn any)
1. **`packages/messaging`** holds code that both the API and the worker need: the Twilio port, the fake, the secret store, the config cache, the quiet-hours helper and consent resolution. This is one source instead of copies.
2. **Twilio over `fetch`** (form-encoded REST, Basic auth with the API Key SID and secret, or Account SID and Auth Token for validation). No SDK: smaller surface and easy to fake.
3. **The fake Twilio** is an in-process class plus an HTTP fake for e2e tests (`FakeTwilioServer`, which records sends and can emit signed callbacks).
4. **Turnstile** is checked through a `TurnstilePort`. When `TURNSTILE_MODE` is not `live`, a fake accepts the test token `XXXX.DUMMY.TOKEN.XXXX` and refuses others.
5. **Rate counters** live in Postgres (`rate_counters`, fixed windows keyed by `scope:key:window`), so they survive restarts.
6. **The digital ID page is `/id`,** with the token in the fragment. The invitation form is `/apply/i`, and the public link is `/apply/<countryCode>` (lower-case ISO code from `countries.code`).
7. **Invitations and digital IDs are encrypted with the existing ID-number KMS envelope** (`apps/api/src/platform/id-number.ts`), with the context `token:<kind>:<row id>`. No new key; the new messaging key is for SSM only.

---

### Task 1: Database and shared contract

**Files:**
- Create migrations:
  - `db/migrations/0051_messaging_config.sql`
  - `0052_outbox_households.sql`
  - `0053_messaging_consents.sql`
  - `0054_card_holders.sql`
  - `0055_invitations_public.sql`
  - `0056_permissions_4b.sql`
- Tests: `db/messaging-config.test.ts`, `db/outbox-households.test.ts`, `db/messaging-consents.test.ts`, `db/card-holders.test.ts`, `db/invitations-public.test.ts`
- Create shared schemas: `packages/shared/src/schemas/messaging.ts`, `invitations.ts`, `public.ts`, `consent.ts`, plus exports in `schemas/index.ts`
- Modify: `packages/shared/src/permissions.ts` (+ test); `packages/shared/src/schemas/distributions.ts` (`TOKEN_KINDS`); `packages/shared/src/schemas/countries.ts` (new settings keys)
- Modify: `packages/shared/src/i18n/en.json` and `ar.json` (permission labels)

**Interfaces (Produces):**
- **Tables and columns** exactly as design §6 + §12. Names:
  - **Messaging config:**
    - `messaging_config` (single row, `id = 1`): `account_sid`, `api_key_sid`, `turnstile_site_key`, `api_key_secret_version int`, `auth_token_version int`, `turnstile_secret_version int`, `*_mask text`, `config_version bigint`, `global_paused boolean default true`, `global_budget_micros bigint`, `last_validated_at`, `last_synced_at`, `last_error`;
    - `messaging_config_history` (id, versions, masks, `activated_by`, `activated_at`);
    - `twilio_senders` (sid pk, `kind` in `whatsapp|sms_number|sms_alpha|messaging_service`, `address`, `state`, `last_seen_at`);
    - `twilio_templates` (content_sid pk, `name`, `language`, `variables text[]`, `body`, `whatsapp_state` in `approved|pending|rejected|paused|disabled|missing`, `last_seen_at`);
    - `messaging_mappings`: `(country_id, purpose, language)` → `content_sid`, plus per-country `whatsapp_sender_sid` and `sms_sender_sid` in `messaging_country_senders`;
    - `messaging_type_settings` (country_id, purpose, `enabled`, `timing`);
    - `messaging_budget_months` (country_id null = global, `month date`, `limit_micros`, `reserved_micros`, `spent_micros`);
    - `messaging_prices` (country_id, channel, `est_micros`).
  - **Outbox:** `outbox_messages` gains (0052; `invitation_id` references `invitations` and is added in 0055; `person_id` is null only for invitation rows):
    - columns: `household_id`, `person_id`, `contact_kind` (`phone|email`), `phone_number_id`, `email`, `purpose`, `country_id`, `language`, `not_before`, `hold_reason`, `fallback_of`, `est_cost_micros`, `cost_micros`, `reconciled_at`, `claimed_at`;
    - status values, a superset: `queued, processing, accepted, sending, sent, delivered, read, failed, undelivered, suppressed, awaiting_investigation`. `sending` is kept for staff email;
    - `outbox_callbacks (sid, status, received_at)`, unique `(sid, status)`.
  - **Consent:**
    - `messaging_consents` (append-only): `id, person_id, phone_number_id, email, status granted|withdrawn, purposes text[], channels text[], source, wording_version, recorded_by, recorded_at, consented_on date null, evidence jsonb, batch_id, invitation_id, stop_event_id`;
    - view `current_messaging_consent(person_id, contact_key, channel, purpose, status, event_id)`;
    - `consent_migration_batches`;
    - `consent_exceptions` (kind `shared_across_households|relative_number|ambiguous|start_shared_number|invitation_unmatched`, status open/resolved, resolution jsonb).
  - **Cards:** `digital_ids` gains:
    - kind `digital` (CHECK recreated as a superset; `distribution` still tied to `distribution_id`);
    - `holder_person_id`, `holder_role` (`head|spouse|representative`), `token_ciphertext bytea null`;
    - the live index becomes unique on `(household_id, kind, coalesce(distribution_id), holder_person_id) where revoked_at is null`;
    - a backfill sets `holder_person_id` = the household head and `holder_role = 'head'` for existing `family` rows, without revoking or changing any token.
  - **Invitations and public:**
    - `invitations` (id, country_id, name, `phone_number_id`, email, language, `token_hash`, `token_ciphertext`, status, `expires_at`, `sent_by`, `replaced_by`, `draft_id`, `opened_count`, `last_step`, `household_ids uuid[]`, `cancel_reason`);
    - `invitation_consents` (invitation_id, purposes, channels, source `invitation_full|invitation_only`, wording_version, recorded_by, recorded_at);
    - `public_drafts` (id, country_id, invitation_id null, payload jsonb with sealed ids only, `last_saved_at`, `submit_key`, `submitted_at`);
    - `rate_counters (key text pk, window_start, count)`.
  - **Other changes:**
    - `households.intake_source` CHECK adds `invitation` and `public_link`;
    - a system user row "Public application" (`users.is_system = true` column, non-login).
- **Permissions:**
  - new: `invitations`, `messaging_settings` (locked to System Admin), `consent_migration` (locked to System Admin);
  - `messages` already exists and is used for the Messages page;
  - `intake_only` gains `invitations`; `case_worker`, `country_manager` and `system_admin` gain `invitations`.
- **Shared constants** (exact values):
  - `MESSAGE_PURPOSES = ['invitation','application_received','approval_digital_id','waiting_list','not_approved','additional_document','distribution_reminder'] as const`
  - `PHASE_4B_PURPOSES = ['invitation','application_received','approval_digital_id'] as const`
  - `CONSENT_PURPOSES = ['invitation','application_updates','digital_id','assistance_notifications','distribution_reminders'] as const`
  - `CHANNELS = ['whatsapp','sms','email'] as const`
  - `PURPOSE_CONSENT: Record<MessagePurpose, ConsentPurpose[]>`: invitation → [invitation]; application_received → [application_updates]; approval_digital_id → [application_updates, digital_id]; waiting_list, not_approved, additional_document → [application_updates]; distribution_reminder → [distribution_reminders]
  - `TOKEN_KINDS = ['family','distribution','digital'] as const`
  - `HOLDER_ROLES = ['head','spouse','representative'] as const`
- **Country settings keys** (zod, with defaults):
  - `applicationsOpen` (false); `applicationsPausedMessage` (`{ar,en}`); `invitationExpiryDays` (30);
  - `quietStart` ('21:00'), `quietEnd` ('07:00'); `fallbackHours` (6);
  - `familyEmailAllowed` (false; the migration sets Egypt to true);
  - `digitalIdOnApproval` (true); `spouseCards` (false);
  - `idDisplay {photo:false, coveredMembers:true, programs:true, distributionDates:true, distributionLocations:true, beneficiarySince:true}`;
  - `messagingPaused` (true); `monthlyBudgetUsd` (null); `warnPercent` (80); `hourlyCap` (200).

**Steps:**
- [ ] **Step 1: Write the failing db tests.**
  - `0054 backfill keeps every existing family token valid and sets holder to head`
  - `two live digital tokens for different holders of one household are allowed; two for the same holder are refused`
  - `intake_source accepts invitation and public_link and still accepts staff and import`
  - `messaging_consents refuses UPDATE and DELETE for app_api`
  - `current_messaging_consent: a later grant for digital_id leaves an earlier application_updates grant in force`
  - `outbox status accepts every old value (existing rows unchanged) and the new ones`
  - `app_public has no SELECT on invitations, public_drafts, digital_ids`
  - `migration 0051 creates messaging_config row with global_paused = true`
- [ ] **Step 2:** Run `npx vitest run db/card-holders.test.ts` and the others. Expected: FAIL.
- [ ] **Step 3: Write migrations 0051–0056.**
  - Every new table: RLS form + `attach_audit` (exclude `token_hash` and `token_ciphertext`, as `0039` does); grants as design §6.
  - `current_messaging_consent` is a view that unnests `purposes × channels` and keeps, per tuple, the event with the greatest `(recorded_at, id)`.
- [ ] **Step 4:** Add the shared constants and schemas, the permissions plus their DB mirror in `0056` (`app.known_permissions`, `app.role_permissions`, `app.locked_permissions`), and the en/ar labels.
- [ ] **Step 5: Run and verify.**
  - Run: `npx vitest run db --maxWorkers=2`, `npx vitest run packages/shared`, `npx -y pnpm@9 run typecheck`, `npx -y pnpm@9 run check:i18n`.
  - Expected: PASS. The existing digital-ids, collections and devices db tests are still green.
- [ ] **Step 6:** Commit `feat(db): Phase 4b schema: messaging config, outbox for households, consents, card holders, invitations, public drafts`.

### Task 2: Infrastructure

**Files:**
- Modify: `infra/lib/compute-stack.ts` (messaging KMS key + IAM), `infra/lib/edge-stack.ts` (client-IP function, `/apply/*` and `/id` behaviours with CSP and `no-store`, an optional WAF association), `infra/lib/monitoring-stack.ts` (alarms), `infra/lib/config.ts` (flags)
- Modify: `infra/bin/app.ts` or `cli-config.ts` (context flags), `infra/compose/Caddyfile` (none expected; confirm)
- Create: `infra/lib/waf.ts`, `docs/runbooks/waf.md`, `docs/runbooks/messaging-live-test.md` (procedure only; not run)
- Test: `infra/test/stacks.test.ts` (new cases), `infra/test/waf.test.ts`

**Interfaces (Produces):**
- **Context flags:** `enableWaf` (default false), `enableCognitoWaf` (default false), `wafMode` (`count`|`block`, default `count`).
- **KMS key:** alias `alias/bms-<env>-messaging`, rotation on.
- **Host role:**
  - `ssm:PutParameter` on `parameter/bms/twilio/*` and `parameter/bms/turnstile/*` only;
  - `kms:Encrypt` and `kms:Decrypt` on the new key, with the condition `kms:EncryptionContext:PARAMETER_ARN` matching those paths;
  - `kms:Decrypt` needed for `GetParameter` with `--with-decryption` by version.
- **Client IP:** a CloudFront viewer-request function on `/api/*` sets `x-bms-client-ip` to `event.viewer.ip`, overwriting any incoming header.
- **Public pages:**
  - Behaviours `/apply/*` and `/id*`: S3 SPA origin; response headers `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`.
  - The CSP allows `https://challenges.cloudflare.com` for script and frame **only** on `/apply/*`.
  - `/id*` gets the CSP without Turnstile.
  - The default behaviour gets a staff CSP in **report-only**.
- **Alarms** (SNS topic as existing):
  - `Api5xxRate`, `ApiLatencyP95`, `PublicRefusals`, `InvalidTokenBurst`, `MessagingFailureRate`, `MessagingSpendDaily`, from log metric filters on JSON fields `{"metric":"<name>"}` that the API and worker log (Tasks 7, 12, 13 emit them);
  - Cognito `SignInThrottles` exists only if a Cognito metric is available without cost; otherwise document it.

**Steps:**
- [ ] **Step 1: Write the failing CDK tests.**
  - `with enableWaf=false no AWS::WAFv2 resource exists in any stack`
  - `with enableWaf=true a CLOUDFRONT WebACL is associated with the app distribution in count mode, with rate rules /apply 100 per 5 min and /api 2000 per 5 min, and /hooks/twilio excluded from body rules`
  - `enableCognitoWaf=true adds a REGIONAL WebACL associated with the user pool`
  - `the host role can PutParameter only under /bms/twilio/* and /bms/turnstile/*`
  - `the messaging key policy limits Encrypt and Decrypt to the PARAMETER_ARN context of those paths`
  - `/apply/* responses carry a CSP that allows challenges.cloudflare.com; /id does not`
  - `the client-ip function overwrites x-bms-client-ip`
- [ ] **Step 2:** Run `npx vitest run infra`. Expected: FAIL.
- [ ] **Step 3:** Implement. WAF lives in `infra/lib/waf.ts` as `addOptionalWaf(scope, { enabled, mode, distribution | userPool })`, returning undefined when off.
- [ ] **Step 4:** Write `docs/runbooks/waf.md` (design §5.12 + §8 costs) and `docs/runbooks/messaging-live-test.md`:
  - authorized test numbers only;
  - the kill-switch order;
  - what to check;
  - stop conditions.
- [ ] **Step 5:** Run `npx vitest run infra`. Expected: PASS. Then run the existing synth snapshot or diff test, and **record in the report the count of new CloudWatch alarms and their cost** (design §8). There is no `cdk deploy`.
- [ ] **Step 6:** Commit `feat(infra): messaging key and SSM write scope, client IP header, public page headers, optional WAF, alarms`.

### Task 3: Secret store, config service and fake Twilio

**Files:**
- Create the package `packages/messaging`: `package.json`, `src/index.ts`, `src/secret-store.ts`, `src/secret-store.fake.ts`, `src/twilio-port.ts`, `src/twilio-fetch.ts`, `src/twilio-fake.ts`, `src/config-cache.ts`, `src/redact.ts`, `src/quiet-hours.ts`, `src/consent-resolve.ts`, with `*.test.ts` next to each
- Create the API module `apps/api/src/modules/messaging/`: `messaging.module.ts`, `config.service.ts`, `config.e2e.test.ts`, `messaging.errors.ts`, `errors.i18n.test.ts`
- Modify: `apps/api/src/app.module.ts` (or the module list), `apps/api/src/platform/log.ts` (redaction), `apps/worker/package.json` (dependency)

**Interfaces (Produces):**
```ts
// packages/messaging
export interface SecretStore { put(name: SecretName, value: string): Promise<number>; get(name: SecretName, version: number): Promise<string>; }
export type SecretName = '/bms/twilio/api-key-secret' | '/bms/twilio/auth-token' | '/bms/turnstile/secret';
export class SsmSecretStore implements SecretStore {}       // PutParameter Overwrite, KeyId alias/bms-<env>-messaging; GetParameter Name `${name}:${version}` WithDecryption
export class FakeSecretStore implements SecretStore {}
export interface ActiveConfig { configVersion: number; accountSid: string | null; apiKeySid: string | null; apiKeySecret: string | null; authToken: string | null; turnstileSiteKey: string | null; turnstileSecret: string | null; globalPaused: boolean; }
export class ConfigCache { constructor(db: Kysely<DB>, store: SecretStore, listenUrl: string, pollMs = 300_000); current(): Promise<ActiveConfig>; start(): Promise<void>; stop(): Promise<void>; } // LISTEN messaging_config + poll config_version
export function redactSecrets(text: string, secrets: string[]): string;
export function quietUntil(now: Date, timeZone: string, start: string, end: string): Date | null; // null = not quiet
export function resolveConsent(events: ConsentEvent[], t: { personId: string; contactKey: string; channel: Channel; purpose: ConsentPurpose }): 'granted' | 'withdrawn' | 'none';
```
```ts
// apps/api messaging/config.service.ts
saveCredentials(actor, input: { accountSid; apiKeySid; apiKeySecret?; authToken?; turnstileSiteKey?; turnstileSecret?; expectedConfigVersion: number }): Promise<ConfigView>
rollback(actor, historyId: string, expectedConfigVersion: number): Promise<ConfigView>
view(): Promise<ConfigView>   // masks only
setGlobalPaused(actor, paused: boolean): Promise<ConfigView>
```
Validation (`TwilioPort.validate`) is called here, but the Twilio side is built in Task 4. In this task it is the fake.

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `ConfigCache reloads within 1s of pg_notify and within the poll interval when notify was missed`
  - `reads secrets by explicit version, never latest`
  - `save: invalid credentials write nothing to SSM and keep the active set` (the fake validate refuses)
  - `save: SSM write ok then DB activation fails -> active references unchanged, page reports it`
  - `two concurrent saves with the same expectedConfigVersion: one succeeds, the other gets 409 config_changed with who and when`
  - `rollback to a set Twilio now refuses is refused (rollback_invalid)`
  - `rollback to a history row older than 100 versions is refused (version_expired)`
  - `planted secret: after save, rollback and an error, the planted value appears in no API response, log line, audit row, or error body`
  - `quietUntil: 22:00 Asia/Gaza -> next 07:00 local; works across the DST change date`
  - `resolveConsent: grant digital_id after grant application_updates keeps both; withdraw whatsapp leaves sms`
- [ ] **Step 2:** Run them (`npx vitest run packages/messaging`, `npx vitest run apps/api/src/modules/messaging --maxWorkers=2`). Expected: FAIL.
- [ ] **Step 3:** Implement. LISTEN uses a dedicated `pg` client (not the Kysely pool). Activation is the transaction described in design §5.1 step 4, with `pg_notify`.
- [ ] **Step 4:** Run. Expected: PASS. Also run `npx -y pnpm@9 run typecheck` and `lint`.
- [ ] **Step 5:** Commit `feat(messaging): versioned SSM secrets, config activation and cache, fake Twilio, consent and quiet-hour helpers`.

### Task 4: Twilio client, validation, sync and mappings API

**Files:**
- Modify: `packages/messaging/src/twilio-port.ts`, `twilio-fetch.ts`, `twilio-fake.ts`
- Create: `apps/api/src/modules/messaging/sync.service.ts`, `settings.controller.ts`, `mappings.service.ts`, `settings.e2e.test.ts`
- Create: `apps/worker/src/jobs/messaging-sync.ts` + test; register a daily schedule in `apps/worker/src/boss.ts`

**Interfaces (Produces):**
```ts
export interface TwilioPort {
  checkApiKey(c: { accountSid; apiKeySid; apiKeySecret }): Promise<PermissionReport>; // calls: GET Accounts/{sid}, Messages (PageSize=1), Content v1 (PageSize=1), IncomingPhoneNumbers (PageSize=1), Messaging Services (PageSize=1); one entry per call {endpoint, ok, status}
  checkAuthToken(c: { accountSid; authToken }): Promise<{ ok: boolean; status: number }>;               // GET Accounts/{sid} with Basic accountSid:authToken
  signatureSelfTest(authToken: string): boolean;                                                        // sign a sample request and verify with the same validator used by the webhook
  listSenders(c): Promise<SenderRecord[]>; listTemplates(c): Promise<TemplateRecord[]>;
  send(c, m: { from: string; to: string; contentSid: string; variables: Record<string,string>; statusCallback: string; channel: 'whatsapp'|'sms' }): Promise<{ sid: string; status: string }>;
  fetchMessage(c, sid): Promise<{ sid; status; price: string | null; priceUnit: string | null; errorCode: number | null }>;
  listMessages(c, q: { to; from; after: Date; before: Date }): Promise<Array<{ sid; status; dateCreated: Date; contentSid?: string }>>;
}
export function validateTwilioSignature(authToken: string, url: string, params: Record<string,string>, signature: string): boolean;
```
**Routes** (all `@Permission('messaging_settings')`, global scope):
- `GET /api/messaging/settings`
- `PUT /api/messaging/settings/credentials`
- `POST /api/messaging/settings/test-connection`
- `POST /api/messaging/settings/test-message` (body: number, countryId, purpose, channel, `confirm: true`; goes through the outbox, Task 7)
- `POST /api/messaging/settings/sync`
- `PUT /api/messaging/settings/mappings`
- `POST /api/messaging/settings/rollback`
- `PUT /api/messaging/settings/paused`

**Sync** writes `twilio_senders` and `twilio_templates`; it **never** writes the mapping tables. `GET` returns `flags[]` for every mapping whose sender or template state is not `available` or `approved`.

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `checkApiKey reports which endpoint refused (403 on Content -> "This API key cannot read message templates. Give it Content read access in Twilio.")`
  - `checkAuthToken is separate: a valid API key with a wrong auth token is refused with auth_token_invalid`
  - `signatureSelfTest passes with the token and fails with another`
  - `validateTwilioSignature matches Twilio's documented example` (the published test vector)
  - `sync marks a vanished sender missing and a rejected template rejected, and leaves messaging_mappings byte-identical`
  - `GET settings flags the mapping that points to the rejected template`
  - `non System Admin gets 403 with the permission named`
  - `test-message without confirm:true is refused (confirm_required)`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement the fetch client (form-encoded, `AbortSignal.timeout(10_000)`) and the fake with scriptable answers.
- [ ] **Step 4:** Run. Expected: PASS. Regenerate OpenAPI (`cd apps/api && NODE_ENV=test npx tsx scripts/gen-openapi.ts`; `npx -y pnpm@9 -F @bms/web run gen:api`).
- [ ] **Step 5:** Commit `feat(messaging): Twilio client with per-endpoint checks, sync that never changes mappings, settings API`.

### Task 5: Twilio Settings page

**Files:**
- Create: `apps/web/src/features/messaging-settings/TwilioSettings.tsx`, `Credentials.tsx`, `Mappings.tsx`, `SyncStatus.tsx`, `messaging-settings.css`, `twilio-settings.test.tsx`
- Modify: `apps/web/src/app/routes.tsx` (`/settings/messaging`, `RequirePermission messaging_settings`), the nav (admin settings group), `packages/shared/src/i18n/*.json`
- Test: `apps/web/e2e/twilio-settings.spec.ts` (Playwright + visual at 1280 px, en and ar)

**Interfaces:** consumes the Task 4 routes. No prototype exists: it follows the layout and controls of `CountrySettings.dc.html` (cards, tabs, switch, buttons).

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `secret inputs are empty after save and show only the mask (…1234)`
  - `a 409 config_changed shows "Another admin saved settings at {time}. Reload and try again."`
  - `flagged mappings show their reason and stay selected`
  - `Test message asks for confirmation naming the number, channel and that Twilio will charge`
  - `global pause switch shows Paused by default`
  - `non-admin cannot see the nav item`
  - the visual snapshot.
- [ ] **Step 2:** Run (`npx vitest run apps/web/src/features/messaging-settings`; `cd apps/web && npx playwright test twilio-settings --workers=3`). Expected: FAIL.
- [ ] **Step 3:** Implement with the existing form, table, switch and dialog components.
- [ ] **Step 4:** Run. Expected: PASS. Also run `npx -y pnpm@9 run size` (still under 200 KB; the page is lazy-loaded).
- [ ] **Step 5:** Commit `feat(web): Twilio settings page`.

### Task 6: Consent model API

**Files:**
- Create: `apps/api/src/modules/messaging/consent.service.ts`, `consent.controller.ts`, `consent.e2e.test.ts`
- Modify: `apps/api/src/modules/families/intake.service.ts` (staff intake writes `staff_intake` events from new consent fields), `packages/shared/src/schemas/families.ts` (intake consent gains `messaging: { whatsapp: boolean; sms: boolean; email: boolean; wordingVersion: string }`, default all false)

**Interfaces (Produces):**
```ts
record(tx, e: { personId; contact: { phoneNumberId } | { email }; status: 'granted'|'withdrawn'; purposes: ConsentPurpose[]; channels: Channel[]; source: ConsentSource; wordingVersion?; recordedBy?; consentedOn?; evidence?; batchId?; invitationId?; stopEventId? }): Promise<string>
current(tx, personId): Promise<Array<{ contactKey; channel; purpose; status; eventId; source; recordedAt }>>
canSend(tx, { personId; contactKey; channel; purpose: ConsentPurpose }): Promise<boolean>
applyStop(tx, { e164: string; channel: 'whatsapp'|'sms' }): Promise<{ stopEventIds: string[]; personIds: string[] }>
applyStart(tx, { e164: string; channel }): Promise<{ restored: number } | { exceptionId: string }>
copyInvitationConsent(tx, invitationId: string, personId: string): Promise<number>   // copies with original recorded_at/staff/wording/scope
```
**Routes:**
- `GET /api/persons/:id/messaging-consent` (`beneficiaries`, country)
- `POST /api/persons/:id/messaging-consent` (record a grant or withdrawal; a withdrawal needs a `reason`; `records_edit`, country)

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `STOP on whatsapp withdraws whatsapp for every person on the number and leaves sms`
  - `START on a one-person number restores only tuples that this STOP withdrew`
  - `START does not restore a tuple staff withdrew before the STOP, or one withdrawn after it, or one never granted`
  - `START on a number shared by two people restores nothing and opens a start_shared_number exception`
  - `unticked optional box writes no event (not a withdrawal)`
  - `withdrawal requires a reason (reason_required)`
  - `copyInvitationConsent keeps recorded_at, staff, wording and scope and never adds purposes`
  - `staff intake with messaging.whatsapp true writes a staff_intake event for that person's own phone`
  - `a new phone number added to a person has no consent`
- [ ] **Step 2:** Run (`npx vitest run apps/api/src/modules/messaging/consent.e2e.test.ts --maxWorkers=2`). Expected: FAIL.
- [ ] **Step 3:** Implement. `applyStop` and `applyStart` record `stop_event_id` links so START can find exactly what that STOP withdrew.
- [ ] **Step 4:** Run. Expected: PASS. Also run the existing intake e2e (`npx vitest run apps/api/src/modules/families/intake.e2e.test.ts --maxWorkers=2`): still green.
- [ ] **Step 5:** Commit `feat(messaging): consent events, resolution, STOP/START scoping, staff intake consent`.

### Task 7: Sending engine

**Files:**
- Create: `apps/api/src/modules/messaging/outbox.service.ts`, `outbox.e2e.test.ts`, `budget.service.ts`
- Create: `apps/worker/src/jobs/send-household-message.ts` (+ test), `apps/worker/src/messaging/render.ts` (chooses the template, language, sender and variables)
- Modify: `apps/worker/src/boss.ts` (queue `send-household-message`, retry 3 with backoff 60 s for transient failures only)

**Interfaces:**
- Consumes: `ConfigCache.current()`, `TwilioPort.send`, `ConsentService.canSend`, `quietUntil`, `PURPOSE_CONSENT`.
- Produces:
```ts
queueHouseholdMessage(tx, m: { purpose: MessagePurpose; householdId: string; personId: string; channel?: Channel; language?: 'ar'|'en'; idempotencyKey: string; trigger: string }): Promise<{ outboxId: string; status: 'queued'|'suppressed'; reason?: SuppressReason }>
type SuppressReason = 'no_consent'|'no_contact'|'type_disabled'|'country_paused'|'global_paused'|'no_mapping'|'template_not_approved'|'budget_exhausted';
reserve(tx, countryId, micros): Promise<boolean>   // single UPDATE ... WHERE reserved+spent+micros <= limit RETURNING
settle(tx, outboxId, actualMicros | null): Promise<void>
```

**Rules** (design §5.3):
- One row per message. The idempotency key is unique; a second insert with the same key returns the first row.
- Channel order: WhatsApp → SMS. A fallback is a new row (Task 8).
- `not_before` comes from quiet hours. The country's `hourlyCap` holds overflow until the next hour (`hold_reason='hourly_cap'`).
- The worker claims a row with `UPDATE … SET status='processing', claimed_at=now() WHERE id=$1 AND status='queued'`. If the claim fails, it stops.
- A row stuck in `processing` for longer than 10 minutes with no SID becomes `awaiting_investigation` (Task 8 resolves it). It is **never** resent automatically.
- Paused globally or for a country, the row stays `queued` with `hold_reason='paused'`. It is not dropped; it sends when unpaused.
- Logs carry `{"metric":"messaging_send", "status":…}` with no phone number and no variables.

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `no consent for the purpose -> suppressed no_consent, Twilio not called`
  - `global_paused (the default) holds the row queued with hold_reason paused; unpausing releases it`
  - `22:30 Asia/Gaza -> not_before 07:00 next day local`
  - `the same idempotency key twice -> one row`
  - `budget: two concurrent reservations that together exceed the limit -> exactly one succeeds`
  - `warn at warnPercent once per month (audit + log metric)`
  - `worker crash after Twilio accepted but before the SID was saved -> after 10 min the row is awaiting_investigation and is not sent again`
  - `template not approved -> suppressed template_not_approved and a Needs review item`
  - `variables outside the allowlist are refused at render time`
  - `the fake Twilio receives exactly firstName, refCode, link, orgShortName`
- [ ] **Step 2: Run the tests** and confirm they fail:
  - `npx vitest run apps/api/src/modules/messaging/outbox.e2e.test.ts --maxWorkers=2`
  - `npx vitest run apps/worker/src/jobs/send-household-message.test.ts`

  Expected: FAIL.
- [ ] **Step 3: Implement.** Staff email (`queueStaffEmail`, `send-email.ts`) is untouched.
- [ ] **Step 4: Run again.** Expected: PASS. Also run `npx vitest run apps/worker` to confirm the existing jobs are still green.
- [ ] **Step 5: Commit** `feat(messaging): outbox for family messages with consent, quiet hours, caps, budget reservations`.

### Task 8: Webhooks, reconciliation and fallback

**Files:**
- Create: `apps/api/src/modules/messaging/hooks.controller.ts`, `hooks.e2e.test.ts`
- Create: `apps/worker/src/jobs/reconcile-messages.ts` (+ test), `apps/worker/src/jobs/fallback-check.ts` (+ test)
- Modify: `apps/api/src/platform/origin.guard.ts` (allow `/hooks/twilio/*` through CloudFront as today; the Twilio signature is the authentication), `apps/api/src/main.ts` (urlencoded body parser for `/hooks/twilio/*` only)

**Interfaces:**
- **Routes:**
  - `POST /hooks/twilio/status?o=<outboxId>`
  - `POST /hooks/twilio/inbound`

  Both validate `X-Twilio-Signature` against the public URL `https://<appDomain>/hooks/twilio/...` using the **active** auth token and, for 10 minutes after a change, the previous one. A failed check → 403, logged as `{"metric":"twilio_bad_signature"}`.
- **Status order** (monotonic): `queued < accepted < sent < delivered < read`. `failed` and `undelivered` are final unless a later `delivered` or `read` arrives. The `(sid, status)` unique index drops duplicates.
- **Inbound handling:**
  - `STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `إيقاف`, `الغاء`, `إلغاء` → `applyStop`.
  - `START`, `YES`, `UNSTOP`, `ابدأ` → `applyStart`.
  - Anything else is stored as an inbound row (Messages page) with no auto-reply.
- **Reconcile job** (every 10 min):
  - fetches each SID that has been non-final for more than 30 min;
  - for `awaiting_investigation` rows with no SID: `listMessages(to, from, window = claimed_at ± 5 min)`:
    - exactly one match with the same `contentSid` → attach the SID;
    - zero matches after 30 min → `failed` with `reason='never_sent'`, eligible for a manual resend;
    - more than one match → stay `awaiting_investigation` and open a Needs review item;
  - prices: `settle()` with the Twilio price once it is final.
- **Fallback job** (every 15 min):
  - when a WhatsApp row is `failed` or `undelivered`, or is not delivered after `fallbackHours`, and SMS consent exists → `queueHouseholdMessage` with `channel:'sms'` and key `fallback:<id>:sms`, `fallback_of = <id>`;
  - at most one fallback per message.
- **Manual actions:**
  - `POST /api/messages/:id/resend`, key `manual:<id>:<actionId>`;
  - `POST /api/messages/:id/send-other-channel`, key `channel:<id>:<channel>`;
  - both require the `messages` permission and refuse while the original is not final.

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `bad signature -> 403 and no state change`
  - `signature from the previous token accepted for 10 minutes after rotation, refused after`
  - `callbacks out of order (delivered then sent) leave status delivered`
  - `the same callback twice -> one outbox_callbacks row, one status change`
  - **Review Focus #2:** `unknown outcome with two candidate messages stays awaiting_investigation: no resend, no SMS fallback, one Needs review item`
  - **Review Focus #4:** `START on a shared number opens follow-up and restores nothing` (through POST /hooks/twilio/inbound)
  - `"إيقاف" from a number shared by two persons withdraws WhatsApp for both`
  - `reconcile attaches the SID when exactly one Twilio message matches; two matches -> stays awaiting_investigation + Needs review item`
  - `fallback creates one SMS row with fallback key; a second run creates none`
  - `manual resend twice with the same actionId -> one new row`
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(messaging): signed Twilio webhooks, monotonic status, STOP/START, reconciliation, SMS fallback`.

### Task 9: Messages and Templates pages

**Files:**
- Create: `apps/api/src/modules/messaging/messages.controller.ts` (+ e2e)
- Create: `apps/web/src/features/messages/MessagesPage.tsx`, `MessageDetail.tsx`, `TemplatesPage.tsx`, `messages.css`, and tests
- Modify: routes, nav, i18n
- Create: `apps/web/e2e/messages.spec.ts` (+ visual)

**Interfaces:**
- **Routes:**
  - `GET /api/messages?status&purpose&channel&countryId&from&to&cursor` (country-scoped, `messages` permission). Each row shows: masked phone (`+970 59 ••• 4412`), purpose, channel, status, cost, time, household ref code.
  - `GET /api/messages/:id` returns the timeline from `outbox_callbacks`.
  - `GET /api/messaging/templates` (read-only).
- **Layout:** follows `Communications.dc.html` (tabs Sent / Queued / Needs attention / Templates; filter bar; status chips using the prototype colours). Templates show the language, approval state and an "Edit in Twilio" link (`https://console.twilio.com/us1/develop/sms/content-template-builder`).

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `country-scoped staff see only their country's messages`
  - `message bodies and full numbers are never returned`
  - `awaiting_investigation rows appear under Needs attention with "We could not confirm whether this message was sent. Check before resending."`
  - `resend button hidden until final`
  - visual snapshots in en and ar at 1280 px, side by side with the prototype per the visual check
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS. Also run `node scripts/visual-container.mjs --check` and the size budget.
- [ ] **Step 5: Commit** `feat(web): Messages and Templates pages`.

### Task 10: Tokens, holders and scanning

**Files:**
- Modify: `apps/api/src/modules/distributions/tokens.service.ts`, `scan.service.ts:112`, `apps/api/src/modules/field/package.service.ts:213-219`, `field/changes.service.ts:65-68`
- Modify: `packages/shared/src/scan.ts`, `scan-vectors.json`, `apps/field/lib/scan/classify.dart` (+ Dart test)
- Create: `apps/api/src/modules/distributions/holders.e2e.test.ts`
- Note in the PR: a shared contract file changed (AGENTS.md rule)

**Interfaces:**
- **Produces:**
```ts
issueDigital(tx, householdId: string, holderPersonId: string): Promise<{ id: string; token: string }> // stores hash + ciphertext (context token:digital:<id>)
revokeDigital(tx, householdId: string, holderPersonId?: string, reason: string): Promise<number>
revealDigital(tx, id: string): Promise<string>   // decrypts ciphertext; audited; used for resend only
issueFamily(tx, householdId, holderPersonId?)     // holder defaults to head
```
- **Scanning:**
  - a `digital` token is accepted anywhere a `family` token is (same household entitlement);
  - the scan result adds `holder: { personId, name, role }`;
  - **the collector is recorded as the holder** (the existing `collected_by` field);
  - a revoked token returns `revoked` with no household details.
- **Offline:** the package includes digital tokens; the changes feed sends digital revocations. Dart treats `digital` exactly like `family` and shows the holder name.
- **Spouse cards:** when the country setting `spouseCards` is true, approving or issuing creates one family card per head and per spouse (the relationship field `spouse` from members). Off by default.

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - **Review Focus #3:** `head and spouse cards for one household: scanning either records one collection for the household; scanning the second after the first is "already collected" naming who collected`
  - **Review Focus #3:** `two holders, two phones offline: second becomes collected-twice exception, not a second collection` (upload both queued scans through the 3c sync endpoint)
  - `revoking the spouse card leaves the head card working, offline too (changes feed carries only that id)`
  - `scan vector: digital kind classifies the same in TS and Dart` (add vectors to `scan-vectors.json`)
  - `revealDigital is audited and refuses for revoked tokens`
  - `spouseCards false -> only the head card is issued`
  - `existing family tokens from before 0054 still scan` (fixture from 3b)
- [ ] **Step 2: Run the tests** and confirm they fail:
  - `npx vitest run apps/api/src/modules/distributions --maxWorkers=2`
  - `npx vitest run packages/shared`
  - `cd apps/field && D:/flutter/bin/flutter test test/scan`

  Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS. Also run the full field test suite (`D:/flutter/bin/flutter test`) to confirm goldens are unchanged, and `npx vitest run apps/api/src/modules/field --maxWorkers=2`.
- [ ] **Step 5: Commit** `feat(tokens): digital kind, holders, spouse cards, scan and offline support`.

### Task 11: Printed card fidelity

**Files:**
- Modify: `apps/web/src/features/distributions/IdCardPrint.tsx`, `print.css` (`.idc*`), `TokenBatchPrint.tsx`
- Add asset: `apps/web/public/brand/card-logo-navy.png` (from prototype asset `b901b34a46dfed3c311d58237204789d.png`, resized to 2× print size and compressed)
- Add font: `apps/web/public/fonts/noto-naskh-arabic-*.woff2` (subset: Arabic + Latin digits; OFL licence file alongside)
- Test: `apps/web/src/features/distributions/id-card.test.tsx`, `apps/web/e2e/id-card-print.spec.ts` (+ visual)

**Interfaces:**
- **Card layout:** follows `IDCard.dc.html`:
  - 85.6 × 54 mm, navy front with the logo, name in Arabic and English, ref code, holder role line ("Spouse card" when role = spouse), photo slot (on for printed cards when a photo exists, else the initials block), QR of the family/holder token;
  - the back carries the instructions + country helpline.
- **Fonts:** Noto Naskh Arabic for Arabic text on the card; League Spartan / Source Sans 3 for Latin text.
- **Batch print:** one card per holder.

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `card renders at 85.6mm x 54mm`
  - `spouse card shows "Spouse card" / "بطاقة الزوج/الزوجة"`
  - `QR decodes to the holder's token` (decode the rendered QR with the jsQR dev dependency already used in 3b tests; if absent, use the existing `qr.ts` matrix comparison)
  - `printed card shows the photo when present`
  - visual snapshot side by side with `IDCard.dc.html` at 300 dpi scale
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS. Then run the visual check and record the printed-scan result as "pending a physical print" in the report.
- [ ] **Step 5: Commit** `feat(web): printed family card matches the card design; holder cards; Noto Naskh Arabic`.

### Task 12: Public digital ID page

**Files:**
- Create: `apps/api/src/modules/public/public.module.ts`, `public-db.ts` (a separate pool that logs in as `app_public` and calls only SECURITY DEFINER functions), `digital-id.controller.ts`, `rate-limit.service.ts`, `client-ip.ts`, `digital-id.e2e.test.ts`, `rate-limit.e2e.test.ts`
- Create a migration for the SECURITY DEFINER functions (append to 0055 if still unmerged on this branch, else 0057): `public_digital_id(token_hash bytea) returns jsonb`, `public_next_distributions(household uuid) returns jsonb`
- Create: `apps/web/src/features/public/DigitalIdPage.tsx`, `DigitalFamilyIdCard.tsx`, `save-png.ts`, `public.css`, `public-entry.tsx` (a separate Vite entry so public pages do not load the staff bundle), and tests
- Modify: `apps/web/vite.config.ts` (second entry `id.html` / `apply.html`), CloudFront behaviours (from Task 2) point `/id*` at `id.html`

**Interfaces:**
- **Route:** `POST /api/public/digital-id` with body `{ token }`. The token is read from `location.hash` by the page; it is never in a URL that reaches the server.
- **Responses:**
  - `200 { household: { refCode, displayName }, holder: {name, role}, members?: [...], programs?: [...], beneficiarySince?, photoUrl? (only if country idDisplay.photo), nextDistributions: [{ name, date, start, end, location? }] (up to 3: nearest + 2), qrToken }`
  - `404 { code:'link_not_valid' }` for unknown or revoked tokens (the same body for both)
- **Next-distribution rules** (§12.11): scheduled; end not passed in the country time zone; recipient `waiting`; household eligible.
- **Rate limits** (`rate_counters`, §12.9):
  - per token 60/min; per IP 600/min; invalid tokens per IP 30/hour;
  - the IP comes from `x-bms-client-ip` only when the origin secret check passed, else the socket address;
  - logs carry `{"metric":"public_refusal","reason":…}` and `{"metric":"invalid_token"}`.
- **Page:**
  - `DigitalID.dc.html` (default) and `DigitalIDEgypt.dc.html` (the Egypt country variant);
  - Noto Naskh Arabic; RTL first;
  - "Save to phone" renders a 1080 px-wide PNG in the browser (canvas) and downloads it;
  - no Turnstile; `noindex`; no third-party requests.

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `GET /id with a token in the query string is never needed: the API refuses a token passed as a query parameter (400 token_in_url)`
  - `unknown and revoked tokens give identical 404 bodies and similar timing (both run one hash lookup)`
  - **Review Focus #1:** `100 families behind one IP each opening their own card 3 times in a minute: all succeed` (300 requests < 600/min per IP; per-token 3 < 60)
  - **Review Focus #1:** `one IP trying 31 invalid tokens in an hour: the 31st is refused with 429 and the Arabic and English message "Too many attempts. Try again in an hour."`
  - `photo shown only when the country setting is on`
  - `next distributions: a distribution ending at 23:00 local today is shown at 22:59 and not at 23:01 (Asia/Gaza)`
  - `the response never includes ID numbers, phone numbers, or other households`
  - `app_public cannot SELECT digital_ids directly` (db test)
  - Playwright at 320/360/390/412/430 px: no horizontal scroll; Save to phone produces a 1080-px-wide PNG
  - visual snapshots against both prototypes
  - public bundle under 120 KB compressed (the size script gains a second budget)
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS. Also run the size check and the visual check.
- [ ] **Step 5: Commit** `feat(public): digital family ID page with rate limits and next distributions`.

### Task 13: Public application form

**Files:**
- Create: `apps/api/src/modules/public/apply.controller.ts`, `drafts.service.ts`, `turnstile.ts` (implements `TurnstilePort`), `csrf.ts`, `apply.e2e.test.ts`
- Create: `apps/web/src/features/public/apply/ApplyPage.tsx`, `StepHousehold.tsx`, `StepMembers.tsx`, `StepContact.tsx`, `StepReview.tsx`, `Submitted.tsx`, `ApplicationsClosed.tsx`, `apply.css`, tests
- Modify: `apps/api/src/modules/families/intake.service.ts` (accept `intake_source` from the caller; system user path), `review.service.ts` (Source column labels "Public link" / "Invitation")

**Interfaces:**
- **Consumes:** `TurnstilePort.verify(token, ip)`; intake's existing create path; `ConsentService.record` (source `public_form`).
- **Routes:**
  - `GET /api/public/apply/:countryCode/config` returns country name, languages, `applicationsOpen`, paused message, Turnstile site key, consent wording version and text.
  - `POST /api/public/apply/:countryCode/draft` creates or updates. The draft id lives only in an HttpOnly, Secure, SameSite=Strict cookie `bms_draft`, path `/api/public`; the payload is saved on the server; ID numbers are sealed.
  - `POST /api/public/apply/:countryCode/submit` requires a Turnstile token, `Origin` = app domain, the CSRF header `x-bms-csrf` matching the cookie `bms_csrf`, and `submitKey` (uuid, idempotent).
- **Drafts** expire 7 days after the last save (job `public-draft-expiry`, daily).
- **Submit** creates a household through intake with `intake_source='public_link'`, `created_by = Public application system user`, and status `pending_review` (the existing review queue). It records consent events from the ticked boxes only.
- **Copy:** the suggested consent wording from the review, design §5.5; ar and en strings in i18n with `wordingVersion '2026-12-v1'`.
- **Form steps:** follow `SignatureFlow`-style progress from the prototype pack mapping in review-response §B (4 steps: household, members, contact & consent, review). Noto Naskh Arabic; 320–430 px.

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `double-tap submit (two requests with one submitKey) -> one household, second gets the same reference`
  - `submit after the draft expired -> 410 draft_expired with "Your saved answers expired after 7 days. Please start again."`
  - **Review Focus #1:** `shared IP: 20 drafts from one IP all submit` (20 sessions, one x-bms-client-ip, each with its own cookie)
  - `Turnstile failure -> 403 human_check_failed; no household`
  - `missing or wrong Origin or CSRF -> 403; no household`
  - `applicationsOpen false -> config shows the paused message and submit is refused 409 applications_closed`
  - `ID numbers in the draft are sealed at rest (raw value absent from public_drafts.payload)`
  - `nothing from the form is written to localStorage/sessionStorage` (Playwright inspects storage)
  - `the household lands in the review queue with Source "Public link"`
  - `unticked messaging boxes -> no consent events`
  - Playwright at 320/360/390/412/430 px in ar and en; visual snapshots
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** Turnstile in tests uses the fake (`TURNSTILE_MODE` not `live`).
- [ ] **Step 4: Run again.** Expected: PASS. Also run the intake and review e2e suites; they must still be green.
- [ ] **Step 5: Commit** `feat(public): application form with drafts, Turnstile, CSRF and idempotent submit`.

### Task 14: Invitations

**Files:**
- Create: `apps/api/src/modules/invitations/invitations.module.ts`, `invitations.service.ts`, `invitations.controller.ts`, `invitations.e2e.test.ts`
- Create: `apps/worker/src/jobs/bulk-invitations.ts`, `invitation-expiry.ts` (+ tests)
- Create: `apps/web/src/features/invitations/InvitationsPage.tsx`, `InviteDialog.tsx`, `BulkInvite.tsx`, `invitations.css`, tests
- Modify: the public apply flow (Task 13) to accept `/apply/i#<token>`: `POST /api/public/apply/invitation/open` with body `{token}` sets the draft cookie and pre-fills name/phone

**Interfaces:**
- **Produces** (on `invitations.service.ts`):
```ts
create(actor, i: { countryId; name; phone?: string; email?: string; language; consentLevel: 'full'|'invitation_only'; channel?: Channel }): Promise<{ id: string; status }>
bulk(actor, rows: Array<same>, batchId): Promise<{ accepted: number; refused: Array<{ row: number; reason: string }> }>  // ≤ 200 rows
resend(actor, id): Promise<{ id }>   // new token, old one cancelled; draft carried over via draft_id
cancel(actor, id, reason): Promise<void>
```
- **Statuses:** `queued, sent, delivered, opened, started, submitted, expired, cancelled, failed`.
- **Links:** `https://<appDomain>/apply/i#<token>`, valid 30 days (country `invitationExpiryDays`).
- **Consent:** creating an invitation records an `invitation_consents` row (staff, wording, scope per the chosen level). On submit, `copyInvitationConsent` copies it to the created person (§12.7). An invitation needs consent for the `invitation` purpose only; it is sent through `queueHouseholdMessage` with purpose `invitation`, and since no person exists yet, the outbox row carries `invitation_id` and `person_id` is null (Task 1, 0055).
- **Permission:** `invitations`. Bulk is limited to 200 rows; each row shows its own consent level.
- **UI:** follows `Invitations.dc.html`.

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - **Review Focus #5:** `resend after the family started: old link shows "This link was replaced. Use the newest message we sent you." and the new link opens with the draft intact`
  - **Review Focus #5:** `expired link -> "This invitation expired. Ask the office for a new one." and no draft is created`
  - **Review Focus #5:** `resend to same phone carries draft; resend to new phone does not`
  - `the same phone invited twice while the first is live -> refused invitation_exists naming who sent it and when`
  - `bulk 201 rows -> refused too_many_rows; 200 rows -> accepted, sent through the outbox in hourly-cap batches`
  - `invitation_only consent -> after submit the person has the invitation purpose only, with the original recorded_at`
  - `opened/started/submitted statuses update as the family moves`
  - Playwright and visual
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(invitations): single and bulk invitations with consent carry-over and resend`.

### Task 15: Approval gives the digital ID; profile blocks

**Files:**
- Modify: `apps/api/src/modules/families/review.service.ts` (on approve: when `digitalIdOnApproval`, issue a digital token per holder (head, plus spouse if `spouseCards`) and queue `approval_digital_id`; on `application_received`, queue after submit for public, invitation and staff intake with consent)
- Create: `apps/api/src/modules/families/digital-id.controller.ts` (`POST /api/households/:id/digital-id/resend`, `/revoke`, `/reissue`; permissions `records_edit`)
- Create: `apps/web/src/features/beneficiaries/MessagingBlock.tsx`, `DigitalIdBlock.tsx`, `ConsentBlock.tsx` (profile blocks per `Beneficiaries.dc.html` / `DigitalID` mapping), tests
- Create: `apps/worker/src/messaging/approval-email.tsx` (SES family email following `ApprovalEmail.dc.html`, only where `familyEmailAllowed`)
- Test: `apps/api/src/modules/families/approval-messaging.e2e.test.ts`

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `approve with digitalIdOnApproval -> one digital token per holder and one queued approval_digital_id message per holder with consent`
  - `approve without consent -> token issued, message suppressed no_consent, profile shows "Not sent: no consent"`
  - `resend uses revealDigital and the same link; reissue revokes and sends a new link`
  - `rejection or waiting list sends nothing in 4b`
  - `profile blocks show consent per contact/channel/purpose and message history`
  - visual
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(families): approval issues digital IDs and sends them; profile messaging, consent and ID blocks`.

### Task 16: Legacy consent migration and import consent

**Files:**
- Create: `apps/api/src/modules/messaging/consent-migration.service.ts`, `consent-migration.controller.ts`, `consent-migration.e2e.test.ts`
- Create: `apps/worker/src/jobs/consent-migration.ts` (+ test)
- Create: `apps/web/src/features/consent-migration/ConsentMigrationPage.tsx`, `ExceptionsPage.tsx`, tests
- Modify: `apps/api/src/modules/imports/*` (an import column `messaging_consent` with the evidence date; never overwrite a withdrawal; no assumed consent)
- Create: `docs/runbooks/legacy-consent-migration.md` (dry run → review exceptions → authorize → run → verify → how to undo by batch)

**Interfaces:**
- **Routes** (all `consent_migration`, System Admin):
  - `POST /api/consent-migration/dry-run` with body `{ countryId?, cutoff: date }` returns the categories of design §7 with counts + CSV of samples (masked).
  - `POST /api/consent-migration/run` with body `{ dryRunId, confirm: 'RUN <count>' }`.
  - `GET /api/consent-migration/batches`.
  - `POST /api/consent-migration/batches/:id/undo` appends `withdrawn` events with source `legacy_undo`; it never deletes.
  - `GET` and `POST` on `/api/consent-exceptions` (System Admin or Country Manager for own country).
- **Migration rules:**
  - source `legacy_consent`;
  - `consented_on` = evidence date, with `recorded_at` = the migration time;
  - scope is the purposes the evidence covers (application_updates, digital_id, assistance_notifications) on WhatsApp + SMS for the person's own number;
  - households `active`, `active_imported` and `waiting_list` only;
  - a number shared across households → `shared_across_households` exception, nothing granted;
  - any existing withdrawal for the tuple → skipped;
  - idempotent per `(person, contact, batch-cutoff)`.
- **Environment guard:** the run endpoint refuses in production unless the SSM flag `/bms/consent-migration-authorized` = `true`. **Do not create it.**

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `dry run writes nothing (row counts before == after)`
  - `run twice -> second run adds 0 events`
  - `opted-out person is skipped and counted`
  - `shared number across two households -> exception, no grant`
  - `undo appends withdrawn events with legacy_undo and leaves the original events`
  - `production without the flag -> 403 production_not_authorized`
  - `import with consent column records import events with the evidence date; import without it records nothing; import never overrides a withdrawal`
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS. Run the dry run against the seeded staging-like fixture and save the output for the report (deliverable 10, labelled "fixture, not production").
- [ ] **Step 5: Commit** `feat(messaging): legacy consent migration with dry run, exceptions, undo; import consent`.

### Task 17: Country settings, dashboard and Needs review items

**Files:**
- Modify: `apps/web/src/features/settings/CountrySettings*.tsx` (new Messaging & public section: applications open/paused message, invitation expiry, quiet hours, fallback hours, budget, warn %, hourly cap, paused switch, digital ID on approval, spouse cards, ID display toggles, family email)
- Modify: `apps/api/src/modules/dashboard/*` (tiles: messages sent / failed / spend this month; invitations sent / submitted; public applications awaiting review)
- Modify: `apps/api/src/modules/review/*` or the Needs review source (items: `template_not_approved`, `awaiting_investigation`, `consent_exception`, `budget_warning`, `sender_missing`)
- Tests: `country-settings-messaging.test.tsx`, `dashboard.e2e.test.ts` additions, `needs-review.e2e.test.ts` additions, visual

**Steps:**
- [ ] **Step 1: Write the failing tests:**
  - `saving a quiet hour end before start (overnight) is accepted; equal start and end refused quiet_hours_invalid`
  - `budget below spent this month -> warning shown, saved`
  - `turning spouseCards on does not issue cards for existing households until reissue` (explicit message)
  - `dashboard tiles respect country scope`
  - `each new Needs review kind appears with its action link`
  - visual
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: country messaging settings, dashboard tiles, Needs review items for messaging`.

### Task 18: Journeys, acceptance and deliverables

**Files:**
- Create: `apps/web/e2e/journeys-4b.spec.ts`
- Create: `docs/plans/2026-12-17-phase-4b-delivery.md` (the 15 deliverables, each marked **Implemented and tested**, **Implemented, awaiting external step**, or **Not done**)
- Modify: `docs/plans/2026-12-08-bms-implementation-roadmap.md` (4b row), `docs/plans/2026-12-07-third-pillar-bms-design.md` (architecture notes for messaging, public pages and tokens), `docs/runbooks/*` index

**Journeys** (fake Twilio, fake Turnstile):
1. Staff invites a family → the family opens the link on a 360 px phone, fills the form over two sessions (draft), submits → review approves → the digital ID message is queued with the link → the family opens `/id#…` and sees the next distribution → saves the PNG.
2. Public link → submit → approved with `spouseCards` on → two cards print → each scans at a distribution; the second is refused as already collected.
3. STOP from a shared number → both people withdrawn → START opens an exception, not a restore.
4. WhatsApp undelivered → SMS fallback is sent once.
5. Twilio settings: save bad → rejected; save good → active without restart; rollback.

**Steps:**
- [ ] **Step 1: Write the five journeys.** Run with `cd apps/web && npx playwright test journeys-4b --workers=3`. Expected: PASS.
- [ ] **Step 2: Run the full suites one at a time** and record the counts:
  - `npx -y pnpm@9 run typecheck`, `lint`, `check:i18n`, `size`;
  - `npx vitest run --maxWorkers=2` per package (db, api, worker, shared, messaging, web, infra);
  - Playwright (full);
  - visual check;
  - `cd apps/field && D:/flutter/bin/flutter test`.
- [ ] **Step 3: Write the delivery document** (deliverables 1–15). Mobile results come from the Playwright viewport runs. QR results: printed = pending a physical print and scan; digital = scanned from the screen in the field app emulator if available, else marked pending. Costs come from design §8 + the alarm count from Task 2. Production readiness checklist and rollout per design §12.12. Everything that needs the user (Twilio account and templates, Turnstile keys, live test, production migration authorization, DNS none, WAF off) is listed under external dependencies.
- [ ] **Step 4: Commit** `docs: Phase 4b delivery report, roadmap, architecture notes`.
