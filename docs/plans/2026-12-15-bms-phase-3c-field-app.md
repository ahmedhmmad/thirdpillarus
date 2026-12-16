# BMS Phase 3c: Field App (core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff at a distribution sign in to an Android app, download the distribution, scan family cards and distribution tokens, check the photo, take a signature or thumbprint and confirm each handover, online when there is a connection and fully offline when there is none, and every handover reaches the server exactly once, with its files, for the Country Manager to review.

**Architecture:** A new API module, **field**, serves phones only: device registration, a signed offline package downloaded in chunks, a changes feed, an idempotent sync endpoint and file uploads. It reuses 3b's `CollectionsService`, `classifyScan` and the duplicate review, and 3a's flag queue for `needs_review`. A new Flutter app in `apps/field` keeps the downloaded data in an encrypted SQLite database (drift and SQLCipher, key in the Android Keystore), runs a Dart port of `classifyScan` that must pass `scan-vectors.json`, and keeps a queue of handovers and files that it sends in batches.

**Tech Stack:** As in Phases 1 to 3b for the API, web and database. App: Flutter 3.47 (stable, at `D:/flutter`), Dart 3, `flutter_appauth` (Cognito, PKCE), `drift` plus `sqlcipher_flutter_libs`, `flutter_secure_storage`, `local_auth`, `mobile_scanner`, `crypto` (SHA-256), `cryptography` (Ed25519 verify), `http`, `connectivity_plus`, `image` (resizing), `flutter_localizations` with `gen-l10n` over the ARB files that `scripts/export-arb.ts` already writes. API: `@noble/ed25519` for package signing and `sharp` for thumbnails. **New AWS resources:** one Cognito app client and two SSM parameters (Task 3), no new running cost.

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md`: §6 (Field app and offline scanning: Scope, What works offline, Preparing a distribution, Scanning, Connection modes (Online and Fully offline), When a family collects twice, Syncing, Signatures and photos, Device security, Publishing, Language, Tests), §9 (Country lockdown, Remote device wipe), §8 (fonts). Roadmap: `docs/plans/2026-12-08-bms-implementation-roadmap.md`. 3b contract: `docs/plans/2026-12-15-bms-phase-3b-distributions.md` call 12 and Task 7. Rulings: `docs/plans/2026-12-15-phase-3c-rulings.md` (written in Task 18).

**Phase 3c is split in two** (call 1). **3c (this plan):** the API for phones, the web screens it needs, and the Android app with the Online and Fully offline modes. **3d (written after 3c merges):** Local network (hub) mode with its per-distribution certificate and distribution-scoped staff tokens, the supervisor PIN, the "Hub required" and "Supervisor PIN" country settings, logging assistance offline, held-trust handovers offline (held journals), and building and testing on iOS. **Out of scope:** taking family photos and documents in the app (3d, with offline assistance logging), uploading signed sheets from a phone (stays on the web), field intake (Phase 4), the public digital ID pages (Phase 4), publishing to Google Play or the App Store (needs the developer accounts).

## Global Constraints
- Every Phase 1, 2, 3a and 3b global constraint still applies to the API, the database and the web: RLS form, `attach_audit`, `@Permission` on every route, en and ar keys for every string, keyset lists, UTC `timestamptz`, amounts as strings through `Money`, the starting web bundle under 200 KB compressed, no UPDATE or DELETE for `app_api` on append-only tables.
- **Every refusal says why and what or who is needed**, in the user's language, on the web and in the app. The API returns `{ error, message, params }`; the app shows the ARB text keyed `errors_<code>` filled from `params`. Task 1 adds a test that every code in `field.errors.ts` has en and ar keys with all its params.
- **Neutral wording for beneficiaries** in code and in en and ar copy: names, "the family", "the person", "they".
- **The app's screens match their mockup files** (named in their task) in en LTR and ar RTL at 360 px wide, checked with Flutter golden tests for both languages. Anything the mockup does not show is listed in the rulings as a mockup gap and reuses the app theme only.
- **Fonts and colours are the web's:** the same font files `apps/web/src/styles/fonts.css` loads (IBM Plex Sans Arabic, Source Sans 3, Oswald, League Spartan), and colour values copied from `apps/web/src/styles/tokens.css` into one Dart theme file.
- **Tokens:** phones receive only SHA-256 hashes of family and distribution tokens (hex, lowercase), never the tokens. A scanned token is hashed on the phone and never stored, logged or sent in plain text, except in the body of an online `POST /api/distributions/:id/scan`.
- **A handover is keyed by a UUID made on the phone.** The same UUID sent again, online or in a batch, returns the first result and creates nothing.
- **The server re-checks eligibility and wakalah as of the distribution date and never trusts the phone.** The phone's `eligibilityId` is stored only as evidence.
- **The app is Android-only for now:** `minSdkVersion 26`. The iOS folder is generated but not built or tested on Windows (3d).
- **No beneficiary data outside the encrypted database and the app's private storage:** `android:allowBackup="false"`, `FLAG_SECURE` on every screen, photos never saved to the gallery.
- Migrations continue at `db/migrations/0046_*.sql (renumbered 2026-12-16 after Phase 4a took 0044-0045)`, append-only, each with a test in `db/`.
- Test data only: tests build their own fixtures; nothing seeds families or devices. Staging only for the Task 18 smoke script.
- No merge, push, deploy or `cdk deploy` without the user's approval.

## Calls made in this plan (overturn any)
1. **3c is split into 3c and 3d** (above). Until 3d ships, phones in Gaza and the West Bank work Online or Fully offline only: a duplicate made offline is recorded and becomes a "collected twice" exception for the Country Manager, exactly as the spec's Fully offline mode says.
2. **Held-trust distributions are online-only in 3c.** The spec holds the journal of an offline held-trust handover until a decision; the ledger has no held state yet (journals are posted when written). So the app never falls back to offline on a held-trust distribution: with no answer in time it says "No connection. This distribution pays from held zakat and needs a connection. Try again." and the server refuses `mode: 'offline'` for it (`held_trust_online_only`). 3d adds held journals.
3. **Sign-in:** the Cognito hosted UI with a second public app client (`FieldClient`, Authorization Code with PKCE, callback `us.thirdpillar.field://auth`). The app posts the ID token to the existing `POST /api/auth/exchange` with `client: 'field'` and a `deviceId`; for that client the session token comes back in the body, not as a cookie, and the app sends it as `Authorization: Bearer`. The CSRF check applies only to cookie sessions. Session lifetimes stay as on the web (12 h absolute, idle timeout); offline, the app works on its local unlock (call 13).
4. **Package signing:** an Ed25519 key pair. The private key is an SSM SecureString (`/bms/field-signing-key`; names corrected 2026-12-17: no environment segment, one environment per account), created by the operator; the public key of each environment is built into the app (`--dart-define=FIELD_SIGNING_PUBLIC_KEY=...`). 3d signs staff tokens with the same key.
5. **Thumbnails:** one per person who may collect for the family (the head and any listed collector), 96 x 96 px JPEG quality 50, made by the API when the package is built and cached by photo document id. A 500-family package stays at or under 4 MB (Task 4 test).
6. **Package chunks:** 50 recipients per chunk, each chunk's SHA-256 in the signed manifest. Activation needs every chunk and a valid signature; nothing is usable before that.
7. **Receipt:** each handover records how it was acknowledged, `signature`, `thumbprint` or `paper`, as the SignatureFlow mockup shows. A cash item needs one of them. A signature is saved as PNG plus its stroke data (JSON); a thumbprint is a photo.
8. **Uploads resume by restarting the file.** Files are at most 2 MB after resizing (photos at 1600 px longest side, JPEG quality 80), so a cut-off upload is sent again from the start; the server checks the SHA-256 and size on completion. No multipart uploads.
9. **Clock gap:** a handover is marked `clock_gap` when its device time is more than 72 hours before the server's receive time or more than 10 minutes after it. The mark shows on the duplicate review and in the flag queue; it does not by itself send the event to review. Order always follows the server's receive time.
10. **Who may send a phone's queue:** the staff member who made the handovers, or a Country Manager of that country (for a staff member who cannot sign in again). Anyone else is told whose handovers are waiting and who can send them. Events keep their original staff member.
11. **Devices:** a device is registered at its first sign-in (`deviceId` made by the app and kept in secure storage). A System Admin, or a Country Manager for staff of their countries, can revoke a device or order a wipe from a Devices tab on the user's page (mockup gap). A revoked device's waiting handovers are accepted with `needs_review`; then the phone wipes. A wipe order deletes the phone's data at its next contact, after it sends what it can.
12. **Minimum app version:** API setting `FIELD_APP_MIN_VERSION` (default `0.0.0`). Below it every field route answers 426 `app_update_required`, except sync and file uploads, so an old app can empty its queue first.
13. **Offline session:** after an online sign-in, the app opens offline with the phone's PIN or biometrics until the end of the last downloaded distribution's day plus its late window, and at most 72 hours after the last online contact. After that it needs an online sign-in; the queue is kept.
14. **Online timeout:** 3000 ms by default, from `GET /api/field/config` (API setting `FIELD_ONLINE_TIMEOUT_MS`), so the pilot can change it without an app update.
15. **Changes feed:** pulled every 60 seconds while online and on every return to the scan screen. A package older than 24 hours shows a warning banner until it is refreshed.
16. **A revoked card at an offline phone:** the phone accepts it if it had not yet pulled the revocation. On sync, a handover whose scanned token hash was revoked before the server received it, and after the phone's last pull, gets `needs_review`.
17. **Wipes:** closed and fully synced distributions are deleted at once; any distribution 14 days after its date, synced or not, by the phone's clock and again by the server's date on the next contact. Signing out or being deactivated wipes everything once the queue is empty. A country lockdown wipes that country's distributions at the next contact.

