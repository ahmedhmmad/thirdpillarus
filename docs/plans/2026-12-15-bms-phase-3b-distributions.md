# BMS Phase 3b: Distributions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff create distributions at saved locations, fund them from partner budgets, issue and print family cards and distribution tokens, scan or mark each family online, attach signed sheets, and close with a stored partner allocation. A second collection by the same family goes to the Country Manager's "collected twice" review.

**Architecture:** One new API module, **distributions** (locations, partners, distributions, tokens, scan, collections, sheets, allocation, review). Every handover is one `withTx` transaction in `CollectionService` that writes the `collection_event`, the `assistance_event` (and the held-zakat journal for `held_trust`) through a new internal `AssistanceService.recordFromDistribution`, the recipient status, the counters and the audit row. The database enforces what a service bug could break: one accepted collection per recipient (partial unique index), no UPDATE or DELETE on collections, scans and allocations, tokens stored only as hashes. Online scanning is built as the contract 3c reuses: a pure `classifyScan` over a `ScanFacts` snapshot (the same data a phone downloads) with golden vectors, and collections keyed by a client-made UUID so a repeat is harmless.

**Tech Stack:** As in Phases 1 to 3a. `qrcode` (already in `apps/web`) draws the cards; `html5-qrcode` is **not** added: the scan screen uses the browser's `BarcodeDetector` with a typed-token fallback. No new AWS resources and no worker job.

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md`: §3 (roles, separation of duties), §4 (Distributions and Identity tables), §5 (Fund and in-kind aid, Partner funding on a distribution, Transactions), §6 (Scanning, Connection modes, When a family collects twice, Signatures), §9 (access, audit). Roadmap: `docs/plans/2026-12-08-bms-implementation-roadmap.md`. Rulings: `docs/plans/2026-12-14-phase-3a-rulings.md` (R6 to R37 are relied on below). Scope carried from 3a: `docs/plans/2026-12-13-bms-phase-3a-money.md` calls 1, 2 and 12. Styling: `docs/plans/2026-12-12-bms-ui-styling.md`. Mockup: `Third Pillar – Beneficiary Management System-project/`: DistributionsList, NewDistribution, EditDistribution, Distributions, ScanDistribution, PrintSheet, Partners, Locations, IDCard, LogAssistance (From a distribution), NeedsReview.

**Phase 3 is split into three plans** (3a Money is merged to main; 3b is this plan; 3c Field app is written once 3b is merged). **Out of scope:** WhatsApp, SMS and email sending, and the public digital ID pages `DigitalID` and `DigitalIDEgypt` (Phase 4); the Flutter offline field app, hub mode, on-screen signature capture and offline sync (3c); `HomeMatches` and rule-based family suggestions (Phase 5).

## Global Constraints
- Every Phase 1, 2 and 3a global constraint still applies: RLS form, `attach_audit`, `@Permission` on every route, en and ar keys for every string, keyset lists (50 by default, 200 at most; no `COUNT(*)` per request), logical CSS, `ar-u-nu-latn`, bundle budget, at most 2 API calls per screen, UTC `timestamptz`, amounts as strings through `Money`, `@Idempotent()` plus `Idempotency-Key` on money-creating requests.
- **Every screen matches its mockup file** (named in its task) in en LTR and ar RTL at 1440 and 360 px, with a visual spec using `forEachLook`. Anything the mockup does not show is listed in Calls as a mockup gap and reuses existing classes and tokens only.
- **Every refusal says why and what or who is needed**, in the user's language. The API returns `{ error: <code>, message: <English>, params: {...} }`; the web shows the en or ar text keyed `errors.<code>`, filled from `params` (for example `missingPermission`, `needsRole`, `previousAt`, `stationName`). Task 1 adds a test that every code in `distributions.errors.ts` has an en and an ar key with all its params.
- **Neutral wording for beneficiaries** in code, en and ar copy, and printed sheets: names, "they", "the family", "the person"; never "her", "his", "mother" or "orphan" as a column heading. Beneficiary data is used as the record gives it.
- Migrations continue at `db/migrations/0036_*.sql`, append-only, each with a test in `db/`.
- No UPDATE, DELETE or TRUNCATE for `app_api` on `collection_events`, `collection_reversals`, `scan_log`, `distribution_allocations`, `duplicate_decisions`. Rows that legitimately change (`distributions`, `distribution_recipients`, `signed_sheets.removed_at`) are audited.
- **Tokens:** 32 random bytes, base64url, prefix `tp1.`. Only the **SHA-256 hash** is stored (server) and shown to phones (3c). The plaintext exists only in the response that issues it; it is never logged, never in a URL or query string (scans POST it in the body), and never in the audit log.
- **One accepted collection per recipient** per distribution: partial unique index on `collection_events (recipient_id) where not duplicate and not reversed`. A collection is keyed by a UUID made by the caller; repeating it returns the first result.
- **Fund rule** (Zakat & Sadaqah, Zakat only, Sadaqah only) is decided **per recipient when the collection is recorded**, from eligibility on the distribution date. Zakat only blocks an ineligible recipient ("Not eligible for this fund"), online. `held_trust` events never take part in partner allocation.
- Allocation never changes an event's fund. It runs once at close, in server receive order, whole families only. Close is blocked while any event of the distribution is flagged `pending_rate`.
- Locked permissions stay: Finance only for ledger; approving a reversal is `approve_overrides`; nobody approves a reversal of an entry they created. Overrides at the table create an exception for the Country Manager.
- Staff emails and notifications never contain beneficiary names, amounts or zakat status.
- **Test data only on staging.** Tests build their own fixtures in the test database; no migration or seed inserts sample families, locations, partners or distributions, and the Task 17 staging smoke script refuses to run against any other environment.
- No merge, push or deploy without the user's approval.

## Calls made in this plan (overturn any)
1. **Double collection (USER DECISION 2026-12-15, supersedes the scholars block):** a double collection is recorded and goes to Needs review; nothing waits on a ruling. A Country Manager other than the one who made the override picks one outcome: `keep_as_recorded` (clears the `duplicate` flag through the 3a resolve path), `move_to_sadaqah` (a 3a reversal of each zakat event of the duplicate, approved by another Country Manager through the 3a request flow, plus a new sadaqah event for the same amount and items; a duplicate already funded as sadaqah is kept as is), or `reverse` (a 3a reversal; the aid is recorded as recovered and is not counted). The reason is a separate field: `staff_error | fraud | other` (note required for `other`; reason optional for `keep_as_recorded`). `fraud` also sets `households.flagged_fraud_at`. There is no `ruling_pending` state.
2. **Recipient unit is set per distribution: `household` or `person`.** Orphan stipends and other per-child aid ("0 of 88 children") use `person`; the aid is then "for" that child and collected by the guardian (`collected_by_person_id`), and the fund follows that child's own determination, as the mockup says. For `household`, the aid is "for" the head of household (their determination already follows the 3a children rule). Cost if wrong: a distribution creator picks the other unit.
3. **Held-trust distributions are built** (design §3: spends at a distribution are posted on the distribution's authority). The mockup has no control, so a "Pay from each family's held zakat" checkbox appears only when Fund source is "Zakat only" (mockup gap). Such a distribution has an assigned-staff list (`distribution_staff`); only assigned staff or a Country Manager can record collections. Recipients need a covering wakalah and enough held balance, checked at add time and again at collection (409 `insufficient_balance` as in 3a). A **duplicate override on a held-trust distribution is refused** (`held_duplicate_blocked`: Finance records a spend on the ledger page), so no held journal is ever "held until a decision" in 3b; that case arrives with offline events in 3c. In-kind items are allowed, as in 3a call 8.
4. **A distribution has 1 to 6 items** (the mockup's multi-select types), one row per aid kind with its own amount (the mockup shows one amount; with two or more kinds the form shows one amount row per kind: mockup gap). One currency per distribution. Each collection writes one assistance event per item. Kind mapping (shared `AID_KIND_MAP`): Cash → `monthly_cash`/`cash`; Food Parcels → `food_parcel`/`in_kind`; Blankets → `winter_kit`/`in_kind`; Clothing Vouchers → `other` ("clothing voucher")/`voucher`; Hygiene Kits → `other` ("hygiene kit")/`in_kind`; Other Aid → `other` (typed)/`in_kind`. Cost: reports see clothing and hygiene under `other` until a type is added by migration.
5. **Status:** stored `pending | scheduled | closed | cancelled`. "Live" is derived: scheduled and today (country time zone) between the date and the late-collection date. Collections are accepted only when scheduled, on or after the date (409 `not_started`, with the date) and up to `late_until` (or the date), and are marked `late` after the date. The mockup's "Completed" is the Close action. Event date and rate date for every collection is the **distribution date** (spec: eligibility on the distribution date). Cost: a late handover shows the distribution's date; `created_at` keeps the real time.
6. **Reference codes** `DST-<country code>-<4 digits>` from a per-country counter, same pattern as `app.next_ref_code`.
7. **Partners are organization-wide rows** (`country_id` null, readable by holders of `partners` or `distributions` in any country, like global rates), new permission **`partners`** for System Admin and Country Manager (not locked). `program_partners` (M:N) is the mockup's "Funded by"; a distribution may only be funded by partners linked to its program. Budgets belong to the distribution (`distribution_funding`, in the distribution's currency), edited by `distributions` holders until close. Third Pillar is an implicit last funder that covers the rest.
8. **Allocation rule:** groups are whole households (all events of one household), ordered by the first `received_at`; funders in `position` order, Third Pillar last. A **zakat budget covers a group only if all its events are zakat**; a **sadaqah budget covers any group** (sadaqah may go to anyone). A group that does not fit the remaining budget goes to the next funder. Needs scholar confirmation but does not block (one function, `allocate`). Allocations are stored once per `run_no`; reopening bumps `run_no` and the next close recomputes, nothing is deleted.
9. **Stations:** every distribution gets one default station. More are added on the distribution page (mockup gap) and recipients assigned to them. Collecting a recipient at another station needs a reason (`otherStationReason`).
10. **QR content is the raw token** (`tp1.…`), not a URL, so printed cards do not depend on a domain that is not registered yet; `extractToken` also accepts a URL whose last path segment is a token, for Phase 4 links. Cost: a family scanning their own card with a phone camera sees plain text.
11. **Plaintext tokens are shown once:** bulk "Issue distribution tokens" returns them in the response and the web prints from memory. Reissuing for a household revokes only that household's earlier token of the same kind and (for distribution tokens) the same distribution. A distribution token is valid only while its distribution is `pending` or `scheduled`; closing expires it without touching rows.
12. **Online scanning contract for 3c:** `classifyScan(facts: ScanFacts): ScanResult` in `packages/shared`, `scan-vectors.json` golden vectors that the Dart port must pass, `POST /api/distributions/:id/collections` with a client UUID and `mode: 'online'` (3c adds `hub` and `offline`), and `ScanFacts` carries only what a phone downloads (token hashes, recipient rows, determination and eligibility id). The 3-second timeout fallback is a 3c concern.
13. **Identity check:** the scan and manual flows send `identityChecked: true` after the staff member confirms the person matches the record (the mockup's "Check this photo…"); the API refuses without it (422 `identity_not_checked`). Photos are shown where the record has one.
14. **Manual marking** (Distributions page, and "No phone or lost ID? Search manually") uses the same collection endpoint with `method: 'manual'`. Denied needs a reason; Not present does not. **Undo** of Denied or Not present is immediate; **Undo of Received is a reversal request through the 3a flow** (reason, Country Manager approval, `own_entry` rule), because 3a allows no edits. Mockup deviation. The reversal also writes a `collection_reversals` row so the recipient can be collected again.
15. **Overrides:** a Case Worker may add a family that is not on the list ("Override: add to distribution", reason list from the mockup); it creates a recipient with `via = 'override'` and a Needs review item for the Country Manager plus an in-app notification with no names. Collecting a second time ("Already collected" → "Override (needs country lead)") is offered only to holders of `approve_overrides`; it saves a duplicate collection (`duplicate = true`), writes the assistance event with the `duplicate` flag (money handed over is always recorded), sets `households.collected_twice`, and opens the "collected twice" review.
16. **"From a distribution" mode of Log assistance** (3a call 2) lists distributions of the country where the person's household is a waiting recipient and calls the same collection endpoint with `method: 'manual'`; program, type, amount and date are "Set by the distribution". Anyone else is told to add the family on the distribution page.
17. **Closing** is allowed without a signed sheet, and then sets `closed_without_sheet` (the mockup's alert, shown in list, detail and Needs review until a sheet is attached); the dashboard alert itself is Phase 4. Reopening needs `approve_overrides` and a reason, expires nothing, and recomputes allocation at the next close.
18. **Printing is the browser's print** of an A4 HTML sheet (no server PDF; PDF export is Phase 4). The sheet is Arabic as in the mockup. Its person columns are neutral (guardian name and beneficiary name, not "mother" and "orphan"). Each print writes an audit row (`sheet_printed`) because the sheet lists phone numbers.
19. **Signed sheets** reuse the Phase 2 presigned upload with a seeded document type `signed_sheet` (new area `distribution`). Several sheets per distribution; Remove sets `removed_at` and keeps the file and the audit trail.
20. **No rule-based family suggestions** (the mockup's "Suggested by program rule" needs tags, Phase 5): families are added by search, one at a time or by pasting reference codes, and the Add-suggested block is not rendered. Mockup gap.
21. **Locations:** no delete. Deactivating hides a location from new distributions and keeps it on old ones. The map link must be `https` on `google.com/maps`, `maps.google.*`, `maps.app.goo.gl` or `goo.gl/maps` (the mockup's check, enforced by the API too).
22. **Collected-twice review in 3b covers pool events** with the three outcomes of call 1; each decision writes one decision row.

## Review Focus
1. **Two staff confirm the same family at the same moment:** exactly one collection and one set of events; the other gets 409 `already_collected` showing the time, station and staff name. Test in Task 6.
2. **Eligibility changes between building the list and the day:** a listed family that is `not_eligible_nisab` on the distribution date is blocked under Zakat only ("Not eligible for this fund") and written to `scan_log`; under Zakat & Sadaqah it receives sadaqah and the event stores no `eligibility_id`. Tests in Tasks 4 and 6.
3. **A lost, reissued or foreign card:** a revoked family token says "Revoked or lost ID"; a token of another distribution, or of a closed one, says "Not valid for this distribution"; an unknown string never reveals whether a household exists. Test in Task 7.
4. **Close edge cases:** a household whose events together exceed a partner's remaining budget moves whole to the next funder; budgets larger than the total show unspent; closing twice (double click) stores one allocation; a pending-rate event blocks close with a message naming the count. Test in Task 9.
5. **A 500-family A4 sheet in Arabic:** the header row repeats on every page, no row splits across pages, names with Latin and Arabic mixed stay in order, and nothing is clipped. Test in Task 14.

---

### Task 1: Phase 3b contracts (Zod schemas, permission, scan classifier, OpenAPI stubs)

**Files:**
- Create: `packages/shared/src/schemas/distributions.ts`, `packages/shared/src/scan.ts`, `packages/shared/src/scan-vectors.json`, `apps/api/src/modules/distributions/distributions.stubs.controller.ts` (temporary, deleted in Task 10), `distributions.errors.ts`
- Modify: `packages/shared/src/schemas/index.ts`, `schemas/documents.ts` (area `distribution`), `permissions.ts`, `i18n/en.json`, `ar.json`
- Test: `packages/shared/src/schemas/distributions.test.ts`, `scan.test.ts`, `permissions.test.ts` (extend), `apps/api/src/modules/distributions/errors.i18n.test.ts`

**Interfaces:**
- Produces enums: `DISTRIBUTION_STATUSES = ['pending','scheduled','closed','cancelled']`, `FUND_RULES = ['zakat_and_sadaqah','zakat_only','sadaqah_only']`, `RECIPIENT_UNITS = ['household','person']`, `RECIPIENT_STATUSES = ['waiting','collected','denied','absent','removed']`, `RECIPIENT_VIA = ['listed','override']`, `AID_KINDS = ['cash','food_parcel','clothing_voucher','hygiene_kit','blankets','other_aid']`, `AID_KIND_MAP` (call 4), `TOKEN_KINDS = ['family','distribution']`, `SCAN_RESULTS = ['on_list','on_list_other_station','not_on_list','already_collected','revoked','not_valid_for_distribution','not_eligible_for_fund','unknown_token']`, `DUPLICATE_DECISIONS = ['justified','staff_error','fraud']`, `OVERRIDE_REASONS`, `DENY_REASONS` (lists from the ScanDistribution mockup), `PARTNER_TYPES`, `PARTNER_DOC_TYPES`.
- Schemas: `LocationSchema { name, address, directions?, mapUrl }` (map host rule, call 21); `PartnerSchema { name, type, registrationId?, country, address, mediaUrl?, contactName, contactEmail, contactPhone }`; `ProgramPartnersSchema { partnerIds: uuid[] }`; `CreateDistributionSchema { programId, title, status: 'pending'|'scheduled', date, startTime?, endTime?, lateUntil?, locationId, fundRule, fundingSource: 'pool'|'held_trust', unit, currency, items: { kind, money: MoneySchema, item?, quantity? }[] (1..6, unique kinds), disclaimerEn, disclaimerAr, staffIds?: uuid[] }` (refinements: `held_trust` needs `fundRule = 'zakat_only'`; `lateUntil >= date`; `other_aid` needs `item`); `AddRecipientsSchema { ids: uuid[] (1..200) }`; `FundingSchema { rows: { partnerId, budget: MoneySchema, fund: 'zakat'|'sadaqah' }[] }`; `CollectionInputSchema { id: uuid, recipientId, stationId?, method: 'scan'|'manual', mode: z.literal('online'), deviceTime, collectedByPersonId, identityChecked: z.literal(true), otherStationReason? }`; `MarkInputSchema { recipientId, status: 'denied'|'absent', reason? }` (reason required for `denied`); `OverrideAddSchema { householdId, personId?, reason, note?, markReceived }`; `ScanRequestSchema { token, stationId? }`; `CloseSchema { reason? }`; `ReopenSchema { reason (min 10) }`; `DuplicateDecisionSchema { decision, note (min 5) }`.
- `scan.ts`: `type ScanFacts = { tokenHash: string; tokenKind?: TokenKind; tokenRevoked?: boolean; tokenDistributionId?: string; distribution: { id; status; unit }; recipient?: { id; stationId; status; fundRule; eligibleForFund: boolean }; scannedStationId?: string }`; `type ScanResult = { result: ScanResultCode; recipientId?: string }`; `classifyScan(facts): ScanResult`; `extractToken(raw: string): string`; `decideFund(rule: FundRule, eligible: boolean): 'zakat' | 'sadaqah' | null` (null = blocked).
- `PERMISSIONS` gains `partners`; `ROLE_PERMISSIONS.system_admin` and `.country_manager` gain it (not locked).
- The stub controller returns 501 for every route of Tasks 2 to 10 with the real `@Permission` and body schema; regenerate `openapi.json` and `apps/web/src/api/schema.ts`.

- [ ] **Step 1: Write failing tests:** `CreateDistributionSchema` rejects `held_trust` with `fundRule: 'zakat_and_sadaqah'`, two items of the same kind, and `lateUntil` before `date`; accepts one `cash` item `{amount:'100.00',currency:'ILS'}`; `LocationSchema` rejects `https://evil.example/maps` and accepts `https://maps.app.goo.gl/abc123`; `MarkInputSchema` rejects `denied` without `reason`; `CollectionInputSchema` rejects `identityChecked: false`; `decideFund('zakat_only', false)` is `null`, `decideFund('zakat_and_sadaqah', false)` is `'sadaqah'`, `decideFund('sadaqah_only', true)` is `'sadaqah'`; `extractToken('https://x.example/id/tp1.abc')` is `'tp1.abc'`; `classifyScan` passes every case in `scan-vectors.json` (written now: one per `SCAN_RESULTS` code, including a family token on another station and a distribution token of another distribution); `case_worker` and `finance` do not hold `partners`; the error-code test finds an en and an ar key, with every param, for each code in `distributions.errors.ts` (the codes named in Tasks 2 to 10 are listed there now).
- [ ] **Step 2: Run** `npx vitest run packages/shared apps/api/src/modules/distributions`. Expected: FAIL.
- [ ] **Step 3: Implement** the schemas, `scan.ts`, the vectors, the permission, the document area, the error list with en and ar text, and the stub controller; regenerate OpenAPI and web types.
- [ ] **Step 4: Run** the same command and the guard-all-routes test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): Phase 3b distribution contracts and scan classifier`.

### Task 2: Locations, partners and program funders

**Files:**
- Create: `db/migrations/0036_locations_partners.sql`, `apps/api/src/modules/distributions/locations.service.ts`, `locations.controller.ts`, `partners.service.ts`, `partners.controller.ts`, `distributions.module.ts`; modify `app.module.ts`
- Test: `db/locations-partners.test.ts`, `apps/api/src/modules/distributions/locations.e2e.test.ts`, `partners.e2e.test.ts`

**Interfaces:**
- Produces tables: `locations (id, country_id, name, address, directions, map_url, active, created_by, created_at)`; `partners (id, country_id null, name, type, registration_id, country, address, media_url, contact_name, contact_email, contact_phone, status 'draft'|'active', created_by)`; `partner_documents (id, partner_id, doc_type, document_id, signed_on, state 'active'|'previous', created_by)`; `program_partners (program_id, partner_id, unique)`. RLS `country_scope` on locations; partners and documents readable by holders in any country, writable via the API check on `partners`. Document type `partner_legal` seeded (area `general`). `app_api` select, insert, update on locations and partners; insert and select on documents (the previous/active flip is a definer function `app.activate_partner_document`).
- Routes: `GET/POST /api/locations`, `PATCH /api/locations/:id` (`locations`; list also readable with `distributions`; `?q=`; the list returns `usedBy` computed with one grouped query once distributions exist, `0` until Task 3); `GET/POST /api/partners`, `GET/PATCH /api/partners/:id`, `POST /api/partners/:id/documents` (`partners`; reads also `distributions`); `PUT /api/programs/:id/partners` (`programs`, replaces the set); `GET /api/partners/:id/snapshot` returns `{ programs[], distributions[], families, people, usdTotal }` (empty until Task 9 supplies allocations, then real).
- Error codes: `map_url_invalid`, `location_inactive`, `partner_incomplete` (names the missing fields), `partner_document_type`.

- [ ] **Step 1: Write failing tests:** a Country Manager saves a location with `https://maps.google.com/?q=30.0444,31.2357`; `https://evil.example/maps` gives 422 `map_url_invalid` with the allowed hosts in `params`; a GZ user cannot see a WB location; deactivated locations are absent from `GET /api/locations?active=true`; a Case Worker gets 403 on `POST /api/locations` with `missingPermission: 'locations'`; a partner without contact email gives 422 `partner_incomplete` naming `contactEmail`; uploading a second MOU makes the new one `active` and the first `previous` in one call; a System Admin links a partner to a program and a Case Worker cannot; a partner row is readable from both countries; RLS and audit are attached (migrations test lists the new tables).
- [ ] **Step 2: Run** `npx vitest run db/locations-partners apps/api/src/modules/distributions`. Expected: FAIL.
- [ ] **Step 3: Implement** the migration, services and controllers; remove their routes from the stub controller.
- [ ] **Step 4: Run** them, the migrations test and the guard-all-routes test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): locations, partners and program funders`.

### Task 3: Distributions schema

**Files:**
- Create: `db/migrations/0037_distributions.sql`
- Test: `db/distributions.test.ts`

**Interfaces:**
- Produces:
  - `distributions (id, country_id, ref_code text unique, program_id, title, status check in DISTRIBUTION_STATUSES default 'pending', date, start_time, end_time, late_until, location_id, fund_rule, funding_source check ('pool','held_trust') with held_trust requiring zakat_only, unit, currency char(3) references currencies, disclaimer_en, disclaimer_ar, recipients_total int, recipients_collected int, allocation_run int default 1, closed_at, closed_by, closed_without_sheet bool default false, reopened_at, created_by, created_at)`; checks `late_until >= date`; counters never negative.
  - `distribution_items (id, distribution_id, kind, amount_minor bigint > 0, item, quantity)` unique `(distribution_id, kind)`; `distribution_stations (id, distribution_id, name, position)` unique `(distribution_id, position)`; `distribution_recipients (id, country_id, distribution_id, household_id, person_id null, station_id, via, status, denied_reason, added_by, added_at)` with unique `(distribution_id, household_id, person_id) nulls not distinct`, and a check that `person_id` is set exactly when the distribution's unit is `person` (enforced by an insert trigger); `distribution_staff (distribution_id, user_id)`; `distribution_funding (id, distribution_id, partner_id null, budget_minor bigint null, fund 'zakat'|'sadaqah', position)` with `partner_id is null` allowed once per distribution (Third Pillar, `budget_minor` null, `position` 1000).
  - `app.next_distribution_ref(p_country uuid) returns text` (call 6), `distribution_ref_counters` (no grants).
  - `assistance_events` gains `distribution_id uuid null` and `collection_id uuid null unique`; the 3a insert guard is replaced so `source = 'distribution'` requires both and the other sources forbid them.
  - Triggers: a default station and the Third Pillar funding row are created on insert; recipients cannot be added when status is `closed` or `cancelled`; items and unit cannot change once a recipient exists or after `scheduled` (an update trigger).
  - RLS `country_scope`, `attach_audit` on all; `app_api` select, insert, update on distributions, recipients and funding; insert, select on items and stations; no delete anywhere (removing a waiting recipient sets `status = 'removed'`: add `'removed'` to `RECIPIENT_STATUSES` here and in Task 1's enum).

- [ ] **Step 1: Write failing tests:** `held_trust` with `fund_rule = 'zakat_and_sadaqah'` fails; two recipients for one household in a `household` distribution fail; a `person` distribution rejects a recipient without `person_id`; inserting a distribution creates exactly one station and one Third Pillar funding row; the ref code is `DST-GZ-0001` then `DST-GZ-0002` and never repeats under two concurrent inserts; adding a recipient to a closed distribution fails; changing `unit` after a recipient exists fails; a GZ user cannot see a WB distribution; `app_api` cannot delete; the migrations test lists RLS and audit on every new table.
- [ ] **Step 2: Run** `npx vitest run db/distributions`. Expected: FAIL.
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: Run** it and `npx vitest run db/migrations`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): distributions, recipients, stations and funding`.

