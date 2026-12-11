# BMS Phase 2: Families Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff record families in Arabic and English, assess each person's zakat eligibility, record scoped wakalah consent, keep documents, and approve, waitlist or deny applications from one review queue. Existing families come in through a spreadsheet import with a dry run.

**Architecture:** Two new API modules on the Phase 1 platform. **families** owns households, persons, contacts, documents, intake and import. **zakat** owns settings versions, assessments, determinations, reviews and wakalah. Zakat rules are one pure function in `packages/shared`, used by the API, the web preview and the worker's daily recheck. National ID numbers are envelope-encrypted in the API with a cached KMS data key, plus an HMAC for duplicate matching. Every table follows the Phase 1 rules: RLS by country, the audit trigger, and access only through `withTx`.

**Tech Stack:** As in Phase 1 (NestJS 10, Kysely raw `sql`, Zod, pg-boss, React 18 + TanStack Query + i18next ICU, Vitest + Testcontainers, Playwright, CDK). New: `@aws-sdk/client-kms`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` in `apps/api`; `pg_trgm` extension; `xlsx`-free CSV import (`csv-parse`).

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md` (§ numbers below). Roadmap: `docs/plans/2026-12-08-bms-implementation-roadmap.md`. Phase 1 rulings: `docs/plans/2026-12-10-phase-1-rulings.md`. Mockup: `Third Pillar – Beneficiary Management System-project/` (Intake, Beneficiaries, HouseholdView, Profile, NeedsReview, ZakatAssessment, ZakatSettings, WakalahForm, DocTypes).

## Global Constraints
- Every Phase 1 global constraint still applies (money, rates, UTC times, UUID/`created_at`/`created_by`, RLS form, `ar-u-nu-latn`, logical CSS, bundle 200 KB, ≤2 API calls per screen, connection budget).
- Migrations start at `db/migrations/0015_*.sql` and are append-only. Each runs under `app_owner`; never edit an applied file.
- Every new business table: `country_id` (if it holds beneficiary data), `enable` + `force` RLS with the `country_scope` policy, `owner_read` for definer functions, `select app.attach_audit('<table>', array[<sensitive cols>])`, and a migration test.
- Every route declares `@Permission(<name>, 'country'|'global')`. Country-scoped routes take the country from `x-country-id`.
- Every user-facing string has a key in both `packages/shared/src/i18n/en.json` and `ar.json`.
- Full ID numbers are never logged, never returned by list endpoints, and never written to the audit log. Stored: `id_number_enc bytea`, `id_last4 text`, `id_hmac bytea`. Decrypting needs `records` and writes `app.audit_business('id_decrypt', …)`.
- Staff emails never contain beneficiary names or zakat status (§5, §7).
- Zakat settings have **no defaults** for nisab weights, threshold metal, Banu Hashim rule, reassessment interval or the children rule. With no settings version, the outcome is `needs_review` with reason `no_settings` and nothing else is computed (§7).
- Assessments, determinations and wakalah rows are never updated except the single-column closes named in this plan (`valid_to` on a determination, `revoked_at`/`revoked_by`/`revoke_reason` on a wakalah). A BEFORE UPDATE trigger enforces this.
- Reference codes: `TP-{EG|GZ|WB}-{5 digits}`, assigned **on approval** from a per-country sequence, never reused (§4, mockup).
- Lists: keyset pagination, 50 by default, 200 at most; every list index starts with `country_id`; no `COUNT(*)` per request (§8).
- Names: `name_ar`, `name_en`, no transliteration. Search uses the one SQL normalization function and a trigram index; sort uses `collate "ar-x-icu"` (§8).

## Calls made in this plan (overturn any)
1. **Out of Phase 2** (design §1 puts them later): outside-aid entries (Phase 5), invitations and public intake (Phase 4), program suggestions and ProgramFit (Phase 5), possible-same-home (Phase 5), digital IDs and cards (Phase 3), the "call needed" and "signed sheet missing" queue kinds (Phases 3–4), and **importing opening balances and wakalah history** (Phase 3, which owns the ledger; the design says it never blocks Phase 3). Intake section 6 (other charities) is not built.
2. **Muslim and Sayyid answers have three options** (`yes`, `no`, `unsure`) everywhere, as in ZakatAssessment and the design. The mockup Intake offered two.
3. **Wakalah is per person, scoped and versioned** (§4, WakalahForm), not the per-household tick in the mockup's DataModel. Intake records it for each consenting adult, and the head records it for the unit's children as guardian.
4. **Wealth answers are entered in the country's currency** (Intake), stored as `Money`, and converted to USD with the latest confirmed rate on or before the assessment date to compare with the nisab. The rate ids are stored on the assessment.
5. **"Close to nisab"** (≥ 80% of the nisab) is a flag on an `eligible` outcome, not a sixth outcome, so it can't change eligibility.
6. **The children rule is configuration** on the settings version: `child_rule` is one of `follow_guardian` (mockup rule) or `own_wealth_only`, required, no default (§5: "configurable rule set").
7. **The review queue in Phase 2 has four kinds:** `application`, `safeguarding_visit` (non-related caretaker, required before approval), `missing_documents`, `zakat_review` (assessments with `needs_review`, for Sharia Reviewers). Expired determinations show in `zakat_review` as well.
8. **Beneficiaries list shows no grand total.** It shows "Load more" pages. The counts table is Phase 4 reporting (§8 forbids `COUNT(*)` per request).
9. **In-app notification** for the daily recheck is a small `staff_notifications` table owned by platform, with a bell count in the shell. No push or email beyond the name-free staff email.
10. **Documents upload through presigned S3 PUT URLs** (5-minute expiry, `Content-Type` and `Content-Length` fixed in the signature, 10 MB max), then the API confirms and stores the SHA-256 computed by S3 (`ChecksumSHA256`). Medical files go under `medical/`, everything else under `docs/`.
11. **Photo thumbnails** (96 px and 512 px WebP with `sharp`, §8) are made in Phase 3 with the digital ID and card. In Phase 2 the portrait is stored as uploaded and shown through a signed URL.
12. **Import reads CSV only** (UTF-8, the user saves the spreadsheet as CSV). An XLSX parser is a supply-chain and memory risk on a t4g.small and isn't needed.