## Review Focus
1. **The online confirm times out but the server did write it:** the phone saves the handover offline; when the batch is sent, the same UUID comes back as a replay, the household has one collection and one set of events, and nothing reaches the collected-twice review. Tests in Tasks 6 and 15.
2. **A phone whose clock is wrong** (a year behind, or a day ahead): the handover is accepted, ordered by the server's receive time, marked `clock_gap`, and the 14-day wipe still uses the distribution's date from the server at the next contact. Tests in Tasks 6 and 17.
3. **Another staff member signs in on a phone with waiting handovers:** nothing is lost or sent under the wrong name; the screen names whose handovers are waiting and who can send them, and a Country Manager of that country can. Test in Task 16.
4. **The download is cut off at chunk 7 of 10 and the app is killed:** reopening resumes at chunk 7, a chunk whose hash does not match is fetched again, a package with a bad signature is discarded with a message, and the distribution is not usable until every chunk is in. Test in Task 12.
5. **A card revoked while the phone was offline:** the phone accepts it, the sync gives the event `needs_review`, and a phone that had pulled the revocation shows "Revoked or lost ID". Tests in Tasks 6 and 14.

---

### Task 1: Phase 3c contracts (schemas, error codes, OpenAPI stubs)

**Files:**
- Create: `packages/shared/src/schemas/field.ts`, `apps/api/src/modules/field/field.errors.ts`, `field.module.ts`, `field.stub.controller.ts`, `field.openapi.ts`
- Modify: `packages/shared/src/schemas/distributions.ts` (`CollectionInputSchema`), `packages/shared/src/index.ts`, `packages/shared/src/i18n/{en,ar}.json`, `apps/api/src/app.module.ts`
- Test: `packages/shared/src/schemas/field.test.ts`, `apps/api/src/modules/field/errors.i18n.test.ts`

**Interfaces:**
- Produces (shared, exact names):
  - `DeviceRegisterSchema { deviceId: uuid, platform: 'android'|'ios', model (1..100), osVersion (1..40), appVersion (semver) }`.
  - `ExchangeSchema` gains optional `client: 'web'|'field'` (default `web`) and `deviceId?: uuid` (required when `client = 'field'`).
  - `CollectionInputSchema.mode` becomes `z.enum(['online', 'offline'])`; new optional `receipt: 'signature'|'thumbprint'|'paper'`, `files?: { kind: 'signature'|'signature_strokes'|'thumbprint'; sha256: hex64; size: int 1..2_097_152 }[]` (0..3), `tokenHash?: hex64`, `eligibilityId?: uuid`, `deviceId?: uuid`. Refinement: `mode = 'offline'` needs `deviceId`.
  - `SyncBatchSchema { batchId: uuid, deviceId: uuid, items: SyncItem[] (1..100) }` where `SyncItem = { type: 'collection', distributionId: uuid, collection: CollectionInput } | { type: 'scan_denial', distributionId: uuid, denial: { id: uuid, tokenHash?: hex64, householdId?: uuid, stationId: uuid, result: ScanResultCode, reason?: text, deviceTime } }`.
  - `SyncResultSchema { items: { id: uuid, status: 'accepted'|'replay'|'duplicate'|'rejected', error?: string, params?: object, flags?: ('needs_review'|'clock_gap')[] }[] }`.
  - `PackageManifestSchema { packageId, distributionId, generatedAt, chunkCount, chunkSha256: hex64[], publicKeyId, signature (base64) }`; `PackageChunkSchema { index, recipients: FieldRecipient[] }`; `FieldRecipient { id, householdId, householdRef, displayName, size, stationId, status, fundRule, eligibleForFund, eligibilityId?, wakalah?: { id, scopes: string[], validFrom, validTo }, amount: { items: { kind, money: Money, item?, quantity? }[] }, tokenHashes: { hash, kind: 'family'|'distribution', revoked: boolean, distributionId? }[], people: { id, name, role, mayCollect: boolean, thumbnail?: base64 }[], mayReceive: { name, note }[] }`; `FieldDistributionHeader { id, refCode, title, date, lateUntil?, status, unit, fundRule, fundingSource, currency, stations: { id, name }[], location: { name, address } }`.
  - `ChangesSchema { cursor, revokedHashes: hex64[], removedRecipientIds: uuid[], collectedRecipientIds: { id, at, stationName, staffName }[], distribution?: { status, lateUntil? }, wipe?: 'distribution'|'all' }`.
  - `FilePresignSchema { collectionId: uuid, kind, sha256: hex64, size, contentType: 'image/png'|'image/jpeg'|'application/json' }`; `FileCompleteSchema { collectionId, kind }`.
  - `FieldConfigSchema { onlineTimeoutMs, minAppVersion, packageMaxAgeHours: 24, changesIntervalSeconds: 60 }`.