### Task 4: Distributions API (create, edit, recipients, funding, lists)

**Files:**
- Create: `apps/api/src/modules/distributions/distributions.service.ts`, `distributions.controller.ts`, `recipients.service.ts`
- Test: `apps/api/src/modules/distributions/distributions.e2e.test.ts`, `recipients.e2e.test.ts`

**Interfaces:**
- Consumes: Task 1 schemas, Task 2 locations and partners, 3a `checkEvent` data loaders for eligibility and wakalah.
- Produces:
  ```ts
  class DistributionsService {
    create(ctx, input: CreateDistributionInput): Promise<DistributionView>;
    update(ctx, id, input: Partial<CreateDistributionInput>): Promise<DistributionView>;   // refused after close
    list(ctx, q: { status?; q?; cursor? }): Promise<Page<DistributionRow>>;                  // keyset (date desc, id)
    get(ctx, id): Promise<DistributionView>;                                                 // items, stations, funding, counters, derived `live`
    setFunding(ctx, id, input: FundingInput): Promise<FundingView[]>;
    addStation(ctx, id, name): Promise<StationView>;
  }
  class RecipientsService {
    add(ctx, distributionId, ids: string[]): Promise<{ added: number; refused: { id: string; error: string; params: object }[] }>;
    remove(ctx, distributionId, recipientId): Promise<void>;                                 // waiting only
    list(ctx, distributionId, q: { status?; stationId?; q?; cursor? }): Promise<Page<RecipientRow>>;
    assignStation(ctx, distributionId, recipientIds, stationId): Promise<void>;
  }
  ```
  Routes (`distributions`, country-scoped, `@Idempotent()` on creates): `GET/POST /api/distributions`, `GET/PATCH /api/distributions/:id`, `PUT /api/distributions/:id/funding`, `POST /api/distributions/:id/stations`, `GET/POST /api/distributions/:id/recipients`, `DELETE /api/distributions/:id/recipients/:rid`. `DistributionView` carries `live: boolean`, `unit`, `items[]`, counters, `closedWithoutSheet`. `RecipientRow` carries household ref, head name (or child name for `person`), size, status, station, `via`, `fund: 'zakat'|'sadaqah'|null` (what it would be today) and, for held-trust, the held balance.