## Review Focus
1. **An Arabic name typed with different forms** (`أحمد عبدالله` vs `احمد عبد الله`, Persian `ی`, tatweel, diacritics) finds the same person in search and in import duplicate matching. Test in Task 2 and Task 15.
2. **A person with an `unsure` answer, or a country with no zakat settings version yet,** is never shown as eligible anywhere: list badge, profile, recheck or import. Test in Task 9 and Task 11.
3. **A Case Worker approving an application they created themselves** is refused (403 `own_intake`), even if they also hold Country Manager in that country. Test in Task 13.
4. **A user without `medical`** gets no medical fields: not in the profile response, not in the documents list, not in search, not via a guessed document id (404, not 403). Test in Task 12.
5. **The same national ID entered twice** (in intake, a profile edit or an import) is flagged as a duplicate through `id_hmac`, across all of the user's countries, without ever comparing plaintext. Test in Task 4 and Task 15.

---

### Task 1: Phase 2 contracts (Zod schemas and OpenAPI stubs)

**Files:**
- Create: `packages/shared/src/schemas/families.ts`, `zakat.ts`, `documents.ts`, `review.ts`, `import.ts`; modify `packages/shared/src/schemas/index.ts`
- Create: `apps/api/src/modules/families/families.stubs.controller.ts` (temporary, deleted in Task 7)
- Test: `packages/shared/src/schemas/families.test.ts`, `zakat.test.ts`

**Interfaces:**
- Produces (all exported with `type XInput = z.output<typeof XSchema>`):
  - Enums: `FAMILY_TYPES = ['two_parents','single_mother','single_father','kin','nonkin','no_children','elderly']`, `HOUSEHOLD_STATUSES = ['draft','pending_review','active','active_imported','waiting_list','denied','inactive']`, `ROLE_IN_HOUSEHOLD = ['head','spouse','child','other_child','parent','sibling','other_adult']`, `TRI = ['yes','no','unsure']`, `HOUSING = ['renting','sharing','homeless','hospital','owned','damaged','displaced','other']`, `SCHOOLING = ['in_school','not_in_school','too_young','university']`, `PARENT_STATUS` (the mockup's 10 `ps_*` values without prefix: `deceased, missing, detention, separated_here, separated_elsewhere, unable, remarried, abandoned, unknown, other`), `ZAKAT_OUTCOMES = ['eligible','not_eligible_nisab','not_eligible_banu_hashim','not_eligible_non_muslim','needs_review']`, `WAKALAH_SCOPES = ['orphan','rent','school','other']`, `CONSENT_METHODS = ['signature','thumbprint','verbal_witness']`, `DENY_REASONS = ['criteria','duplicate','unverified','moved','other']`, `REVIEW_KINDS = ['application','safeguarding_visit','missing_documents','zakat_review']`, `DOC_MISSING_REASONS = ['lost','elsewhere','being_issued','never_had','other']`.
  - `PersonInputSchema` (first/father/family name in one language pair `name_ar`/`name_en`, at least one required; `dob` ISO date; `gender`; `idNumber?` digits-normalized string; `phone?` E.164 after `normalizeDigits`; `maritalStatus?`; `muslim: Tri`; `sayyid: Tri`; `wealth?: WealthAnswers`; `roleInHousehold`; `relationToHead?`).
  - `WealthAnswersSchema`: `{ currency, monthlyIncome, cash, gold, silver, otherAssets, owedToThem, debts }`, each a `MoneySchema` amount string ≥ 0 in one currency.
  - `IntakeInputSchema`: `{ familyType, units: FamilyUnitInput[], address, housing, children, fatherDetails?, caretaker?, medical?, caseWorkerNotes?, consent: { privacyNoticeVersion, wakalahWordingVersion, perPerson: { personKey: string; agreed: boolean }[] } }` where each `FamilyUnitInput` is `{ key, headKey, members: PersonInput & { key } }`.
  - `ZakatSettingsInputSchema`: `{ countryId: uuid|null, goldNisabGrams, silverNisabGrams, thresholdMetal: 'gold'|'silver', priceSource: 'global'|'local', banuHashimMayReceive: boolean, reassessMonths: 6|12|24|null /* null = ad hoc */, childRule: 'follow_guardian'|'own_wealth_only', reason, reference }`, all required.
  - `ReviewDecisionSchema`: discriminated union on `decision`: `approve {programIds: uuid[] (min 1), meeting: {date, method: 'in_person'|'video'}, comment?}`, `waiting_list {programIds (min 1), meeting, comment?}`, `deny {reason: DenyReason, comment?}` (comment required when `reason='other'`).
- The stub controller returns `501` for every Phase 2 route with the real `@Permission` and request schema, so `openapi.json` and `apps/web/src/api/schema.ts` regenerate and the web tasks can start.

- [ ] **Step 1: Write failing tests:** `PersonInputSchema` accepts `idNumber: '٢٩٨٠١٠١'` as `'2980101'` and phone `'٠٥٩٩ ١٢٣ ٤٥٦'` with country code `+970` as `'+970599123456'`; rejects a person with neither `name_ar` nor `name_en`; `WealthAnswersSchema` rejects mixed currencies and negative amounts; `ZakatSettingsInputSchema` rejects a missing `childRule` and missing `reassessMonths` key (null is allowed, absent is not); `ReviewDecisionSchema` rejects `deny` with `reason:'other'` and no comment, and `approve` with `programIds: []`.
- [ ] **Step 2: Run** `pnpm test packages/shared`. Expected: FAIL.
- [ ] **Step 3: Implement** the schemas and the stub controller; register it in `AppModule`; run `pnpm --filter @bms/api openapi` and `pnpm --filter @bms/web gen:api`.
- [ ] **Step 4: Run** `pnpm test packages/shared` and the guard-all-routes test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): Phase 2 contracts and OpenAPI stubs`.

### Task 2: Arabic name normalization and search index

**Files:**
- Create: `db/migrations/0015_name_normalize.sql`
- Test: `db/name-normalize.test.ts`

**Interfaces:**
- Produces: `create extension if not exists pg_trgm;` and `app.normalize_name(t text) returns text language sql immutable parallel safe` with the rules of §8: alef forms `أإآٱ→ا`, `ة→ه`, `ى→ي`, remove diacritics U+064B–U+0652 and U+0670, remove tatweel U+0640, `ؤ→و`, `ئ→ي`, `ی→ي`, `ک→ك`, lowercase Latin, collapse whitespace, remove the space after `عبد` (`عبد ال…` → `عبدال…`), and drop a leading `ال` from each word of length > 3. Execute granted to all app roles.

- [ ] **Step 1: Write failing tests** asserting equal output for each pair: `أحمد`/`احمد`, `عبد الله`/`عبدالله`, `فاطمة`/`فاطمه`, `مصطفى`/`مصطفي`, `سُعَاد`/`سعاد`, `محـــمد`/`محمد`, `علی`/`علي`, `الحسن`/`حسن`, `Ahmad  ALI`/`ahmad ali`; and different output for `علي`/`عل`.
- [ ] **Step 2: Run** `pnpm test db/name-normalize`. Expected: FAIL.
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): Arabic name normalization function`.