- Error codes (each with en and ar text and every param): `app_update_required` (`minVersion`), `device_not_registered`, `device_revoked`, `device_wipe`, `device_other_user` (`ownerName`), `held_trust_online_only`, `package_not_ready`, `package_expired`, `files_pending` (`count`), `file_not_expected`, `file_mismatch` (`kind`), `queue_owner_only` (`ownerName`, `needsRole: 'country_manager'`), `distribution_not_downloadable` (`status`), `receipt_required`, `mark_online_only`.

- [ ] **Step 1: Write failing tests:** schema round-trips; `mode: 'offline'` without `deviceId` fails with the path `deviceId`; a batch of 101 items fails; a `files` entry over 2 MB fails; `ExchangeSchema` with `client: 'field'` and no `deviceId` fails; every code in `field.errors.ts` has en and ar keys whose `{params}` match.
- [ ] **Step 2: Run** `npx vitest run packages/shared/src/schemas/field apps/api/src/modules/field`. Expected: FAIL.
- [ ] **Step 3: Implement** the schemas, the error map, en and ar strings, and a stub controller answering 501 for every route of Tasks 2 to 7 with OpenAPI docs; regenerate OpenAPI and the web client (`NODE_ENV=test npx -y pnpm@9 --filter @bms/api openapi`, then the web `gen:api`).
- [ ] **Step 4: Run** the tests, `npx tsc -b` and `npx -y pnpm@9 lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): Phase 3c field contracts`.

### Task 2: Devices, bearer sessions and the field guard

**Files:**
- Create: `db/migrations/0046_devices.sql`, `apps/api/src/modules/field/devices.service.ts`, `devices.controller.ts`, `field-client.guard.ts`
- Modify: `apps/api/src/modules/auth/auth.controller.ts`, `session.guard.ts`, `csrf.guard.ts`, `session.service.ts`
- Test: `db/devices.test.ts`, `apps/api/src/modules/field/devices.e2e.test.ts`, `apps/api/src/modules/auth/bearer.e2e.test.ts`

**Interfaces:**
- Produces table `devices (id uuid primary key (made by the app), user_id, platform, model, os_version, app_version, registered_at, last_seen_at, revoked_at null, revoked_by null, revoke_reason null, wipe_requested_at null, wipe_requested_by null, wiped_at null)`; RLS: a user reads their own devices; `users` holders read all; Country Managers read devices of users who hold a role in one of their countries. Revoke and wipe go through `app.revoke_device(id, reason)` and `app.request_device_wipe(id, reason)` (definer, audited).
- ```ts
  class DevicesService {
    register(ctx, input: DeviceRegister): Promise<DeviceView>;           // same deviceId for another user -> 409 device_other_user
    touch(deviceId, appVersion): Promise<DeviceState>;                   // { revoked, wipe, userId }
    list(ctx, userId): Promise<DeviceView[]>;
    revoke(ctx, id, reason): Promise<DeviceView>;
    requestWipe(ctx, id, reason): Promise<DeviceView>;
    markWiped(ctx, id): Promise<void>;
  }
  ```
- `POST /api/auth/exchange` with `client: 'field'` returns `{ userId, token }` and sets no cookie. `SessionGuard` reads `Authorization: Bearer <token>` when there is no session cookie; `CsrfGuard` skips requests authenticated by bearer.
- `FieldClientGuard` (on every `/api/field/*` route): needs `X-Device-Id` and `X-App-Version`; unknown device 403 `device_not_registered` (except register); revoked 403 `device_revoked`; wipe ordered 410 `device_wipe`; version below `FIELD_APP_MIN_VERSION` 426 `app_update_required`. Sync and file routes pass a revoked, wiping or outdated device through, with the state on `req.device`.
- Routes: `POST /api/field/devices` (signed in), `GET /api/users/:id/devices`, `POST /api/devices/:id/revoke`, `POST /api/devices/:id/wipe` (`users`, global, or Country Manager for a user in their countries), `POST /api/field/devices/wiped`.

- [ ] **Step 1: Write failing tests:** exchange with `client: 'field'` returns a token and no `Set-Cookie`; that token works as a bearer on `GET /api/me`, a POST with it needs no CSRF header, and a cookie session POST without CSRF still fails; a deactivated user's bearer is refused as on the web; registering the same `deviceId` for a second user gives 409 `device_other_user` naming the first; a Country Manager of Gaza can revoke a Gaza case worker's device and gets 403 for an Egypt-only user's device (`needsRole`); a revoked device gets 403 `device_revoked` on `GET /api/field/config` but reaches the sync route; an old app version gets 426 with `minVersion`; the audit log has the revoke and the wipe with their reasons.
- [ ] **Step 2: Run** `npx vitest run db/devices apps/api/src/modules/field/devices apps/api/src/modules/auth`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them and the whole auth suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): devices and bearer sessions for the field app`.

### Task 3: Infrastructure: Cognito field client and SSM settings

**Files:**
- Modify: `infra/lib/identity-stack.ts`, the API service stack that passes SSM parameters to the API container, `apps/api/src/config.ts` (or the file that reads API settings), `docs/runbooks/first-deploy.md`
- Create: `scripts/field-signing-key.ts`
- Test: `infra/test/stacks.test.ts`, `apps/api/src/config.test.ts`

**Interfaces:**
- `FieldClient` user pool client: no secret, Authorization Code with PKCE, scopes `openid email profile`, callback and logout `us.thirdpillar.field://auth`, the same identity providers as `WebClient`. Output `FieldClientId`.
- SSM: `/bms/field-signing-key` (SecureString, made by the operator with `scripts/field-signing-key.ts`, which prints the public key and never the private one), `/bms/field-app-min-version` (String, `0.0.0`). API settings `FIELD_SIGNING_KEY`, `FIELD_SIGNING_PUBLIC_KEY_ID`, `FIELD_APP_MIN_VERSION`, `FIELD_ONLINE_TIMEOUT_MS` (default 3000). (SSM names corrected 2026-12-17: `/bms/...` without an environment segment, as `infra/scripts/render-env.sh` and `SSM_PREFIX` use.)
- The runbook adds "Field app (Phase 3c)": create the key, store it, `cdk diff`, then `cdk deploy` (operator, with approval), and how to build the APK with the environment's client id, Cognito domain and public key.