- Error codes: `program_country`, `partner_not_linked`, `not_eligible_for_fund` (add time, params `names`), `no_wakalah_for_distribution`, `insufficient_balance`, `distribution_closed`, `staff_not_assigned`, `household_in_distribution`.

- [ ] **Step 1: Write failing tests:** a Case Worker creates a `scheduled` ILS distribution with one `cash` item `100.00` and gets `DST-GZ-0001`, one station, one Third Pillar funding row; a program that does not run in the country gives 422 `program_country`; funding with a partner not linked to the program gives 422 `partner_not_linked`; adding an ineligible household under Zakat only is refused per id with `not_eligible_for_fund` and the eligible ones are still added (`added: 2, refused.length: 1`); under Zakat & Sadaqah the same household is added and its row shows `fund: 'sadaqah'`; a `person` distribution accepts child ids and shows each child's own `fund` (a guardian eligible, a child `not_eligible_nisab` gives `sadaqah` or a refusal under Zakat only); a held-trust distribution refuses a household without a wakalah (`no_wakalah_for_distribution`) and one whose held balance is below the item amount (`insufficient_balance`); adding the same household twice gives 409 `household_in_distribution`; `PATCH` after close gives 409 `distribution_closed` and says to ask a Country Manager to reopen; the list pages 50 then 50 in `(date desc, id)` order with no `COUNT(*)`; a GZ Case Worker cannot read a WB distribution.
- [ ] **Step 2: Run** `npx vitest run apps/api/src/modules/distributions/distributions apps/api/src/modules/distributions/recipients`. Expected: FAIL.
- [ ] **Step 3: Implement** the services and controller (counters updated in the same transaction; derived `live` from the country's time zone); remove these routes from the stub controller.
- [ ] **Step 4: Run** them and the guard-all-routes test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): distributions, recipients and partner budgets`.

### Task 5: Digital IDs (family cards and distribution tokens)

**Files:**
- Create: `db/migrations/0038_digital_ids.sql`, `apps/api/src/modules/distributions/tokens.service.ts`, `tokens.controller.ts`
- Test: `db/digital-ids.test.ts`, `apps/api/src/modules/distributions/tokens.e2e.test.ts`

**Interfaces:**
- Produces table `digital_ids (id, country_id, household_id, kind, distribution_id null, token_hash bytea unique, issued_by, issued_at, revoked_at, revoked_by, revoke_reason)`; checks: `kind = 'distribution'` requires `distribution_id`; only one unrevoked row per `(household_id, kind, distribution_id) nulls not distinct`; no column holds a plaintext token. `app_api`: select, insert, and update limited to `revoked_at, revoked_by, revoke_reason` (column grant); RLS, audit.
  ```ts
  class TokensService {
    issueFamily(ctx, householdId): Promise<{ tokenId: string; token: string; ref: string; issuedAt: string }>;   // revokes the older family token only
    revokeFamily(ctx, householdId, reason: string): Promise<void>;                                              // "lost ID"
    issueForDistribution(ctx, distributionId, recipientIds?: string[]): Promise<{ items: { recipientId: string; householdId: string; token: string }[]; warnOfflinePhones: boolean }>;
    lookup(tx, token: string): Promise<{ id; householdId; kind; distributionId: string | null; revokedAt: string | null } | null>;   // hashes, then selects
    hash(token: string): string;                                                                                // sha-256 hex
  }
  ```
  Routes: `POST /api/households/:id/family-token`, `POST /api/households/:id/family-token/revoke` (`distributions` or `beneficiaries`, country), `POST /api/distributions/:id/tokens` (`distributions`, `@Idempotent()`). `warnOfflinePhones` is true once any device has downloaded the distribution (always false in 3b; 3c sets it).
- Error codes: `household_inactive` (only `active` or `active_imported` households get cards), `token_reissue_closed` (distribution closed).

- [ ] **Step 1: Write failing tests:** issuing a family token returns `tp1.` plus 43 base64url characters, and `digital_ids.token_hash` equals its SHA-256 while no column or audit row contains the plaintext (search every text column of the new tables and `audit_log` after the call); reissuing revokes only the family token (a distribution token of the same household stays valid); bulk issue for 3 recipients returns 3 distinct tokens, and a second bulk issue revokes the first three and returns three new ones; a second unrevoked family row for one household fails in the database; a `draft` household gets 422 `household_inactive`; issuing for a closed distribution gives 409 `token_reissue_closed`; a View Only user gets 403 with `missingPermission`.
- [ ] **Step 2: Run** `npx vitest run db/digital-ids apps/api/src/modules/distributions/tokens`. Expected: FAIL.
- [ ] **Step 3: Implement** with `crypto.randomBytes(32)`; remove the routes from the stub controller.
- [ ] **Step 4: Run** them and the migrations test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): family cards and distribution tokens stored as hashes`.