### Task 3: Families schema (households, persons, relations, contacts, case notes)

**Files:**
- Create: `db/migrations/0016_families.sql`
- Test: `db/families.test.ts`

**Interfaces:**
- Produces tables (all with `id`, `created_at`, `created_by`, `country_id` where marked *):
  - `households`* : `ref_code text unique null` (set on approval), `status text check in HOUSEHOLD_STATUSES`, `family_type`, `intake_source text check in ('staff','import')`, `preferred_language text check in ('ar','en')`, `case_worker_id uuid references users`, `address jsonb`, `housing jsonb`, `collected_twice boolean default false`, `approved_at`, `approved_by`.
  - `persons`* : `household_id references households`, `role_in_household`, `name_ar`, `name_en`, `name_search text generated always as (app.normalize_name(coalesce(name_ar,'') || ' ' || coalesce(name_en,''))) stored`, `dob date`, `gender text check in ('female','male')`, `marital_status`, `id_number_enc bytea`, `id_last4 text`, `id_hmac bytea`, `photo_document_id uuid null`, `details jsonb` (schooling, working, arrival date, father/caretaker details), `deceased boolean default false`.
  - `person_relations`* : `person_id`, `related_person_id null`, `relation text check in ('father','mother','guardian')`, `status text check in PARENT_STATUS null`, `details jsonb` (name when the relative isn't a person row, death date/place/cause, since dates).
  - `household_links`* : `household_id`, `linked_household_id`, `reason text check in ('split_at_intake','married_child','parents','in_laws','relative')`.
  - `phone_numbers` (global, notify-owned, no country): `e164 text unique`, `opt_in boolean default false`. `person_contacts`* : `person_id`, `phone_number_id null`, `email citext null`, `contact_role text check in ('own','relative','neighbour')`, `consent jsonb`.
  - `case_notes`* : `household_id`, `person_id null`, `program_id null`, `body text`.
  - `ref_code_counters(country_id pk, next int)` and `app.next_ref_code(p_country uuid) returns text` (security definer, `TP-` + country code + `-` + 5-digit zero-padded; row lock).
- Indexes: `persons (country_id, name_search gin_trgm_ops)` (GIN), `persons (country_id, id_hmac)`, `persons (country_id, household_id)`, `households (country_id, status, id)`, `households (country_id, ref_code)`, `person_contacts (country_id, phone_number_id)`.
- Audit: `attach_audit('persons', array['id_number_enc','id_hmac'])`; every other table plain.
- Grants: `app_api` select/insert/update on these tables (no delete, except `case_notes` none), `app_worker` nothing (definer functions in Task 11).

- [ ] **Step 1: Write failing tests:** RLS: a user in GZ sees GZ persons only, a user in GZ+WB sees both, not EG; `app_api` cannot delete a person; inserting `name_ar='عبد الله'` makes `name_search` equal `app.normalize_name('عبدالله')`; `app.next_ref_code` returns `TP-GZ-00001` then `TP-GZ-00002`, and `TP-EG-00001` independently; the audit row for a person insert does not contain `id_number_enc` or `id_hmac` values, only their names in `changed_fields`.
- [ ] **Step 2: Run** `pnpm test db/families`. Expected: FAIL.
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: Run** it, plus `db/migrations.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): households, persons, relations, contacts and case notes`.

### Task 4: ID number encryption and HMAC

**Files:**
- Create: `apps/api/src/platform/id-number.ts`, `apps/api/src/platform/id-number.fake.ts`
- Modify: `apps/api/src/platform/platform.module.ts`, `apps/api/package.json` (`@aws-sdk/client-kms`), `infra/scripts/render-env.sh` (`ID_NUMBER_KEY_ID`), `infra/lib/compute-stack.ts` or the SSM seeding so `/bms/id-number-key-id` exists, `infra/test/render-env.test.ts`
- Test: `apps/api/src/platform/id-number.test.ts`

**Interfaces:**
- Produces: `ID_NUMBERS` Symbol token and
  ```ts
  interface IdNumbers {
    seal(plain: string): Promise<{ enc: Buffer; last4: string; hmac: Buffer }>;
    open(enc: Buffer): Promise<string>;
    hmac(plain: string): Buffer;
  }
  ```
  `KmsIdNumbers` uses AES-256-GCM with a data key from `GenerateDataKey` (key id `ID_NUMBER_KEY_ID`), caches the plaintext data key in memory for 24 h, stores `[version byte 1][encrypted data key length u16][encrypted data key][12-byte IV][ciphertext][16-byte tag]`, and decrypts unknown data keys with one `Decrypt` call each, cached. `hmac` is HMAC-SHA256 with `ID_HMAC_KEY` over the digits-only, leading-zero-preserving value. `FakeIdNumbers` uses a fixed local key for tests.
- Never logs the plain value or the HMAC key (a test greps captured logs).

- [ ] **Step 1: Write failing tests:** `open(seal('29801011234567').enc)` round-trips; `last4` is `'4567'`; `hmac('29801011234567')` equals `hmac('٢٩٨٠١٠١١٢٣٤٥٦٧')` (digits normalized first) and differs for one changed digit; 1,000 `seal` calls make **one** `GenerateDataKey` call (mock KMS client); a tampered ciphertext byte throws; no captured log line contains `29801011234567`.
- [ ] **Step 2: Run** `pnpm test apps/api/src/platform/id-number`. Expected: FAIL.
- [ ] **Step 3: Implement** with `node:crypto` and `@aws-sdk/client-kms`; bind `FakeIdNumbers` in the test harness and `KmsIdNumbers` in production by `NODE_ENV`; add `ID_NUMBER_KEY_ID` to `render-env.sh` (read strictly like the other parameters) and its infra test.
- [ ] **Step 4: Run** it and `pnpm test infra`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): envelope-encrypted ID numbers with HMAC for duplicates`.

### Task 5: Composite keyset pagination

**Files:**
- Modify: `apps/api/src/platform/pagination.ts`
- Test: `apps/api/src/platform/pagination.test.ts`

**Interfaces:**
- Produces: `encodeKeyCursor(values: (string|null)[], id: string): string` and `decodeKeyCursor(cursor: string|undefined, arity: number): { values: (string|null)[]; id: string } | null` (base64url JSON, 422 `invalid_cursor` on bad shape), and `toKeyPage<T extends { id: string }>(rows: T[], q: PageQuery, key: (row: T) => (string|null)[]): Page<T>`. SQL callers use a row comparison `(sort_col, id) > (${v}, ${id}::uuid)`.

- [ ] **Step 1: Write failing tests:** round-trip of `(['عبد الله'], uuid)`; arity mismatch gives 422; a 3-page walk over 120 rows sorted by `name collate "ar-x-icu", id` against a real database returns every row once, in order.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): composite keyset cursors`.