- [ ] **Step 1: Write failing tests:** the identity stack has a second client with PKCE and the callback `us.thirdpillar.field://auth` and no secret; the API container gets the two new parameters; the API refuses to start in production without `FIELD_SIGNING_KEY`, and tests get a fixed test key.
- [ ] **Step 2: Run** `npx -y pnpm@9 --filter infra test` and `npx vitest run apps/api/src/config`. Expected: FAIL.
- [ ] **Step 3: Implement**; run `cdk diff` for staging and paste the summary into the task report. **Do not deploy.**
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(infra): Cognito field client and field app settings`.

### Task 4: The offline package (download in signed chunks)

**Files:**
- Create: `db/migrations/0047_field_packages.sql`, `apps/api/src/modules/field/package.service.ts`, `package.controller.ts`, `thumbnails.ts`, `signing.ts`
- Modify: `apps/api/src/modules/distributions/tokens.service.ts` (`warnOfflinePhones`)
- Test: `db/field_packages.test.ts`, `apps/api/src/modules/field/package.e2e.test.ts`, `signing.test.ts`

**Interfaces:**
- Tables: `field_packages (id, distribution_id, country_id, device_id, user_id, generated_at, chunk_count, completed_at null)`, `field_package_chunks (package_id, index, sha256, body jsonb)` (chunks are built once and stored, so a resumed download gets the same bytes); `app_api` select and insert, plus `app.complete_field_package(id)` (definer).
- `GET /api/field/distributions` (`distributions`, country): `FieldDistributionHeader[]` for `pending` and `scheduled` distributions dated from 2 days ago to 14 days ahead, held-trust ones only for their assigned staff and Country Managers.
- `POST /api/field/distributions/:id/package` returns `PackageManifest`; `GET /api/field/packages/:packageId/chunks/:index` returns `PackageChunk`; `POST /api/field/packages/:packageId/complete`. A closed or cancelled distribution gives 409 `distribution_not_downloadable` with its `status`.
- `signManifest(manifest): string` signs the UTF-8 bytes of the manifest without `signature`, with keys in a fixed order (`packageId, distributionId, generatedAt, chunkCount, chunkSha256, publicKeyId`), joined as JSON with no spaces; Task 12's Dart verifier uses the same bytes. `signing.test.ts` writes a fixed vector to `packages/shared/src/field-signing-vectors.json` that the Dart test must pass.
- Chunk content follows call 5 and 6. Never in a chunk: ID numbers, phone numbers, medical fields, tokens. `TokensService.issueForDistribution` returns `warnOfflinePhones: true` once any `field_packages` row for the distribution is complete.

- [ ] **Step 1: Write failing tests:** a 120-recipient distribution gives 3 chunks whose hashes match the manifest and whose signature verifies with the public key; fetching chunk 2 twice gives identical bytes; a chunk contains token hashes for the family and this distribution's tokens, never a token, an ID number, a phone or a medical key; **a 500-family package with a thumbnail for every collector is at most 4 MB in total**; a person with no photo has no `thumbnail`; a closed distribution gives 409 `distribution_not_downloadable`; a case worker in Egypt gets 403 for a Gaza distribution; after `complete`, issuing a distribution token returns `warnOfflinePhones: true`.
- [ ] **Step 2: Run** `npx vitest run db/field_packages apps/api/src/modules/field/package apps/api/src/modules/field/signing`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them and the 3b tokens suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): signed offline distribution packages`.

### Task 5: The changes feed and field config

**Files:**
- Create: `apps/api/src/modules/field/changes.service.ts`, `changes.controller.ts`, `config.controller.ts`
- Test: `apps/api/src/modules/field/changes.e2e.test.ts`

**Interfaces:**
- `GET /api/field/distributions/:id/changes?since=<cursor>` returns `Changes`. The cursor is opaque (base64url of the newest server time seen per source). The feed re-reads `FEED_OVERLAP_SECONDS` (120 s, `field/feed-overlap.ts`) below the cursor so late-committing rows are not skipped; the phone dedups by id/hash. `wipe` is `distribution` when the distribution is closed or cancelled or its country is locked down, `all` when the device has a wipe order.
- `GET /api/field/config` returns `FieldConfig`.
- The device's `last_seen_at` and the package's last pull time are stored (Task 6 uses the last pull for call 16, always through `pulledBefore(lastPulledAt)` from `field/feed-overlap.ts`, never the raw value).