### Task 6: Collections (confirm, manual, deny, override, undo)

**Files:**
- Create: `db/migrations/0039_collections.sql`, `apps/api/src/modules/distributions/collections.service.ts`, `collections.controller.ts`
- Modify: `apps/api/src/modules/money/assistance.service.ts` (add `recordFromDistribution`), `reversal.service.ts` (write `collection_reversals`), `apps/api/src/modules/families` household read to include `collected_twice` if missing
- Test: `db/collections.test.ts`, `apps/api/src/modules/distributions/collections.e2e.test.ts`, `collections.concurrency.test.ts`

**Interfaces:**
- Produces tables: `collection_events (id uuid primary key (client UUID), country_id, distribution_id, recipient_id, household_id, station_id, method 'scan'|'manual', mode 'online', device_id null, staff_user_id, device_time, received_at default now(), late bool, duplicate bool default false, override_reason null, other_station_reason null, collected_by_person_id)` with `unique (recipient_id) where not duplicate and not reversed` implemented as a partial unique index over a `reversed bool default false` set only through `app.mark_collection_reversed(id)` (definer); `collection_reversals (collection_id unique, reversal_event_ids, reason, created_by, created_at)`; `scan_log (id, country_id, distribution_id, household_id null, result, token_hash null, station_id, staff_user_id, reason null, created_at)`. `app_api` select and insert only on all three.
- ```ts
  // money module, internal, no permission check: the distribution is the authority (design §3)
  AssistanceService.recordFromDistribution(tx, ctx, input: { collectionId: string; distributionId: string; personId: string; collectedByPersonId: string; programId: string; item: DistributionItemView; eventDate: string; fund: 'zakat'|'sadaqah'; fundingSource: 'pool'|'held_trust'; duplicate?: boolean }): Promise<AssistanceEventView>
  class CollectionsService {
    record(ctx, distributionId, input: CollectionInput): Promise<{ collection: CollectionView; events: AssistanceEventView[]; replay: boolean }>;
    mark(ctx, distributionId, input: MarkInput): Promise<RecipientRow>;               // denied | absent, writes scan_log
    undoMark(ctx, distributionId, recipientId): Promise<RecipientRow>;                // denied | absent only
    overrideAdd(ctx, distributionId, input: OverrideAddInput): Promise<{ recipient: RecipientRow; collection?: CollectionView }>;
    overrideDuplicate(ctx, distributionId, input: CollectionInput & { reason: string }): Promise<CollectionView>;   // approve_overrides
  }
  ```
  Routes (`distributions`, country; `@Idempotent()` not used because the UUID is the key): `POST /api/distributions/:id/collections`, `POST .../marks`, `DELETE .../marks/:recipientId`, `POST .../overrides/add`, `POST .../overrides/duplicate` (`approve_overrides`). The collection locks the recipient row `FOR UPDATE`, re-checks eligibility and wakalah on the distribution date (never trusts the caller), picks the fund with `decideFund`, writes one event per item (`source = 'distribution'`), updates status and counters, and writes the audit row, all in one transaction. A blocked attempt writes `scan_log` in its own committed statement before the error is thrown.