### Task 6: Zakat rules engine (pure, shared)

**Files:**
- Create: `packages/shared/src/zakat.ts`
- Test: `packages/shared/src/zakat.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type ZakatSettings = { goldNisabGrams: string; silverNisabGrams: string; thresholdMetal: 'gold'|'silver';
    banuHashimMayReceive: boolean; childRule: 'follow_guardian'|'own_wealth_only' };
  type Prices = { goldUsdPerGram: string; silverUsdPerGram: string; usdPerUnit: string /* answers' currency */ };
  type Answers = { muslim: Tri; sayyid: Tri; wealth: WealthAnswers | null };
  type Assessment = { outcome: ZakatOutcome; reasons: string[]; netWealthUsdMinor: bigint | null;
    nisabUsdMinor: bigint | null; closeToNisab: boolean };
  function assessAdult(a: Answers, s: ZakatSettings | null, p: Prices | null): Assessment;
  function assessChild(own: Answers, guardian: Assessment | null, fatherSayyid: Tri,
    caretakerRelated: boolean, s: ZakatSettings | null, p: Prices | null): Assessment;
  ```
  Precedence (ZakatAssessment): no settings or no prices → `needs_review` (`no_settings` / `no_rate`); `muslim='no'` → `not_eligible_non_muslim`; `sayyid='yes'` and not `banuHashimMayReceive` → `not_eligible_banu_hashim`; any `unsure` or missing wealth → `needs_review`; net ≥ nisab → `not_eligible_nisab`; else `eligible`, with `closeToNisab` when net ≥ 80% of nisab. Net = cash + gold + silver + other + owed − debts (income is recorded, not counted). Nisab = threshold-metal grams × USD/gram, rounded half-to-even to cents. Children: own wealth ≥ nisab → `not_eligible_nisab`; `fatherSayyid='yes'` → Banu Hashim rule; `unsure` father lineage → `needs_review`; then `follow_guardian` with a related caretaker returns the guardian's outcome (reason `follows_guardian`), and a non-related caretaker or `own_wealth_only` assesses own answers.

- [ ] **Step 1: Write failing tests** for each precedence row with the mockup numbers: gold 87.48 g at `100.00` USD/g gives nisab `874800` cents; ILS answers with cash `30000.00` at `usdPerUnit 0.2702702703` give net `810811` cents → eligible, `closeToNisab` true; cash `33000.00` → `not_eligible_nisab`; `muslim:'unsure'` → `needs_review`; `sayyid:'yes'` with `banuHashimMayReceive:false` → Banu Hashim; settings `null` → `needs_review` `no_settings`; a child of an eligible mother (related) → eligible `follows_guardian`; the same child with `fatherSayyid:'yes'` → Banu Hashim; with a non-related caretaker and no own wealth → eligible on own status; a child with own inherited gold above nisab → `not_eligible_nisab`.
- [ ] **Step 2: Run** `pnpm test packages/shared`. Expected: FAIL.
- [ ] **Step 3: Implement** with `bigint` and the existing `toUsdMinor`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): zakat rules engine`.

### Task 7: Staff intake API (draft, submit, family units)

**Files:**
- Create: `db/migrations/0017_intake.sql` (`intake_submissions`* `(status text check in ('draft','submitted'), payload jsonb, submitted_at, household_ids uuid[])`; payload strips `idNumber` before storage and keeps it only in `persons`)
- Create: `apps/api/src/modules/families/{families.module,intake.controller,intake.service,family-units}.ts`; delete `families.stubs.controller.ts` routes as they become real
- Test: `apps/api/src/modules/families/family-units.test.ts`, `intake.e2e.test.ts`

**Interfaces:**
- Produces:
  - `splitFamilyUnits(input: IntakeInput): PlannedUnit[]` (pure): the main unit, plus a separate unit for each married child aged ≥ 15 living in the home, each divorced or widowed child ≥ 15 with own income or own children, each relative adult marked "own unit", and the parents or in-laws as one unit each (mockup Section 2 and 4 rules). `pickHead(unit, familyType): personKey`: husband in a married couple; else the parent; for caretakers the man, else the woman; a single mother stays head when other men live with her.
  - `POST /api/intake/drafts` (`intake`) → `{ id }`; `PUT /api/intake/drafts/:id` saves payload; `POST /api/intake/drafts/:id/submit` (`@Idempotent`) → `{ householdIds }`. Submit in one transaction: validate with `IntakeInputSchema` + `refineIntake` (required fields per family type, consent ticked for every person, wakalah and privacy acknowledged), create households (`status='pending_review'`, `intake_source='staff'`), persons (`IdNumbers.seal`), relations, links between units, contacts, the first case note, wakalah rows (Task 10 service), assessments (Task 9 service), and review items (Task 13 service: `application` per unit, plus `safeguarding_visit` for `nonkin`, plus `missing_documents` when any required document is marked missing).
  - Duplicate warning (not blocking): submit returns `409 possible_duplicate` with `{ matches: [{ householdId, refCode, personName, matchedOn: 'id'|'phone'|'name_dob' }] }` unless the body has `confirmDuplicates: true`.

- [ ] **Step 1: Write failing tests:** `splitFamilyUnits` on a two-parent form with a married 24-year-old son and his wife and child living in the home returns 2 units, the son head of the second, `household_links.reason='married_child'`; a single-mother form with her father living with her returns 2 units only if the father is marked "own unit", otherwise 1 unit with the mother as head; e2e: an Intake Only user submits, gets 2 households `pending_review` with no `ref_code`; a GZ-only user posting with `x-country-id` EG gets 403; submitting with one person's consent unticked gives 422 `consent_missing`; the same national ID as an existing person gives 409 `possible_duplicate`, and resubmitting with `confirmDuplicates:true` succeeds; a retried submit with the same `Idempotency-Key` returns the same household ids.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** these and the guard-all-routes test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(families): staff intake with family units and duplicate warning`.