- [ ] **Step 1: Write failing tests:** after a family token is revoked, the feed lists its hash once and a second call with the new cursor lists nothing; a collection made on the web appears in `collectedRecipientIds` with time, station and staff name; a recipient removed from the list appears; a closed distribution gives `wipe: 'distribution'`; a locked country gives `wipe: 'distribution'` for its distributions; a device with a wipe order gets 410 `device_wipe`; the config returns `onlineTimeoutMs: 3000`.
- [ ] **Step 2: Run** `npx vitest run apps/api/src/modules/field/changes`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): field changes feed and config`.

### Task 6: Sync (offline handovers and scan denials)

**Files:**
- Create: `db/migrations/0049_offline_collections.sql`, `apps/api/src/modules/field/sync.service.ts`, `sync.controller.ts`
- Modify: `apps/api/src/modules/distributions/collections.service.ts`, `scan.service.ts` (denials), `review.service.ts` (show `clock_gap`, `mode`, `receipt`)
- Test: `db/offline_collections.test.ts`, `apps/api/src/modules/field/sync.e2e.test.ts`, `sync.concurrency.test.ts`

**Interfaces:**
- Migration: `collection_events.mode` allows `offline`; new columns `receipt text null check in ('signature','thumbprint','paper')`, `token_hash text null`, `phone_eligibility_id uuid null`, `clock_gap boolean not null default false`, `batch_id uuid null`. `sync_batches (id, device_id, user_id, received_at, item_count)` for idempotent batches.
- `POST /api/field/sync` (signed in, `FieldClientGuard`) returns `SyncResult`. Each item is its own transaction so one bad item never blocks the rest; the batch id is recorded once.
  - `collection`, `mode: 'offline'`: goes through `CollectionsService.record` with a new option `{ offline: true }`: a conflict with an accepted collection is **saved as a duplicate** (`duplicate = true`, `flag_duplicate` on its events) and reported as `duplicate`, so it reaches the 3b collected-twice review; the same UUID gives `replay`.
  - The fund and eligibility are decided by the server on the distribution date (3b rule). If the server's eligibility id differs from the phone's, or the wakalah does not cover the date, the events get `flag_needs_review` (3a flag queue).
  - `needs_review` also when: the device is revoked, the staff member is deactivated, the country is locked down, or call 16 applies.
  - `clock_gap` per call 9.
  - A held-trust distribution with `mode: 'offline'` is `rejected` with `held_trust_online_only`.
  - Who may send: call 10, else `rejected` with `queue_owner_only`.
  - `scan_denial`: written to `scan_log` with the phone's id as key (a repeat is ignored).
- A cash item without `receipt` is `rejected` with `receipt_required`.

- [ ] **Step 1: Write failing tests:** **sending the same batch three times creates one collection and one set of events** (spec Tests: Retries); **two phones offline send a handover for the same family: one is `accepted`, the other `duplicate`, and the collected-twice review lists the pair** (spec Tests: Duplicates); **a handover first written online whose phone then sends it again in a batch is a `replay`** (Review Focus 1); **a device time one year behind gives `clock_gap` and the event is ordered by receive time** (Review Focus 2); **a card revoked after the phone's last pull gives `needs_review`** (Review Focus 5); a phone eligibility id that differs from the server's gives `needs_review`; a revoked device's handover is `accepted` with `needs_review`; a held-trust offline handover is `rejected` with `held_trust_online_only`; a user who is neither the staff member nor a Country Manager of the country gets `queue_owner_only` with `ownerName`; one invalid item in a batch of five leaves the other four accepted; a scan denial sent twice gives one `scan_log` row.
- [ ] **Step 2: Run** `npx vitest run db/offline_collections apps/api/src/modules/field/sync`. Expected: FAIL.
- [ ] **Step 3: Implement**; remove the sync route from the stub controller.
- [ ] **Step 4: Run** them, the 3b collections and review suites and the 3a flags suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): idempotent sync of offline handovers`.

### Task 7: Signature and photo uploads, and close with missing files

**Files:**
- Create: `db/migrations/0050_collection_files.sql`, `apps/api/src/modules/field/files.service.ts`, `files.controller.ts`
- Modify: `apps/api/src/modules/distributions/allocation.service.ts` (`close`), `review.service.ts` (file links on the duplicate detail), `packages/shared/src/schemas/distributions.ts` (`CloseSchema` gains `closeWithMissingFiles?: boolean`)
- Test: `db/collection_files.test.ts`, `apps/api/src/modules/field/files.e2e.test.ts`, `apps/api/src/modules/distributions/close.e2e.test.ts`

**Interfaces:**
- `collection_files (collection_id, kind, sha256, size, content_type, s3_key, uploaded_at null, primary key (collection_id, kind))`: rows are created from a collection's `files` list when it is recorded; `uploaded_at` is set only through `app.complete_collection_file` (definer) after the S3 object's SHA-256 and size match.
- `POST /api/field/files/presign` → `{ url, expiresAt }` (5 minutes; only for a file the collection declared, else 409 `file_not_expected`); `POST /api/field/files/complete` → 200 or 409 `file_mismatch` (`kind`). S3 keys under `collections/<country>/<distribution>/<collection>/<kind>`.
- Close: while any declared file of the distribution is not uploaded, close gives 409 `files_pending` with `count`; a Country Manager can pass `closeWithMissingFiles: true` with a `reason`, and the close stores the list of missing files (shown on the distribution page).
- The duplicate detail and the household's distribution history get short-lived links to the signature PNG and the thumbprint photo (`records` permission, as 3b ruled for photos).

- [ ] **Step 1: Write failing tests:** presign for a declared signature returns a URL; for an undeclared kind 409 `file_not_expected`; complete with a body whose hash differs gives 409 `file_mismatch` and `uploaded_at` stays null; **an upload cut off and sent again from the start completes** (spec Tests: Uploads); close with one missing file gives 409 `files_pending` with `count: 1`; a Country Manager closes anyway with a reason and the missing file is listed; a case worker cannot pass `closeWithMissingFiles`; the duplicate detail shows both handovers' signature links to a `records` holder and none to someone without it.
- [ ] **Step 2: Run** `npx vitest run db/collection_files apps/api/src/modules/field/files apps/api/src/modules/distributions/close`. Expected: FAIL.
- [ ] **Step 3: Implement**; remove the last routes from the stub controller and delete it if empty.
- [ ] **Step 4: Run** them and the whole API suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): collection files and close with missing files`.

### Task 8: Web: Devices tab, close with missing files, receipts on review

**Files:**
- Create: `apps/web/src/features/users/DevicesTab.tsx`
- Modify: the user detail page in `apps/web/src/features/users/`, `apps/web/src/features/distributions/DistributionDetail.tsx` (close dialog), the collected-twice review detail in `apps/web/src/features/review/`, `packages/shared/src/i18n/{en,ar}.json`
- Test: unit tests beside each component, `apps/web/e2e/devices.spec.ts`, visual baselines for the changed screens

**Interfaces:**
- Devices tab (mockup gap: reuses the Users page table and button classes): model, platform, app version, last seen, status (Active, Revoked, Wipe ordered, Wiped); Revoke and Order wipe each ask for a reason. Shown to `users` holders and to Country Managers for staff of their countries.
- Close dialog: on 409 `files_pending`, the dialog says how many files are missing and, for a Country Manager, offers "Close anyway" with a reason; the distribution page lists the missing files after.
- Duplicate review: each handover shows its mode (Online, Offline), receipt (Signature, Thumbprint, Paper), the signature or photo when present, and a "Phone clock was off" note for `clock_gap` (the 3b NeedsReview mockup layout).

- [ ] **Step 1: Write failing tests:** the Devices tab lists a device and revoking asks for a reason and shows Revoked; a case worker does not see the tab; the close dialog shows the missing count and "Close anyway" only for a Country Manager; the review detail shows both signatures and the clock note; Arabic strings render right to left with Latin digits.
- [ ] **Step 2: Run** the web unit tests and `npx -y pnpm@9 --filter @bms/web exec playwright test e2e/devices.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**; update the visual baselines with `node scripts/visual-container.mjs` for the changed screens only and look at each new image.
- [ ] **Step 4: Run** the web unit tests, the Playwright suite, the visual check (`--check`), lint and the size check. Expected: PASS, 0 differing.
- [ ] **Step 5: Commit** `feat(web): devices, close with missing files, receipts on review`.