- Error codes: `already_collected` (params `at`, `stationName`, `staffName`), `not_started` (`date`), `collection_window_closed` (`until`), `not_eligible_for_fund`, `identity_not_checked`, `station_reason_required`, `collection_id_reused`, `not_assigned` (held-trust), `held_duplicate_blocked`, `override_needs_lead` (`needsPermission: 'approve_overrides'`), `deny_reason_required`, `recipient_not_waiting`.

- [ ] **Step 1: Write failing tests:** **two parallel `record` calls with different UUIDs for one recipient give exactly one 201 and one 409 `already_collected` carrying the first time, station and staff name, and one set of events** (Review Focus 1); the same UUID twice returns the first result with `replay: true` and creates nothing; the same UUID for another recipient gives 409 `collection_id_reused`; Zakat & Sadaqah: an eligible household gets a `zakat` event with `eligibility_id`, an ineligible one a `sadaqah` event with none; **a household eligible when the list was built and `not_eligible_nisab` on the date is blocked under Zakat only with `not_eligible_for_fund` and a `scan_log` row** (Review Focus 2); a distribution with two items writes two events with the amounts `100.00` ILS cash and `45.00` ILS blankets (in kind, `item`, `quantity`); a `person` distribution writes the event `person_id = child`, `collected_by_person_id = guardian`; a held-trust distribution posts the spend journal in the same transaction and a recipient whose balance was spent since add time gets 409 `insufficient_balance` with nothing written; a collection before the date gives 409 `not_started` with the date, after `late_until` 409 `collection_window_closed`, and between date and `late_until` saves `late: true`; `identityChecked` missing gives 422 `identity_not_checked`; another-station collection without a reason gives `station_reason_required`; `mark` denied without reason gives `deny_reason_required`, with a reason sets the status and a `scan_log` row; `undoMark` returns to `waiting`; a Case Worker calling `overrideDuplicate` gets 403 `override_needs_lead`; a Country Manager's duplicate override saves `duplicate: true`, the event carries the `duplicate` flag, `households.collected_twice` is true, and on a held-trust distribution it is refused `held_duplicate_blocked`; `overrideAdd` creates a `via = 'override'` recipient and a Needs review item; a reversal of a collected event (3a flow, approved by another Country Manager) writes `collection_reversals`, sets the recipient back to `waiting`, and a corrected collection then succeeds; `app_api` cannot update or delete `collection_events` or `scan_log`.
- [ ] **Step 2: Run** `npx vitest run db/collections apps/api/src/modules/distributions/collections`. Expected: FAIL.
- [ ] **Step 3: Implement** the migration, `recordFromDistribution` (reuses 3a `checkEvent` and `LedgerService.post`), the service and controller, and the reversal hook; remove the routes from the stub controller.
- [ ] **Step 4: Run** them, the 3a money suites (`npx vitest run apps/api/src/modules/money`) and the migrations test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): online collections with fund rule, overrides and undo`.

### Task 7: Scan resolution (the contract 3c reuses)

**Files:**
- Create: `apps/api/src/modules/distributions/scan.service.ts`, `scan.controller.ts`
- Test: `apps/api/src/modules/distributions/scan.e2e.test.ts`

**Interfaces:**
- Consumes: `TokensService.lookup`, `classifyScan`, `extractToken`, `decideFund` (Task 1), `CollectionsService` (Task 6).
- Produces: `POST /api/distributions/:id/scan` (`distributions`, country; throttled to 120 per minute per user; body `ScanRequestSchema`; token only in the body) returning `{ result: ScanResultCode, recipient?: { id, householdRef, displayName, size, stationName, status, fund: 'zakat'|'sadaqah'|null, mayReceive: { name, note }[], items: { kind, amount, item?, quantity? }[], photoDocumentId? }, previous?: { at, stationName, staffName } }`. `ScanService.resolve(ctx, distributionId, req): Promise<ScanResponse>` loads `ScanFacts`, calls `classifyScan`, writes `scan_log` for every result except `on_list`, and never returns medical fields, ID numbers or phone numbers. `mayReceive` implements "for zakat-funded aid, show who may receive it" (the guardian for a child who is not eligible in their own right, the mockup's wording as a params-based note, not a sentence). Manual search: `GET /api/distributions/:id/recipients?q=` (Task 4) is the "search manually" path.
- Error codes: `scan_rate_limited`.

- [ ] **Step 1: Write failing tests:** a family token of a listed household at its station gives `on_list` with the fund and items; the same at another station gives `on_list_other_station`; a household not in the list gives `not_on_list` (the scan log has a row, the response has the household ref and name so staff can use the override); after a collection the same token gives `already_collected` with `previous`; a revoked family token gives `revoked`; **a distribution token of distribution B scanned at A, and a token of a closed distribution, give `not_valid_for_distribution`; a random string gives `unknown_token` with the same shape and timing class as a miss, never naming a household** (Review Focus 3); Zakat only with an ineligible household gives `not_eligible_for_fund`; the response contains no key among `idNumber`, `idLast4`, `phone`, `medical`; a URL-shaped scan (`https://x.example/id/tp1.…`) resolves like the raw token; the token never appears in the request logs (spy on the logger); a Case Worker of another country gets 403.
- [ ] **Step 2: Run** `npx vitest run apps/api/src/modules/distributions/scan`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and the shared vectors test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): online scan resolution over the shared classifier`.

### Task 8: Print sheet data and signed sheets

**Files:**
- Create: `db/migrations/0040_signed_sheets.sql`, `apps/api/src/modules/distributions/sheets.service.ts`, `sheets.controller.ts`
- Test: `db/signed-sheets.test.ts`, `apps/api/src/modules/distributions/sheets.e2e.test.ts`

**Interfaces:**
- Produces: table `signed_sheets (id, country_id, distribution_id, document_id, attached_by, attached_at, removed_at, removed_by)`; `app_api` select, insert, and update on `removed_at, removed_by` only; RLS, audit; seeded document type `signed_sheet` (area `distribution`).
  ```ts
  class SheetsService {
    printRows(ctx, distributionId): Promise<{ distribution: PrintHeader; kind: 'general' | 'person'; rows: { n: number; ref: string; guardianName: string | null; beneficiaryName: string; phone: string | null }[] }>;
    attach(ctx, distributionId, documentId): Promise<SignedSheetView>;       // clears closed_without_sheet when closed
    remove(ctx, distributionId, sheetId): Promise<void>;
    list(ctx, distributionId): Promise<SignedSheetView[]>;                   // non-removed first
  }
  ```
  Routes (`distributions`): `GET /api/distributions/:id/sheet` (audit row `sheet_printed` with the row count; no names in the audit payload), `GET/POST /api/distributions/:id/signed-sheets`, `DELETE /api/distributions/:id/signed-sheets/:sid`. `PrintHeader` has title, program name, date and time range, location, count line parts (number and unit) so the web builds the Arabic line.
- Error codes: `document_not_signed_sheet`, `sheet_not_found`.

- [ ] **Step 1: Write failing tests:** `printRows` for a household distribution has no guardian column values and for a `person` distribution has the guardian name next to each child, ordered by reference then child; the phone is the primary contact or null; one audit row `sheet_printed` per call with `count` and no names; attaching a document of another type gives 422 `document_not_signed_sheet`; attaching to a closed distribution with `closed_without_sheet` clears the flag; removing sets `removed_at`, keeps the document row, and the list still shows it after the active ones; a Case Worker of another country gets 403; `app_api` cannot update `document_id`.
- [ ] **Step 2: Run** `npx vitest run db/signed-sheets apps/api/src/modules/distributions/sheets`. Expected: FAIL.
- [ ] **Step 3: Implement;** remove the routes from the stub controller.
- [ ] **Step 4: Run** them and the migrations test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): print sheet data and signed sheets`.