### Task 8: Beneficiaries list, search, household and person records

**Files:**
- Create: `apps/api/src/modules/families/{households.controller,households.service}.ts`
- Test: `apps/api/src/modules/families/households.e2e.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/households` (`beneficiaries`, country): filters `status`, `zakat` (head's current outcome), `programId`, `source`, `q`; sorted by head `name collate "ar-x-icu"`, `id` with composite cursors (Task 5). `q` matches `name_search % app.normalize_name(q)` (trigram) **or** phone `e164` after normalization **or** `ref_code` (case-insensitive) **or** `id_hmac = hmac(q)` when `q` is 6+ digits. Rows: `{ id, refCode, head: { nameAr, nameEn }, familyType, dependents, programs: [{id, status}], zakat: ZakatOutcome|null, status, approvedAt }`. No ID numbers, no medical data.
  - `GET /api/households/:id` (`records`): the household, its members (with `idLast4` only), relations, links (with each linked household's ref code and head name), case notes, each person's current determination and active wakalah scopes. Medical fields only when the caller has `medical` (Task 12).
  - `PATCH /api/persons/:id` (`records`), `POST /api/households/:id/members` (`records`), `POST /api/households/:id/head` `{ personId, reason }` (`records`), `POST /api/households/:id/notes` (`records`).
  - `POST /api/persons/:id/id-number` (`records`, `@Idempotent`) returns the full number and writes `app.audit_business('id_decrypt', null, {personId, countryId})`.
  - Page timing: list p95 under 500 ms on 5,000 persons (checked with `EXPLAIN ANALYZE` in the test against a seeded table; the plan uses the trigram index and starts with `country_id`).

- [ ] **Step 1: Write failing tests:** search `احمد` finds `أحمد`; search by `+970599123456` and by `0599 123 456` with country code finds the household; `TP-GZ-00001` and `tp-gz-00001` both work; search by the full ID number finds it, and by its last 4 alone does not; the list never contains `idNumber`; a View Only user gets 403 on `PATCH`; decrypting an ID writes one `id_decrypt` audit row and its response is the plain number; the `EXPLAIN` of the list query on 5,000 seeded persons uses `persons_country_id_name_search_idx`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(families): beneficiaries list, search and household records`.

### Task 9: Zakat settings versions, assessments and determinations

**Files:**
- Create: `db/migrations/0018_zakat.sql`
- Create: `apps/api/src/modules/zakat/{zakat.module,settings.controller,settings.service,assessments.controller,assessments.service}.ts`
- Test: `db/zakat.test.ts`, `apps/api/src/modules/zakat/zakat.e2e.test.ts`

**Interfaces:**
- Produces tables:
  - `zakat_settings_versions` (`country_id uuid null` = global, every Task 1 settings field, `reason`, `reference`, `effective_from timestamptz default now()`); RLS readable for `country_id is null or in staff countries`.
  - `zakat_assessments`* (`person_id`, `answers jsonb` (Answers, amounts as strings), `settings_version_id null`, `rate_ids uuid[]`, `nisab_usd_minor bigint null`, `net_wealth_usd_minor bigint null`, `outcome`, `reasons text[]`, `close_to_nisab boolean`, `change_reason_kind text check in ('intake','change','correction','recheck','import')`, `change_detail text`).
  - `zakat_eligibility_determinations`* (`person_id`, `status`, `reason`, `valid_from`, `valid_to null`, `assessment_id`, `rate_ids`, `settings_version_id`); partial unique index on `(person_id) where valid_to is null`.
  - Immutability trigger: only `valid_to` may change on determinations; assessments never change.
- `ZakatService` (exported for families and the worker):
  - `currentSettings(tx, countryId): Promise<SettingsRow|null>` (country row if it exists, else global).
  - `assess(tx, ctx, personId, answers, kind, detail?): Promise<Assessment>`: picks settings and prices (latest confirmed XAU, XAG and the answers' currency on or before today), runs Task 6, inserts the assessment, closes the open determination and opens a new one with `valid_to` = `valid_from + reassessMonths` (null for ad hoc), and creates a `zakat_review` item when the outcome is `needs_review`. For a child (`role_in_household` in `child`, `other_child`, under 18), it resolves the guardian from `person_relations` (the parent they live with, else the unit's head as caretaker), uses the guardian's **current** determination, the father's Sayyid answer from the father's person row or relation `details`, and whether the caretaker is related (`kin` vs `nonkin`), then calls `assessChild`.
  - Whenever an adult's determination changes, the children who follow them are re-assessed in the same transaction (`kind='recheck'`).
  - `POST /api/zakat/settings` (`zakat_settings`, global; locked permission) with `?preview=true` returning `{ becomeEligible, becomeIneligible, ineligibleWithBalance: 0 }` (balances arrive in Phase 3) computed from stored answers without writing.
  - `GET /api/zakat/settings?countryId=`, `POST /api/persons/:id/assessments` (`zakat_assessment`), `GET /api/persons/:id/assessments` (`zakat_assessment` or `zakat_review`).
- A determination whose `valid_to` has passed is reported as `needs_review` (reason `expired`) by every read.

- [ ] **Step 1: Write failing tests:** updating an assessment row fails with 42501; updating a determination's `status` fails while setting `valid_to` works; with no settings version, `assess` stores `needs_review`/`no_settings` and creates a `zakat_review` item; after a Sharia Reviewer posts settings (gold 87.48 g, threshold gold, 12 months, Banu Hashim false, `follow_guardian`), the same answers give `eligible` with `valid_to` 12 months later; a Case Worker posting settings gets 403, and a per-person override granting `zakat_settings` to a Case Worker still gets 403; the preview returns counts and writes nothing; a determination with `valid_to` yesterday reads as `needs_review` `expired`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(zakat): settings versions, assessments and determinations`.

### Task 10: Wakalah authorizations

**Files:**
- Create: `db/migrations/0019_wakalah.sql`
- Create: `apps/api/src/modules/zakat/{wakalah.controller,wakalah.service}.ts`
- Test: `apps/api/src/modules/zakat/wakalah.e2e.test.ts`

**Interfaces:**
- Produces:
  - `wakalah_scope_uses` (global reference, seeded): `(scope, event_type, method)` rows for `orphan`, `rent`, `school`, `other`. Phase 2 seeds the scopes with an empty use list; Phase 3 adds the event types and the hard check (§4).
  - `wakalah_authorizations`* : `person_id` (the principal), `signed_by_person_id` (self, or the guardian for a child), `on_behalf_of_minor boolean`, `scopes text[]` (subset of `WAKALAH_SCOPES`, min 1), `other_project text null` (required when `other` is in scopes), `wording_version text`, `consent_method`, `witness_name text null` (required for `verbal_witness`; a second witness name too), `staff_user_id`, `valid_from date`, `valid_until date null` (null = until revoked), `revoked_at`, `revoked_by`, `revoke_reason`. Only the three revoke columns may change.
  - `WakalahService.record(tx, ctx, input)`, `activeFor(tx, personId, on: Date): Promise<Row[]>`.
  - `POST /api/persons/:id/wakalah` (`records`), `POST /api/wakalah/:id/revoke` `{ reason }` (`records`), `GET /api/persons/:id/wakalah` (`records`).

- [ ] **Step 1: Write failing tests:** recording `scopes:['orphan','school']` for a mother and her 4 minor children creates 5 rows, with the children's rows `on_behalf_of_minor=true` signed by her; `verbal_witness` without two witness names gives 422; `other` without `other_project` gives 422; revoking sets the three columns and the row stops appearing in `activeFor`; updating `scopes` fails with 42501; a row with `valid_until` yesterday is not active.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(zakat): scoped, versioned wakalah authorizations`.

### Task 11: Daily eligibility recheck and in-app notifications

**Files:**
- Create: `db/migrations/0020_recheck.sql` (`staff_notifications` (`user_id`, `country_id`, `kind`, `payload jsonb` with ids only, `read_at`); definer functions `app.recheck_candidates(p_country uuid)` and `app.write_recheck(...)` granted to `app_worker`)
- Create: `apps/worker/src/jobs/zakat-recheck.ts`; modify `apps/worker/src/boss.ts`, `packages/shared/src/email.ts` (`ZAKAT_RECHECK_QUEUE='zakat.recheck'`)
- Modify: `apps/api/src/modules/rates/rates.service.ts` (enqueue the recheck in the confirming transaction), `apps/api/src/modules/zakat/settings.service.ts` (enqueue on a new version)
- Create: `GET /api/notifications`, `POST /api/notifications/:id/read` (`@Authenticated`)
- Test: `apps/worker/src/jobs/zakat-recheck.test.ts`

**Interfaces:**
- Consumes: Task 6 engine, Task 9 tables.
- Produces: `recheck(deps, { countryId: string|null, reason: 'rates'|'settings' }): Promise<{ checked: number; changed: number }>`. For each person with an open determination in scope, re-run the engine (adults first, then children, so a child follows the guardian's new outcome) on the **latest stored answers** with the new prices or settings; write a new assessment (`kind='recheck'`) and determination **only when the outcome changes**; always write one business audit row `zakat_recheck` with `{countryId, checked, changed}` (the mockup's "Daily gold rate updated → 2 statuses rechecked"). For each changed household, one `staff_notifications` row for its case worker, and one name-free staff email per case worker per run (`STAFF_EMAIL_ZAKAT_CHANGES`, template text: "There are zakat status changes to review." plus a link).
- Daily cron `30 3 * * *` UTC also marks expired determinations' households into `zakat_review` items once.

- [ ] **Step 1: Write failing tests:** with 3 persons, raising the gold price so one crosses the nisab writes 1 new determination, 3 checked, 1 changed, and 1 audit row; running it again writes nothing new and still audits; a person whose answers contain `unsure` stays `needs_review` and never becomes `eligible`; the case worker gets one notification and one email, and the email body contains neither the person's name nor any `ZAKAT_OUTCOMES` value; a country with its own settings version is rechecked with those, not the global ones.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(worker): daily zakat recheck with name-free notices`.

### Task 12: Document types, documents and medical records

**Files:**
- Create: `db/migrations/0021_documents.sql`
- Create: `apps/api/src/modules/families/{documents.controller,documents.service,file-store}.ts`; modify `apps/api/src/platform/tx.ts` (set `app.medical_country_ids` from the user's `medical` countries, tx-local, next to `app.country_ids`), `apps/api/package.json` (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`), `infra/scripts/render-env.sh` (`FILES_BUCKET`), `infra/scripts/seed-params.sh` or the data stack output so `/bms/files-bucket` exists, `infra/test/render-env.test.ts`
- Test: `apps/api/src/modules/families/documents.e2e.test.ts`

**Interfaces:**
- Produces:
  - `document_types` (global reference, `name_ar`, `name_en`, `area text check in ('general','medical')`, `active`), seeded with the mockup's 11 general and 6 medical types; `upload_field_defaults(field text pk, document_type_id)` seeded with the mockup's mapping. CRUD at `/api/document-types` (`document_types`, global; locked).
  - `documents`* : `person_id`, `household_id`, `document_type_id`, `s3_key`, `sha256 text`, `size_bytes`, `content_type`, `status text check in ('pending_upload','uploaded','missing','requested')`, `missing_reason text null`.
  - `medical_needs`* (`person_id`, `conditions text[]`, `diagnosis`, `treatment text check in ('yes','no','interrupted','waiting')`, `urgency text check in ('routine','ongoing','urgent','critical')`, `mobility`, `evacuated boolean`, `monthly_cost` Money, `details jsonb`).
  - RLS: `documents` of medical types and `medical_needs` require a second check, `app.can_medical()` (true when the session's GUC `app.medical_country_ids` contains the row's country). The API sets that GUC in `withTx` from the user's `medical` permission. A row the caller can't see is a 404.
  - `FileStore` port: `presignPut(key, contentType, size): Promise<string>`, `presignGet(key, filename): Promise<string>` (5 min), `head(key): Promise<{ sha256: string; size: number } | null>`. `S3FileStore` and `MemoryFileStore`.
  - `POST /api/persons/:id/documents` `{ documentTypeId, contentType, size }` → `{ documentId, uploadUrl }`; `POST /api/documents/:id/confirm`; `POST /api/persons/:id/documents/missing` `{ documentTypeId, reason }`; `GET /api/documents/:id/url` (audited `document_view`); allowed types `image/jpeg`, `image/png`, `image/webp`, `application/pdf`; size ≤ 10 MB.

- [ ] **Step 1: Write failing tests:** a Case Worker without `medical` gets 404 on a medical document's URL and sees no medical documents or `medical_needs` in the household response; the same user with a `medical` override sees them; an upload of `text/html` or 11 MB gives 422; `confirm` before the object exists gives 409; viewing writes one `document_view` audit row; a document type change is refused for a Case Worker.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** these and `pnpm test infra`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(families): documents, document types and restricted medical records`.

### Task 13: Review queue (applications, safeguarding, missing documents, zakat review)

**Files:**
- Create: `db/migrations/0022_review.sql` (`review_items`* `(kind, household_id, person_id null, assessment_id null, assigned_to null, status text check in ('open','done'), decision jsonb null, decided_by, decided_at)`; `enrollments`* `(household_id, person_id null, program_id, status text check in ('active','waiting_list','completed','ended'), started_on)`; `assessment_reviews`* per §4)
- Create: `apps/api/src/modules/families/{review.controller,review.service}.ts`
- Test: `apps/api/src/modules/families/review.e2e.test.ts`

**Interfaces:**
- Produces:
  - `ReviewService.open(tx, kind, refs)` used by Tasks 7, 9, 11, 12.
  - `GET /api/review?view=open|done&kind=&mine=&since=` (`beneficiaries`; `zakat_review` items only for `zakat_review` holders) with composite cursors, oldest first for `open`, newest first for `done`.
  - `POST /api/review/:id/decision` (`approve_applications`, `@Idempotent`) with `ReviewDecisionSchema`: `approve` sets the household `active`, assigns `ref_code` with `app.next_ref_code`, sets `approved_at/by`, creates `enrollments` for each program; `waiting_list` sets `waiting_list` and creates `waiting_list` enrollments; `deny` sets `denied`. Approve and waiting list are refused (422 `safeguarding_pending`) while the household's `safeguarding_visit` item is open.
  - `POST /api/review/:id/safeguarding` `{ visitedOn, outcome: 'no_concerns'|'concerns', comment? }` (`approve_applications`; comment required for `concerns`, also saved as a case note).
  - `POST /api/review/:id/zakat` `{ outcome: 'eligible'|'not_eligible_nisab'|'not_eligible_banu_hashim'|'not_eligible_non_muslim', reason }` (`zakat_review`): writes a new determination from the reviewer's decision, linked through `assessment_reviews`.
  - `POST /api/review/:id/undo` within the same UTC day, by the same decider, before any later change.
  - Separation of duties: the decider must not be the household's `created_by` (403 `own_intake`).

- [ ] **Step 1: Write failing tests:** approving assigns `TP-GZ-00001`, sets `active` and creates two enrollments; a decider who created the intake gets 403 `own_intake` even when they also hold Country Manager; approve without `meeting` gives 422; a `nonkin` household can't be approved until the safeguarding item is done; deny `other` without a comment gives 422; a Sharia Reviewer sees only `zakat_review` items and can decide one, and a Case Worker gets 403 on that route; undo restores `pending_review`, releases nothing from the ref-code counter (the code isn't reused) and is refused the next day.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(families): review queue with approval, waiting list and denial`.

### Task 14: Import tool API (mapping, validation, duplicates, dry run, commit)

**Files:**
- Create: `db/migrations/0023_import.sql` (`import_batches`* `(file_name, sha256, mapping jsonb, status text check in ('uploaded','validated','committed','failed'), summary jsonb)`; `import_rows`* `(batch_id, row_number int, raw jsonb /* ID column removed */, status text check in ('ok','error','duplicate','skipped','imported'), messages text[], household_id null)`)
- Create: `apps/api/src/modules/families/{import.controller,import.service,import-parse}.ts`; `apps/worker/src/jobs/import-commit.ts`
- Test: `apps/api/src/modules/families/import-parse.test.ts`, `import.e2e.test.ts`

**Interfaces:**
- Produces:
  - `parseImport(csv: Buffer, mapping: ImportMapping): ParsedRow[]` (pure). Columns map to `IMPORT_FIELDS` (household key, head flag, names, dob, gender, phone, ID number, relation, program codes, status `current|applicant`). UTF-8 with or without BOM; Arabic-Indic digits normalized; dates `YYYY-MM-DD` or `DD/MM/YYYY`.
  - `POST /api/imports` (`beneficiaries` + `approve_applications`, country; multipart CSV ≤ 5 MB, ≤ 5,000 rows) → batch; `POST /api/imports/:id/validate` → report `{ ok, errors, duplicates: [{ row, matchedOn, householdId? , otherRow? }] }` with duplicates found by `id_hmac`, phone and `normalize_name + dob`, both against existing persons and within the file; nothing is written outside `import_*` (**dry run**).
  - `POST /api/imports/:id/commit` (`@Idempotent`) enqueues `import.commit`; the job creates households: `current` → `active_imported` with a ref code and their enrollments; `applicant` → `pending_review` with an `application` item; every person gets an assessment of kind `import` with `needs_review` (§1); each row records `household_id`. Rows marked duplicate are skipped unless the batch mapping says `includeDuplicates`.
  - `GET /api/imports/:id` with the report and progress.

- [ ] **Step 1: Write failing tests:** a file with `٢٩٨٠١٠١١٢٣٤٥٦٧` and `29801011234567` on two rows reports one in-file duplicate; a row matching an existing person by `أحمد`/`احمد` + same dob is a duplicate; a missing head in a household key is an error with row number; validate writes no household; commit creates `active_imported` households with ref codes, every person `needs_review`, and `import_rows.household_id` set; `import_rows.raw` holds no ID number; a retried commit with the same key does not double-import.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(families): spreadsheet import with dry run and duplicate report`.

### Task 15: Web: intake form

**Files:**
- Create: `apps/web/src/features/intake/{Intake.tsx,PersonFields.tsx,Children.tsx,Address.tsx,Consent.tsx,useIntakeDraft.ts}`; modify `app/routes.tsx`, `app/Shell.tsx`, both catalogs
- Test: `apps/web/src/features/intake/intake.test.tsx`, `apps/web/e2e/intake.spec.ts`

**Interfaces:**
- Consumes: Task 1 schemas, Task 6 engine (live per-person zakat badge), Task 7 routes.
- One scrolling page with the mockup's numbered sections (family type, adults, address and housing, children, medical (only with `medical`), case worker notes, consent and wakalah). Draft autosaves (debounced 2 s) with `PUT`. "Family units this form will create · N" uses the same `splitFamilyUnits` (exported from shared if needed by both: move it to `packages/shared/src/family-units.ts`). Submit shows the duplicate list from a 409 and a "Submit anyway" button.

- [ ] **Step 1: Write failing tests:** choosing `single_mother` sets the applicant's sex to female; an Arabic-Indic ID typed in the ID field is shown and sent as Latin digits; the submit button stays disabled while any person's consent is unticked; e2e (mocked API) in Arabic: the page is `dir="rtl"`, a 409 shows the duplicate list, and confirming resubmits with `confirmDuplicates:true`.
- [ ] **Step 2: Run** `pnpm --filter @bms/web test` and `e2e`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS, and `web-size` stays under 200 KB for the starting bundle (intake is a lazy route).
- [ ] **Step 5: Commit** `feat(web): staff intake form`.

### Task 16: Web: beneficiaries list and family records

**Files:**
- Create: `apps/web/src/features/beneficiaries/{Beneficiaries.tsx,Household.tsx,PersonPanel.tsx,Documents.tsx,Medical.tsx}`; routes, nav, catalogs
- Test: `apps/web/e2e/beneficiaries.spec.ts`

**Interfaces:**
- Consumes: Task 8 and Task 12 routes.
- The list uses `useInfiniteQuery` with "Load more", filters as URL params, and Western digits for IDs and phones in `<Ltr>`. Household page: members table, linked households, case notes, documents (upload via presigned URL, missing-document reasons), medical section rendered only when the API returns it, "Show ID number" button that calls the decrypt route and hides the number again after 30 s.

- [ ] **Step 1: Write failing tests (e2e, mocked):** typing `احمد` sends `q=احمد` and renders results; "Load more" requests `cursor=`; a user without `medical` sees no Medical tab; "Show ID number" displays the number and it disappears after 30 s (fake clock); a 2-call budget per screen holds (count requests).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): beneficiaries list and household records`.

### Task 17: Web: zakat settings, assessments and wakalah

**Files:**
- Create: `apps/web/src/features/zakat/{ZakatSettings.tsx,Assessment.tsx,Wakalah.tsx}`; routes, catalogs
- Test: `apps/web/e2e/zakat.spec.ts`

**Interfaces:**
- Consumes: Tasks 6, 9, 10.
- Settings screen has empty fields (no defaults), a required reason and reference, and a preview step showing the counts before "Save". Assessment form (on the person panel) prefills the last answers, requires a reason kind and detail, and shows the live outcome from the shared engine. Wakalah form shows the scopes, the wording in Arabic and English with the version badge, signing-as (self or guardian with children chips), consent method and witnesses, validity.

- [ ] **Step 1: Write failing tests (e2e, mocked):** Save is disabled until every settings field is filled and the preview has been viewed; an `unsure` answer shows "Needs review" live; the wakalah form with `verbal_witness` requires two witness names; a Case Worker doesn't see the Zakat settings nav item.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): zakat settings, assessments and wakalah`.

### Task 18: Web: review queue and import

**Files:**
- Create: `apps/web/src/features/review/{Review.tsx,DecisionPanel.tsx}`, `apps/web/src/features/import/Import.tsx`; routes, nav (with the notifications bell from Task 11), catalogs
- Test: `apps/web/e2e/review.spec.ts`, `apps/web/e2e/import.spec.ts`

**Interfaces:**
- Consumes: Tasks 11, 13, 14.
- Review: open and done views, kind chips, "Assigned to me", decision panels as in the mockup (programs required, Assessment Meeting date and method, deny reasons with required comment for Other), safeguarding visit panel, zakat review panel for Sharia Reviewers, undo on today's own decisions. Import: upload, column mapping (dropdowns per column, remembered per country in local storage), validation report with row numbers, "Commit" only after a clean validate, progress.

- [ ] **Step 1: Write failing tests (e2e, mocked):** "Confirm approval" stays disabled until a program and the meeting date are chosen; a 403 `own_intake` shows the translated message; the import report lists duplicates with their row numbers and Commit is disabled while errors remain.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): review queue and family import`.

### Task 19: Phase 2 on staging

**Files:**
- Modify: `docs/runbooks/first-deploy.md` (new parameters `/bms/id-number-key-id`, `/bms/files-bucket`), `docs/plans/2026-12-08-bms-implementation-roadmap.md` (Phase 2 status), the rulings file for this phase `docs/plans/<date>-phase-2-rulings.md`

- [ ] **Step 1:** Set the two new SSM parameters on staging (needs the operator's approval), deploy through the pipeline, and run migrations.
- [ ] **Step 2:** Smoke test on staging with test data only: one intake per family type, an approval, a denial, an assessment with and without settings, a wakalah, a document upload, a 20-row import dry run and commit, and a recheck after confirming a test rate day.
- [ ] **Step 3:** Run the list query with `EXPLAIN ANALYZE` on staging after importing 5,000 synthetic persons; record p95 for `GET /api/households` and search (targets: under 500 ms). Delete the synthetic data afterwards.
- [ ] **Step 4: Commit** `docs: Phase 2 deployed to staging`.