### Task 9: Flutter app scaffold, theme, languages and CI

**Files:**
- Create: `apps/field/` (`flutter create --org us.thirdpillar --project-name bms_field --platforms android,ios`), `apps/field/lib/main.dart`, `lib/app.dart`, `lib/theme.dart`, `lib/l10n/` (generated), `apps/field/l10n.yaml`, `apps/field/analysis_options.yaml`, `apps/field/assets/fonts/*`, `apps/field/README.md`
- Modify: `scripts/export-arb.ts` (also write to `apps/field/lib/l10n/`), `.github/workflows/ci.yml` (job `field`), root `package.json` (`field:arb`), `.gitignore`
- Test: `apps/field/test/theme_test.dart`, `apps/field/test/l10n_test.dart`

**Interfaces:**
- Android: application id `us.thirdpillar.field`, `minSdkVersion 26`, `android:allowBackup="false"`, `FLAG_SECURE` set in `MainActivity`, the redirect scheme `us.thirdpillar.field` for `flutter_appauth`.
- `AppTheme.light()` with colours from `apps/web/src/styles/tokens.css` (one Dart constant per token used) and the four font families; Arabic text uses IBM Plex Sans Arabic; numbers use Latin digits in both languages.
- `--dart-define` settings read in `lib/env.dart`: `API_BASE_URL`, `COGNITO_DOMAIN`, `COGNITO_CLIENT_ID`, `FIELD_SIGNING_PUBLIC_KEY`.
- CI job `field`: Flutter 3.47.x, `npx tsx scripts/export-arb.ts`, `flutter pub get`, `dart format --set-exit-if-changed`, `flutter analyze`, `flutter test`.
- README: how to create the Android emulator (`sdkmanager "system-images;android-35;google_apis;x86_64"`, `avdmanager create avd -n bms_pixel -k ...`), run the app against staging, and build an APK.

- [ ] **Step 1: Write failing tests:** the theme's primary colour equals the web token value; `AppLocalizations` in `ar` returns the Arabic for `common_loading` and the text direction is RTL; a key missing from either ARB fails the l10n test.
- [ ] **Step 2: Run** `cd apps/field && flutter test`. Expected: FAIL.
- [ ] **Step 3: Implement**; create the emulator locally (not committed) and run the empty app on it once.
- [ ] **Step 4: Run** `flutter analyze` and `flutter test`. Expected: PASS, no analyzer issues.
- [ ] **Step 5: Commit** `feat(field): Flutter app scaffold with theme, fonts and languages`.

### Task 10: Encrypted storage and app lock

**Files:**
- Create: `apps/field/lib/data/db.dart` (drift), `lib/data/tables.dart`, `lib/data/key_store.dart`, `lib/security/app_lock.dart`
- Test: `apps/field/test/data/db_test.dart`, `test/security/app_lock_test.dart`

**Interfaces:**
- Tables: `distributions` (header JSON, package id, manifest, `activatedAt`, `lastPulledAt`, `cursor`), `chunks` (package id, index, sha256, body), `recipients` (from chunks, indexed by id and station), `token_hashes` (hash primary key, recipient id, kind, revoked, distribution id), `people` (with thumbnail bytes), `queue` (collection or denial JSON, status `waiting|sent|rejected`, attempts, owner user id), `files` (collection id, kind, path in app storage, sha256, size, status), `session` (user id, name, token, last online contact).
- `KeyStore.databaseKey(): Future<String>`: 32 random bytes made once, kept in `flutter_secure_storage` (Android Keystore backed), never written elsewhere. `openDatabase()` opens SQLCipher with it.
- `AppLock.unlock(): Future<bool>` uses `local_auth` with device credentials allowed (PIN or biometrics); the app shows nothing behind the lock and locks again after 2 minutes in the background.