### Task 9: Close with allocation, reopen, partner snapshot

**Files:**
- Create: `db/migrations/0041_allocation.sql`, `apps/api/src/modules/distributions/allocation.ts`, `allocation.service.ts`, `close.controller.ts`
- Modify: `partners.service.ts` (`snapshot` reads allocations)
- Test: `db/allocation.test.ts`, `apps/api/src/modules/distributions/allocation.test.ts`, `close.e2e.test.ts`

**Interfaces:**
- Produces: table `distribution_allocations (id, country_id, distribution_id, run_no, funding_id, household_id, event_id, amount_minor, created_at)`, insert and select only, unique `(run_no, event_id)`; RLS, audit.
  ```ts
  // allocation.ts, pure
  type Group = { householdId: string; receivedAt: string; events: { id: string; amountMinor: bigint; fund: 'zakat'|'sadaqah' }[] };
  type Funder = { fundingId: string; fund: 'zakat'|'sadaqah'; budgetMinor: bigint | null };   // null = Third Pillar, unlimited
  function allocate(groups: Group[], funders: Funder[]): { placements: { householdId: string; fundingId: string }[]; unspent: Record<string, bigint> }
  class AllocationService {
    close(ctx, id, input: { reason?: string }): Promise<DistributionView>;     // distributions
    reopen(ctx, id, input: { reason: string }): Promise<DistributionView>;     // approve_overrides
    summary(ctx, id): Promise<{ funders: { fundingId; name; budget; fund; covered; families; unspent }[]; runNo: number }>;
  }
  ```
  Routes: `POST /api/distributions/:id/close`, `POST /api/distributions/:id/reopen`, `GET /api/distributions/:id/funding-summary`. Close, in one transaction: locks the distribution, refuses on `pending_rate` events, loads events excluding `held_trust` and duplicate exceptions ordered by `received_at`, calls `allocate`, stores allocations for the current `run_no`, sets `status = 'closed'`, `closed_without_sheet` when no active signed sheet, and writes the audit row. A repeat close returns the stored result. Reopen sets status `scheduled`, bumps `allocation_run`, logs the reason.
- Error codes: `pending_rate_events` (params `count`), `already_closed`, `not_closed`, `reopen_needs_lead`.

- [ ] **Step 1: Write failing tests:** `allocate` with 100 ILS per household, Partner A zakat 250, Partner B sadaqah 150, then Third Pillar, six households in order h1..h6 where h2 is sadaqah: h1 to A, h2 to B, h3 to A, h4 (zakat, A has 50 left) to Third Pillar, h5 and h6 to Third Pillar, unspent A 50 and B 50; a household with two child events of 100 each (200 total) that does not fit A's remaining 150 moves whole to the next funder; budgets larger than the total leave unspent and none negative; the result is identical when run twice; close with a `pending_rate` event gives 409 `pending_rate_events` with `count: 1`; **close called twice at once stores one allocation run** (Review Focus 4); `held_trust` events and duplicate exceptions are not allocated; close without a signed sheet sets `closed_without_sheet`; a collection after close gives 409 `collection_window_closed`; reopen by a Case Worker gives 403 `reopen_needs_lead` naming the permission, by a Country Manager bumps `run_no` and the next close stores run 2 and leaves run 1 rows in place; the partner snapshot shows the covered families and USD totals from stored values.
- [ ] **Step 2: Run** `npx vitest run db/allocation apps/api/src/modules/distributions/allocation apps/api/src/modules/distributions/close`. Expected: FAIL.
- [ ] **Step 3: Implement;** remove the routes from the stub controller.
- [ ] **Step 4: Run** them and the migrations test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): close distributions with a stored partner allocation`.

### Task 10: Collected-twice review API

**Files:**
- Create: `db/migrations/0042_duplicate_decisions.sql`, `apps/api/src/modules/distributions/review.service.ts`, `review.controller.ts`
- Delete: `apps/api/src/modules/distributions/distributions.stubs.controller.ts`
- Test: `db/duplicate-decisions.test.ts`, `apps/api/src/modules/distributions/review.e2e.test.ts`

**Interfaces:**
- Produces: table `duplicate_decisions (id, country_id, collection_id unique, outcome check in DUPLICATE_OUTCOMES, reason null check in DUPLICATE_REASONS, note, decided_by, decided_at, reversal_request_id null, sadaqah_event_id null)`; insert and select only; RLS, audit.
  ```ts
  class ReviewService {
    listItems(ctx, q: { kind?: 'duplicate'|'override'|'missing_sheet'; cursor? }): Promise<Page<DistributionReviewItem>>;
    pair(ctx, collectionId): Promise<{ first: CollectionDetail; second: CollectionDetail }>;   // time, station, staff, amount, fund
    decide(ctx, collectionId, input: DuplicateDecisionInput): Promise<DecisionView>;           // approve_overrides, not own_entry
  }
  ```
  Routes (`approve_overrides`, country): `GET /api/distribution-review?kind=&cursor=`, `GET /api/distribution-review/duplicates/:collectionId`, `POST /api/distribution-review/duplicates/:collectionId/decision`. `decide` applies the outcome of call 1 (keep_as_recorded / move_to_sadaqah / reverse) with the separate reason; Task 18 is merged into this task (`SadaqahDecisionService`, `households.flagged_fraud_at`). Override items are acknowledged with `POST /api/distribution-review/overrides/:recipientId/ack`.
- Error codes: `own_entry`, `already_decided`, `not_a_duplicate`.

- [ ] **Step 1: Write failing tests:** a Country Manager lists the duplicate collection from Task 6 with the two handovers side by side (times, stations, staff, amounts); `keep_as_recorded` by a different Country Manager clears the flag and writes one decision; `move_to_sadaqah` on a zakat duplicate of `100.00` ILS reverses it and creates a `sadaqah` event of `100.00` ILS with no `eligibility_id`, linked on the decision row, and the aid is counted once; on a sadaqah duplicate it creates no new event; `reverse` reverses the duplicate and it is no longer counted; reason `fraud` sets `flagged_fraud_at`; reason `other` without a note gives 422; no `zakat` event stays non-reversed for a moved collection; by the Country Manager who made the override gives 403 `own_entry`; a second decision gives 409 `already_decided`; the list also shows override recipients and closed-without-sheet distributions; the household's `collected_twice` stays true after the decision; a Case Worker gets 403; the stub controller file is gone and the guard-all-routes test passes.
- [ ] **Step 2: Run** `npx vitest run db/duplicate-decisions apps/api/src/modules/distributions/review`. Expected: FAIL.
- [ ] **Step 3: Implement;** regenerate OpenAPI and web types.
- [ ] **Step 4: Run** it, the guard-all-routes test and `npx vitest run apps/api`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): collected-twice review with keep, move-to-sadaqah and reverse`.