- [ ] **Step 1: Write failing tests:** the database file opened without the key fails to read (SQLCipher); the key is the same across two opens and differs after `KeyStore.reset()`; the queue keeps items across a close and reopen; `AppLock` with a failing authenticator keeps the app locked and a passing one opens it.
- [ ] **Step 2: Run** `flutter test test/data test/security`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(field): encrypted local database and app lock`.

### Task 11: Sign-in, device registration and the API client

**Files:**
- Create: `apps/field/lib/api/client.dart`, `lib/api/errors.dart`, `lib/auth/sign_in.dart`, `lib/auth/session.dart`, `lib/screens/sign_in_screen.dart`, `lib/screens/update_required_screen.dart`
- Test: `apps/field/test/api/client_test.dart`, `test/auth/session_test.dart`, `test/screens/sign_in_screen_test.dart` (goldens en and ar)

**Interfaces:**
- `ApiClient` adds `Authorization: Bearer`, `X-Device-Id`, `X-App-Version`, `Idempotency-Key` for POSTs, and maps `{ error, message, params }` to `ApiError(code, params)`; `errorText(BuildContext, ApiError)` returns the ARB text `errors_<code>` filled from params, or the generic error text, never the raw code.
- `SignIn.run()`: `flutter_appauth` with PKCE against the Cognito domain and `FieldClient`, then `POST /api/auth/exchange` with `client: 'field'` and the device id, then `POST /api/field/devices`, then `GET /api/me` and `GET /api/field/config`. Stores the session and the time of this online contact.
- Responses: 426 shows the Update required screen (the queue is still sent first, Task 16); 403 `device_revoked` and 410 `device_wipe` hand over to Task 17; 401 sends the user to sign in, keeping the queue.
- `Session.canOpenOffline(now)` implements call 13.
- The sign-in screen follows the web Login mockup's layout for a phone (mockup gap: no phone sign-in in the mockup).

- [ ] **Step 1: Write failing tests:** a 403 with `{ error: 'device_other_user', params: { ownerName } }` shows the Arabic sentence with the name, not the code; a 426 routes to Update required; the client sends all four headers; `canOpenOffline` is true 70 hours after the last online contact before the distribution's end and false at 73 hours; golden images of the sign-in screen in en and ar.
- [ ] **Step 2: Run** `flutter test test/api test/auth test/screens/sign_in_screen_test.dart`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them; then on the emulator sign in to staging once with a test account (needs Task 3 deployed by the operator; if it is not, record that in the report and continue). Expected: tests PASS.
- [ ] **Step 5: Commit** `feat(field): sign-in, device registration and API client`.

### Task 12: Distributions list and download

**Files:**
- Create: `apps/field/lib/sync/downloader.dart`, `lib/sync/manifest_verifier.dart`, `lib/sync/changes_puller.dart`, `lib/screens/distributions_screen.dart`
- Test: `apps/field/test/sync/downloader_test.dart`, `test/sync/manifest_verifier_test.dart` (reads `packages/shared/src/field-signing-vectors.json`), `test/sync/changes_puller_test.dart`, `test/screens/distributions_screen_test.dart` (goldens)

**Interfaces:**
- `Downloader.download(distributionId, {onProgress})`: requests the manifest, verifies it (`ManifestVerifier.verify(manifest, publicKey)`, same bytes as Task 4), fetches missing chunks in order, checks each SHA-256 (a mismatch is fetched again, up to 3 times, then stops with a message), stores each chunk as it arrives, and activates in one transaction only when every chunk is in, then calls `complete`. A restart resumes from the first missing chunk.
- `ChangesPuller` runs every `changesIntervalSeconds` while online and applies revoked hashes, removed recipients, collected recipients and wipe orders.
- Distributions screen (mockup gap, built from the web DistributionsList rows): today's and upcoming distributions, download state (Not downloaded, Downloading n of m, Ready, Out of date), a banner when a package is over 24 hours old, and the connection mode.

- [ ] **Step 1: Write failing tests (with a fake API):** **a download cut after chunk 7 of 10 and restarted fetches only chunks 8 to 10; a chunk with a wrong hash is fetched again; a manifest with a bad signature is discarded with the "could not be verified" message; the distribution is not usable before activation** (Review Focus 4); the signing vectors verify; a revoked hash from the changes feed marks the token revoked; a `wipe: 'distribution'` deletes that distribution's rows; golden images en and ar.
- [ ] **Step 2: Run** `flutter test test/sync test/screens/distributions_screen_test.dart`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(field): resumable signed distribution download`.

### Task 13: Scan classifier in Dart

**Files:**
- Create: `apps/field/lib/scan/classify.dart`, `lib/scan/token.dart`
- Test: `apps/field/test/scan/classify_test.dart`

**Interfaces:**
- `ScanResult classifyScan(ScanFacts facts)`, `String? decideFund(String rule, bool eligible)`, `String extractToken(String raw)` and `String hashToken(String token)` (SHA-256, lowercase hex): a line-by-line port of `packages/shared/src/scan.ts`, same names and result codes.
- `ScanFacts.fromLocal(db, distributionId, tokenHash, stationId)` loads the facts from the local tables.

- [ ] **Step 1: Write the failing test:** read `packages/shared/src/scan-vectors.json` and assert every vector's expected result; `hashToken('tp1.abc')` equals the SHA-256 hex the API computes for the same string (fixed value in the test); `extractToken` matches the TypeScript cases in `scan.test.ts`.
- [ ] **Step 2: Run** `flutter test test/scan`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it. Expected: PASS, every vector.
- [ ] **Step 5: Commit** `feat(field): scan classifier ported to Dart`.

### Task 14: Scan screen and family lookup (ScanDistribution, ProfileMobile mockups)

**Files:**
- Create: `apps/field/lib/screens/scan_screen.dart`, `lib/screens/scan_result_card.dart`, `lib/screens/family_screen.dart`, `lib/screens/lookup_screen.dart`, `lib/widgets/mode_banner.dart`
- Test: `apps/field/test/screens/scan_screen_test.dart`, `family_screen_test.dart`, `lookup_screen_test.dart` (goldens en and ar)

**Interfaces:**
- The scan screen follows `ScanDistribution.dc.html`: camera (`mobile_scanner`), a typed-token field, the station picker, and the result card for each code: On the list, At another station (reason required, as on the web), Not on the list, Already collected (with time, station and staff when known), Revoked or lost ID, Not valid for this distribution, Not eligible for this fund. The mode banner shows Online or Offline at all times.
- Online, the scan calls `POST /api/distributions/:id/scan`; with no answer within `onlineTimeoutMs`, or offline, it uses the local classifier. Every blocked result queues a `scan_denial`.
- The family screen follows `ProfileMobile.dc.html`: the photo of the person collecting, which must be viewed before Confirm is enabled, and for zakat-funded aid the "may receive" list.
- Lookup: search downloaded recipients by name (Arabic or Latin), household reference or station, offline. From a found family, staff can hand over without a card (`method: 'manual'`, same photo check and receipt), as on the web.
- Marks: Absent and Denied (with the 3b deny reasons) go through the existing `POST /api/distributions/:id/marks` and work online only; offline the buttons say why (`mark_online_only`: "Marking needs a connection. Nothing is handed over, so you can mark this family later.").

- [ ] **Step 1: Write failing tests:** each result code shows its sentence in en and ar; **a token marked revoked locally shows "Revoked or lost ID"** (Review Focus 5); Confirm stays disabled until the photo is opened; at another station Confirm needs a reason; with the fake API slower than the timeout, the result comes from the local classifier and the banner says Offline; lookup finds "Abu Hasan" typed in Arabic and Latin; a family found by lookup can be handed over with `method: 'manual'`; offline, Denied shows the `mark_online_only` sentence; golden images en and ar for On the list, Already collected and the family screen.
- [ ] **Step 2: Run** `flutter test test/screens/scan_screen_test.dart test/screens/family_screen_test.dart test/screens/lookup_screen_test.dart`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(field): scan screen, family check and offline lookup`.

### Task 15: Confirm a handover with a receipt (SignatureFlow mockup)

**Files:**
- Create: `apps/field/lib/screens/receipt_screen.dart`, `lib/widgets/signature_pad.dart`, `lib/handover/confirm.dart`
- Test: `apps/field/test/handover/confirm_test.dart`, `test/screens/receipt_screen_test.dart` (goldens)

**Interfaces:**
- The receipt screen follows `SignatureFlow.dc.html`: Signature (a pad that saves PNG plus strokes JSON), Thumbprint (camera photo, resized per call 8), or Signed on paper sheet. Files are written only to the app's private storage.
- `Confirm.run(recipient, station, receipt)`: makes the UUID, then online posts `POST /api/distributions/:id/collections` with `mode: 'online'`; with no answer within `onlineTimeoutMs`, or offline, saves the handover to the queue with `mode: 'offline'` and marks the recipient collected locally. A held-trust distribution never falls back (call 2): it shows the message and keeps the screen. A 409 `already_collected` online shows the time, station and staff, and nothing is handed over.
- Each confirm queues its files (Task 16) and records the local `collectedAt`.

- [ ] **Step 1: Write failing tests:** online success marks collected and queues only the files; **a fake API that answers after the timeout leaves one queued offline handover with the same UUID that it already sent online** (Review Focus 1); a held-trust distribution with no connection shows the held-zakat message and queues nothing; cash without a receipt cannot be confirmed; a 409 `already_collected` shows the Arabic sentence with the staff name; the signature PNG and strokes are written to private storage; golden images en and ar.
- [ ] **Step 2: Run** `flutter test test/handover test/screens/receipt_screen_test.dart`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(field): confirm handovers online or offline with a receipt`.