### Task 11: Locations and Partners screens (Locations, Partners mockups)

**Files:**
- Create: `apps/web/src/features/locations/Locations.tsx`, `locations.css`, `apps/web/src/features/partners/Partners.tsx`, `partner-model.ts`, `partners.css`
- Modify: `apps/web/src/app/routes.tsx`, `nav.ts` (Partners joins the admin tabs for `partners`; Locations is reached from Distributions), `apps/web/src/features/programs/Programs.tsx` ("Funded by" multi-select), i18n files
- Test: `apps/web/src/features/partners/partner-model.test.ts`, `apps/web/e2e/visual/locations.spec.ts`, `partners.spec.ts`, `apps/web/e2e/locations.spec.ts`, `partners.spec.ts`

**Interfaces:**
- Consumes: Task 2 routes, documents presign. Produces: `/locations` (list with "Used by N distributions", New and Edit form, Search on Google Maps link, map-link validity note) and `/partners` (partner tabs, Organisation, Contact person, Agreements and legal documents with Active and Previous chips, Partnership snapshot, Programs funded). `partner-model.ts`: `isDriveUrl(s)`, `partnerReady(form): { ok; missing: string[] }`.

- [ ] **Step 1: Write failing tests:** `isDriveUrl` accepts `https://drive.google.com/…` and rejects `http://` and other hosts; Playwright: an invalid map link shows the mockup's "doesn't look like a Google Maps link" note and disables Save; a 422 `map_url_invalid` shows the en or ar text from the code (request interception); uploading a second MOU shows it Active and the first Previous; a Case Worker sees no Partners tab and `/partners` shows the permission page naming `partners`; `forEachLook` visual specs compared with Locations and Partners (en/ar, 1440/360, no overflow, contrast, focus ring).
- [ ] **Step 2: Run** `npx vitest run apps/web` and `npx playwright test locations partners`. Expected: FAIL.
- [ ] **Step 3: Implement** with tokens and existing classes only; add en and ar keys (ar marked draft, as before).
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): locations and partners screens`.

### Task 12: Distributions list and New or Edit distribution (DistributionsList, NewDistribution, EditDistribution mockups)

**Files:**
- Create: `apps/web/src/features/distributions/DistributionsList.tsx`, `DistributionForm.tsx`, `FamilyPicker.tsx`, `distribution-model.ts`, `distributions.css`
- Modify: `routes.tsx`, `nav.ts` ("Distributions", needs `distributions`), i18n files
- Test: `apps/web/src/features/distributions/distribution-model.test.ts`, `apps/web/e2e/visual/distributions-list.spec.ts`, `distribution-form.spec.ts`, `apps/web/e2e/distributions.spec.ts`

**Interfaces:**
- Consumes: Task 4 routes, locations, partners. Produces `/distributions` (filter pills with counts, search, rows with Progress bar, Status chip, Signed sheet state, Print sheet and Attach signed sheet actions, "Missing · distribution closed without a signed sheet" in red) and `/distributions/new`, `/distributions/:id/edit` (sections 1 Program, 2 Details, Fund source with note, Location picker with inline "Add a new location", Amount block, 3 Beneficiaries picker with search and `Not zakat-eligible` rows, 4 Disclaimer en and ar, Summary). `distribution-model.ts`: `toCreatePayload(form): CreateDistributionInput` (runs `normalizeDigits` on amounts; one item per selected kind), `fundNote(rule, unit)`, `rowFundBadge(row, rule)`, `newIdempotencyKey()` as in 3a.

- [ ] **Step 1: Write failing tests:** `toCreatePayload` turns `'٤٥٫٠٠'` into `'45.00'`; two selected kinds produce two items and the form shows two amount rows; Zakat only disables the add button of an ineligible family with the mockup's note; Playwright: creating with status Scheduled and zero families is refused with the mockup's blocked text; a 422 `not_eligible_for_fund` lists the family names in the user's language; Edit after close shows the `distribution_closed` message with who to ask; a double-clicked Create sends one `Idempotency-Key`; `forEachLook` visual specs against DistributionsList, NewDistribution and EditDistribution.
- [ ] **Step 2: Run** `npx vitest run apps/web` and `npx playwright test distributions distribution-form`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): distributions list and create or edit form`.

### Task 13: Distribution detail (Distributions mockup)

**Files:**
- Create: `apps/web/src/features/distributions/DistributionDetail.tsx`, `RecipientRow.tsx`, `FundingTable.tsx`, `SignedSheets.tsx`, `CloseBar.tsx`, `StationsPanel.tsx`, `detail-model.ts`
- Modify: `routes.tsx`, i18n files, `distributions.css`
- Test: `apps/web/src/features/distributions/detail-model.test.ts`, `apps/web/e2e/visual/distribution-detail.spec.ts`, `apps/web/e2e/distribution-detail.spec.ts`

**Interfaces:**
- Consumes: Tasks 4, 6, 8, 9 routes. Produces `/distributions/:id` with the four KPI tiles (Collected, Per household or child, Value given, Exceptions), Partner funding table (Funder, Budget, Fund, Covered, Unspent; Add a partner from this program), recipient list with tabs and the mark controls (Received per item, Collected by, Aid Denied with required reason, Not Present, Collected late, Undo), the signed sheet card, the close bar and the red closed-without-sheet alert. `detail-model.ts`: `recipientActions(row, perms): Action[]`, `kpiExceptions(counts): { total; parts }`, `closeState(dist, sheets, pendingRate): { label; blocked; note }`.

- [ ] **Step 1: Write failing tests:** `recipientActions` offers Undo for Received only as "Request reversal" and for Denied or Absent as immediate Undo (call 14); `closeState` is blocked with the count text when `pendingRateCount > 0`; Playwright: marking Received posts one collection with `identityChecked: true` and updates the counters; a 409 `already_collected` shows the time, station and staff name; Denied cannot be confirmed without a reason; Close without a sheet asks for confirmation and then shows the red alert; Reopen is hidden from a Case Worker; the child row that is not zakat-eligible follows the mockup note and neutral wording; `forEachLook` visual spec for a Live and a Closed distribution against the mockup.
- [ ] **Step 2: Run** `npx vitest run apps/web` and `npx playwright test distribution-detail`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): distribution detail with marking, funding, sheets and close`.

### Task 14: Printing: family card, distribution tokens and the sign sheet (IDCard, PrintSheet mockups)

**Files:**
- Create: `apps/web/src/features/distributions/PrintSheet.tsx`, `print.css`, `apps/web/src/features/beneficiaries/IdCardPrint.tsx`, `TokenBatchPrint.tsx`, `qr.ts`
- Modify: `routes.tsx` (`/distributions/:id/print`, `/households/:id/id-card`, `/distributions/:id/tokens/print`), `Household.tsx` ("Print ID card" for active households), `DistributionDetail.tsx`, i18n files
- Test: `apps/web/src/features/distributions/print-model.test.ts`, `apps/web/e2e/visual/print-sheet.spec.ts`, `id-card.spec.ts`, `apps/web/e2e/printing.spec.ts`

**Interfaces:**
- Consumes: Task 5 issue routes and Task 8 `printRows`. Produces: the A4 sheet at 85.6 by 54 mm for the card (front and back as in IDCard, bilingual) and A4 for the list (as PrintSheet, Arabic, `@page { size: A4; margin: 12mm }`, `thead` repeated, rows `break-inside: avoid`, no-print toolbar). `qr.ts`: `qrDataUrl(token: string): Promise<string>` via `qrcode`. Plaintext tokens live only in the component state that issued them; a reload shows "Tokens were shown once; issue again to reprint" (call 11).

- [ ] **Step 1: Write failing tests:** the card page encodes exactly the issued token and the family ref `TP-GZ-00418` is printed; reprinting asks for confirmation and states that the old card stops working; **print emulation for 500 rows: `thead` is `table-header-group`, rows `break-inside: avoid`, the PDF has at least 12 pages and each page shows the header, Arabic names mixed with Latin digits keep their order** (Review Focus 5); the sheet has no "mother" or "orphan" heading (neutral columns) and `sheet_printed` is requested once per open; a reload of the token page does not contain any token; `forEachLook` visual specs compared with IDCard and PrintSheet (print media for the sheet).
- [ ] **Step 2: Run** `npx vitest run apps/web` and `npx playwright test printing print-sheet id-card`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): family card, token and sign sheet printing`.

### Task 15: Scan screen (ScanDistribution mockup)