### Task 16: The queue: sending handovers and files

**Files:**
- Create: `apps/field/lib/sync/queue_sender.dart`, `lib/sync/file_uploader.dart`, `lib/screens/queue_screen.dart`
- Test: `apps/field/test/sync/queue_sender_test.dart`, `test/sync/file_uploader_test.dart`, `test/screens/queue_screen_test.dart`

**Interfaces:**
- `QueueSender.flush()`: while online, sends waiting items in batches of up to 100 (`POST /api/field/sync`, a new `batchId` per batch, the same `batchId` when a batch is retried), applies each item's status, and backs off (5 s, 15 s, 60 s, then every 5 minutes) on network errors. It runs after every confirm, on regaining a connection, after sign-in, and before sign-out or an update.
- `FileUploader.flush()`: for each file whose handover was accepted or replayed: presign, PUT, complete; a cut-off PUT is sent again from the start; a `file_mismatch` recomputes the hash once and then reports.
- Queue owner (call 10): items carry the user who made them. When someone else is signed in, the queue screen says "N handovers by <name> are waiting. <name> or a Country Manager of <country> must sign in to send them." and does not send them, unless the signed-in user is that country's Country Manager.
- The queue screen lists waiting, sent and rejected items with the rejection reason in words.

- [ ] **Step 1: Write failing tests (fake API):** a batch that fails with a network error is resent with the same `batchId`; a `duplicate` result shows on the queue screen as "Collected twice: sent for review"; a `rejected` item with `held_trust_online_only` shows that sentence; an upload cut off midway completes on the next flush; **another user signed in sees the waiting message naming the owner and nothing is sent; a Country Manager of that country sends them** (Review Focus 3); 250 waiting items go in three batches.
- [ ] **Step 2: Run** `flutter test test/sync/queue_sender_test.dart test/sync/file_uploader_test.dart test/screens/queue_screen_test.dart`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(field): batched sync of handovers and files`.

### Task 17: Wipes, revocation and the update gate

**Files:**
- Create: `apps/field/lib/security/wiper.dart`
- Modify: `lib/api/client.dart`, `lib/sync/changes_puller.dart`, `lib/auth/session.dart`
- Test: `apps/field/test/security/wiper_test.dart`

**Interfaces:**
- `Wiper.distribution(id)`, `Wiper.all({reason})`: delete rows, the distribution's files in private storage, and for `all` the database key (`KeyStore.reset()`) and the session; then `POST /api/field/devices/wiped` when online.
- Triggers (call 17): a closed and fully synced distribution; 14 days after a distribution's date by the phone's clock, and by the server's date on the next contact; sign-out or deactivation after the queue is empty (sign-out with waiting items asks first and offers to send them); `device_revoked` and `device_wipe` after one last flush; a lockdown `wipe: 'distribution'`.
- Update gate: on 426, flush the queue and files, then show Update required.

- [ ] **Step 1: Write failing tests:** a distribution dated 15 days ago is wiped at start even with waiting items, and the items are reported as lost on the queue screen before wiping only if they cannot be sent; **with the phone's clock set a year back, the next contact's server date still wipes a 15-day-old distribution** (Review Focus 2); `device_revoked` sends the queue then wipes all and the database key is gone; sign-out with 3 waiting items asks and sends them; 426 sends the queue before showing Update required.
- [ ] **Step 2: Run** `flutter test test/security`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them and the whole app suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(field): wipes, revocation and update gate`.

### Task 18: Journey tests, docs, staging runbook

**Files:**
- Create: `apps/api/src/modules/field/field-journey.e2e.test.ts`, `apps/field/integration_test/handover_test.dart`, `docs/plans/2026-12-15-phase-3c-rulings.md`, `docs/plans/2026-12-15-phase-3c-arabic-review.md`, `scripts/staging-smoke-3c.ts`
- Modify: `docs/runbooks/first-deploy.md`, `docs/plans/2026-12-08-bms-implementation-roadmap.md`

**Interfaces:**
- API journey: register a device, download a package, two phones go offline and hand over to the same family, one phone loses its connection mid-distribution and continues offline, both sync; one accepted collection, one duplicate in review, files uploaded, close succeeds. **Online race through the field client:** two phones online confirm the same family at the same moment and get exactly one acceptance (spec Tests: Online race).
- Integration test on the Android emulator against a fake API served from inside the test (a Dart `HttpServer` that replays responses recorded from the API journey test, with a test signing key): skip Cognito by injecting a session, download, scan a token typed in, confirm with a signature, go offline, confirm another, come back online, and see both sent. The real API gets no test sign-in path.
- Rulings file: every call above with what it costs if wrong, mockup gaps, and "Needs the user's decision". Arabic review file: every new key with its en and ar text. Roadmap: 3c row and a 3d row. Smoke script: like `staging-smoke-3b.ts` (refuses unless `APP_ENV=staging` and the host is `app.thirdpillar.us`), registers a test device, downloads one package, checks its signature and sends one sync batch with a test handover for a `smoke-3c` distribution.

- [ ] **Step 1: Write the journey tests.**
- [ ] **Step 2: Run** `npx vitest run apps/api/src/modules/field/field-journey` and, on the emulator, `flutter test integration_test`. Expected: PASS.
- [ ] **Step 3: Write** the docs, the script and the runbook section.
- [ ] **Step 4: Run** everything: `npx tsc -b`, `npx -y pnpm@9 lint`, the API and db suites, web unit, Playwright, the visual check, the size check, `flutter analyze`, `flutter test`. Expected: PASS, 0 differing.
- [ ] **Step 5: Commit** `docs: Phase 3c journey, rulings, runbook and staging smoke`.