**Files:**
- Create: `apps/web/src/features/distributions/ScanDistribution.tsx`, `scan-model.ts`, `Scanner.tsx`, `scan.css`
- Modify: `routes.tsx` (`/distributions/:id/scan`), i18n files
- Test: `apps/web/src/features/distributions/scan-model.test.ts`, `apps/web/e2e/visual/scan-distribution.spec.ts`, `apps/web/e2e/scan.spec.ts`

**Interfaces:**
- Consumes: Tasks 6 and 7 routes. Produces: `scan-model.ts`: `stepFor(response: ScanResponse): 'match'|'notlisted'|'dup'|'blocked'|'revoked'|'invalid'`, `newCollectionId(): string` (one UUID per confirm attempt, kept across retries), `toCollectionInput(...)`. `Scanner.tsx` uses `BarcodeDetector` when present and a typed-token field otherwise; no new dependency. Layout per the mockup: header with name and count, scan area, the match card (photo prompt, checks list, Zakat hand-it-to note, Give line, Confirm and Cancel), Not-on-list card with Override and Deny, Already collected card with "Override (needs country lead)" only for `approve_overrides`, the done and denied screens.

- [ ] **Step 1: Write failing tests:** `stepFor` maps every `SCAN_RESULTS` code (including `not_eligible_for_fund` and `unknown_token`) to a step; a retry after a network failure sends the same collection UUID (request interception); Confirm is disabled until the "matches the record" box is ticked; `already_collected` shows time, station and staff name; the override button is absent for a Case Worker and its place says who to ask; a revoked card shows the `revoked` text with "ask the family to visit the office"; the screen has no gendered wording; `forEachLook` visual specs for each step against ScanDistribution.
- [ ] **Step 2: Run** `npx vitest run apps/web` and `npx playwright test scan`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): online scan screen`.

### Task 16: From a distribution, profile history and the Needs review Distributions tab (LogAssistance, Profile, NeedsReview mockups)

**Files:**
- Create: `apps/web/src/features/review/DistributionItems.tsx`, `DuplicatePair.tsx`
- Modify: `apps/web/src/features/assistance/LogAssistance.tsx`, `log-model.ts` (third mode), `apps/web/src/features/beneficiaries/AssistanceHistory.tsx` (Distribution column shows the name and links to it; "collected twice" chip on the household), `apps/web/src/features/review/Review.tsx`, `review-model.ts`, `nav.ts`, `apps/api/src/modules/money/money-read.service.ts` (return `distributionId`, `distributionTitle`), i18n files, specs
- Test: `apps/web/src/features/assistance/log-model.test.ts` (extend), `apps/web/src/features/review/review.test.ts` (extend), `apps/web/e2e/from-distribution.spec.ts`, `review-distributions.spec.ts`, visual specs extended

**Interfaces:**
- Consumes: Task 6 collection route, Task 10 review routes, 3a money read. Produces: Log assistance third pill "From a distribution" (distribution select limited to those where the person's household is a waiting recipient; program, type, amount and date "Set by the distribution"; sends `method: 'manual'`); a "Distributions" tab in Needs review for `approve_overrides` with three lists (collected twice pairs with Decision buttons, override additions with Acknowledge, closed without a signed sheet with a link). `log-model.ts`: `distributionChoices(person, distributions): Choice[]`.

- [ ] **Step 1: Write failing tests:** `distributionChoices` excludes a distribution the household already collected from and one that is closed; Playwright: choosing a distribution fixes program and amount and saves through the collection endpoint with one `Idempotency-Key`; the history row shows the distribution name instead of "Manual entry"; the Distributions tab is hidden for a Case Worker and shown for a Country Manager; the review offers Keep as recorded, Move to sadaqah and Reverse with a separate reason (Staff error, Fraud, Other + note); each removes the pair after success; visual specs extended (en/ar, 1440/360).
- [ ] **Step 2: Run** `npx vitest run apps/web apps/api/src/modules/money` and `npx playwright test from-distribution review-distributions`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them and the 3a web specs. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): from-a-distribution logging and distribution review items`.

### Task 17: Phase 3b journey, staging smoke and runbook

**Files:**
- Create: `apps/api/src/modules/distributions/distribution-journey.e2e.test.ts`, `scripts/staging-smoke-3b.ts`, `docs/plans/<date>-phase-3b-rulings.md` (filled during execution)
- Modify: `docs/runbooks/first-deploy.md` (country locations, partner permission, document types `signed_sheet` and `partner_legal`, double-collection outcomes), `docs/plans/2026-12-08-bms-implementation-roadmap.md` (3b status)

**Interfaces:**
- Consumes: everything above. `scripts/staging-smoke-3b.ts` refuses to run unless `APP_ENV=staging` and creates only rows tagged `smoke-3b` that it lists and leaves for the user to remove.

- [ ] **Step 1: Write the journey (API end to end, real database):** a Country Manager saves a location and a partner linked to a program; a Case Worker creates a Zakat & Sadaqah distribution of 6 households (one ineligible, two with children) with Partner A zakat 250 and Partner B sadaqah 150 ILS; bulk-issues tokens; scans and collects 5 households in order; a Country Manager's duplicate override on one; one household denied; a signed sheet attached; close. Assert: the ineligible household's event is `sadaqah`, the allocation equals the Task 9 table, closing twice stores one run, every household total in USD uses stored rates, `collected_twice` is set, a different Country Manager decides it with `move_to_sadaqah` (reason `staff_error`) and the aid is counted once as sadaqah, the audit log has one row per write, and no table or audit row contains a plaintext token.
- [ ] **Step 2: Run** `npx vitest run apps/api/src/modules/distributions/distribution-journey` and the full suites (`npx vitest run`, `npx playwright test`, visual suite in check mode). Expected: PASS.
- [ ] **Step 3: Update the runbook and roadmap,** write the rulings file from the calls actually taken, and list the user-facing Arabic strings for native review.
- [ ] **Step 4: Commit** `test(e2e): Phase 3b distributions journey; runbook`.

### Task 18: MERGED INTO TASK 10 (user decision 2026-12-15) — skip

**Do not start until the scholars have ruled on design §6 and §12 ("Duplicate collections recorded as sadaqah").** If they rule differently, replace the table below with their rule and keep the structure. No other task depends on this one.

**Files:**
- Create: `db/migrations/0043_fraud_flag.sql`, `apps/api/src/modules/distributions/sadaqah-decision.service.ts`
- Modify: `review.service.ts` (replace the `ruling_pending` branch), `apps/web/src/features/review/DuplicatePair.tsx` (enable the two buttons), i18n files
- Test: `db/fraud-flag.test.ts`, `apps/api/src/modules/distributions/sadaqah-decision.e2e.test.ts`, `apps/web/e2e/review-distributions.spec.ts` (extend)

**Interfaces:**
- Consumes: `ReviewService.decide`, 3a `ReversalService` and `AssistanceService.recordFromDistribution`.
- Produces: `households.flagged_fraud_at timestamptz null` set by a definer function; `SadaqahDecisionService.apply(ctx, collection, decision: 'staff_error' | 'fraud', note): Promise<DecisionView>`. Rules (design §6): a zakat-funded duplicate gets a reversal (approved through the 3a request flow by a Country Manager other than the actor) and a new sadaqah event for the same amount and items, both linked on the decision row (`reversal_request_id`, `sadaqah_event_id`); a duplicate already funded as sadaqah is kept as is; the event stays counted as aid given; `fraud` also sets `flagged_fraud_at`; no held journal exists in 3b (call 3), and a held-trust duplicate is refused earlier, so nothing is posted.

- [ ] **Step 1: Write failing tests:** staff error on a zakat duplicate of `100.00` ILS leaves the original reversed and creates a `sadaqah` event of `100.00` ILS with no `eligibility_id`, the decision row links both, and the household's recorded USD total still counts the aid once; the same on a sadaqah duplicate creates no new event; fraud additionally sets `flagged_fraud_at` and shows the household flag in the Profile; the decider cannot be the person who made the override (`own_entry`); a second decision gives `already_decided`; zakat is never recorded as paid to the ineligible collection (assert no `zakat` event remains non-reversed for that collection).
- [ ] **Step 2: Run** the new tests. Expected: FAIL.
- [ ] **Step 3: Implement** the migration, the service and the review wiring; enable the web buttons.
- [ ] **Step 4: Run** them, `npx vitest run apps/api/src/modules/distributions apps/api/src/modules/money` and `npx playwright test review-distributions`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(distributions): staff-error and fraud decisions recorded as sadaqah`.
