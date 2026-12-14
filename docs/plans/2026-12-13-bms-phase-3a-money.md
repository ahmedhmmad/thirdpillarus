# BMS Phase 3a: Money Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff log one-off and monthly-program aid for a person, with the zakat, wakalah, program and duplicate checks from the design. Finance records held-zakat receipts and spends in a double-entry ledger whose balances can never go wrong. Mistakes are fixed only by approved reversals. Events that need attention show in Needs review.

**Architecture:** One new API module, **money**. All writes to `assistance_events`, `event_resolutions`, `reversal_requests` and `ledger_*` go through `MoneyService`; each operation is one `withTx` transaction that writes the event, its journal, the cached balance and the audit row. The database enforces the rules a bug in the service could break: journals balance per currency (deferred constraint trigger), held balances never go below zero (`CHECK` on a balance kept by a definer trigger), and `app_api` can only insert and select money rows. The only change after saving is one `SECURITY DEFINER` function that clears a flag. The worker gets one job, the pending-rate sweep.

**Tech Stack:** As in Phases 1 and 2. New dev dependency: `fast-check` in `apps/api` (ledger property test). No new AWS resources.

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md`: §1 money scope, §3 roles and locked permissions, §4 money tables, and all of §5. Roadmap: `docs/plans/2026-12-08-bms-implementation-roadmap.md`. Rulings: `docs/plans/2026-12-10-phase-1-rulings.md`, `docs/plans/2026-12-12-phase-2-rulings.md`. Mockup: `Third Pillar – Beneficiary Management System-project/`: LogAssistance, WakalahLedger, Profile (Totals and Assistance history), NeedsReview, Programs.

**Phase 3 is split into three plans** (user decision, 2026-12-13): **3a Money** (this plan), **3b Distributions** (locations, distributions, partners and partner budgets, QR cards and distribution tokens, printing, online scanning, signed sheets, close with allocation, the "collected twice" review), and **3c Field app** (Flutter, offline, hub, sync). 3b and 3c are written once the plan before them is merged.

## Global Constraints
- Every Phase 1 and Phase 2 global constraint still applies: RLS form, `attach_audit`, `@Permission` on every route, en and ar keys for every string, keyset lists (50 by default, 200 at most; no `COUNT(*)` per request), logical CSS, `ar-u-nu-latn`, the bundle budget, ≤2 API calls per screen, UTC `timestamptz`.
- Migrations start at `db/migrations/0030_*.sql`, are append-only, and each gets a test in `db/`.
- Amounts are `amount_minor bigint` plus `currency char(3)`, never floats. The API sends amounts as **strings**. JOD has **3** decimals; ILS, EGP and USD have 2. Use `Money` from `packages/shared/src/money.ts` everywhere; never mix currencies.
- USD equivalent: the latest **confirmed** rate on or before the event date, stored **by id and by value**, rounded half-to-even to whole cents **when first calculated** (`toUsdMinor`). Reports add up stored values.
- A rate more than 3 days old shows a warning; saving is not blocked. No rate: Finance may enter one on the same screen; anyone else's event is saved with `pending_rate` and no USD value.
- An event's `status` is only `recorded` or `reversed`. Attention items are separate boolean flags: `pending_rate`, `needs_review`, `duplicate`.
- **No UPDATE, DELETE or TRUNCATE** for `app_api` on `assistance_events`, `event_resolutions`, `ledger_journals`, `ledger_entries`. The only post-save change is `app.resolve_event_flag(...)`: it clears one flag, writes an `event_resolutions` row, and sets `usd_amount_minor` once while it is null. Status becomes `reversed` only through a reversal.
- Hard checks block saving: zakat-funded aid needs the person the aid is **for** to be `eligible` on the event date (store `eligibility_id`); `held_trust` also needs a wakalah active on that date whose scope covers the event's type and method (`wakalah_scope_uses`); the program runs in the country and the household is enrolled (one-off programs excepted); amount > 0.
- Soft check: a recorded, non-reversed event for the same person, program and type within 30 days returns a warning; saving anyway needs a reason and sets `duplicate`.
- Only `held_trust` goes through the ledger. Pool zakat and sadaqah are assistance events only. Every journal has ≥2 lines that sum to zero **per currency**.
- Receipts carry a donor reference code (for example `D-2214`), never donor personal details.
- Locked permissions: rates and ledger (receipt, spend outside a distribution, payout, reversal of a journal, opening balance, conversion) are **Finance only**; System Admin does not hold them. Approving an event reversal is **Country Manager** (`approve_overrides`). An event with a held-zakat journal needs both. **Nobody approves a reversal of an entry they created.**
- Money-creating requests carry `Idempotency-Key` (`@Idempotent()`); a retry returns the first result, the same key with a different body is rejected.
- Isolation `READ COMMITTED` plus `SELECT … FOR UPDATE` on the account row.
- Staff emails never contain beneficiary names, amounts or zakat status.

## Calls made in this plan (overturn any)
1. **Partners move to 3b.** Nothing in 3a reads a partner; partner budgets are applied at distribution close.
2. **"From a distribution" mode** of Log assistance is built in 3b. 3a builds **One-off** and **Monthly program** (the other two mockup modes).
3. **New permission `assistance_log`** for Case Worker and Country Manager. `records_edit` is too wide: System Admin holds it and the spec gives logging aid to Case Workers. Reading events needs `records`.
4. **Programs get `one_off boolean not null default false`**, set in Program settings. Existing programs stay monthly (`false`); System Admin flips the one-off ones. One-off programs skip the enrollment check and are the only ones listed in One-off mode, as in the mockup.
5. **Fund model:** `fund in ('zakat','sadaqah')` and `funding_source in ('pool','held_trust')`; `held_trust` requires `fund = 'zakat'`. In the form, the Fund source select shows Zakat, Sadaqah, and (only to users holding `ledger_record_spend`) "Zakat held for them".
6. **Who the aid is for and who collected it:** `person_id` is the person the aid is for (all zakat checks use this person); `collected_by_person_id` is the household member who received it ("Given to" in the mockup, "Collected by" in the Profile history).
7. **Event types and methods** are fixed lists from the mockup: types `monthly_cash, food_parcel, rent, sponsorship_stipend, medical, education, winter_kit, other` (`other` needs `type_other` text); methods `mobile_wallet, cash, bank_transfer, voucher, in_kind`. In-kind events carry `item` and `quantity`, and the amount is the declared value.
8. **Wakalah scope uses (seed data, Sharia review needed):** `orphan` → `sponsorship_stipend, monthly_cash, education, food_parcel, winter_kit`; `rent` → `rent`; `school` → `education`; `other` → `other`. Every method is allowed, `in_kind` included (the design leaves in-kind held spends to the builder; the wakalah form covers buying goods on the person's behalf). Changing this is a data migration, not code.
9. **Ledger accounts:** per person and currency, kind `held` (cached balance, `CHECK >= 0`) and kind `payout_due` (cached balance, `CHECK >= 0`); per country and currency, organization kinds `zakat_received`, `zakat_paid_out`, `fx` (no cached balance). Sign: a person's balance is the sum of its entries; a receipt is `held +X / zakat_received −X`.
10. **Reversals are a request plus approvals** (`reversal_requests`): pool event → Country Manager; journal without an event (receipt, opening balance, payout, conversion) → Finance; held-trust event → both. The reversal posts when the last required approval lands. A receipt whose money is spent fails with `receipt_spent` because the balance check refuses it, so no separate rule is needed.
11. **Revoking a wakalah with a held balance:** when it is the person's last active wakalah and the `held` balance is above zero, the Phase 2 revoke endpoint refuses with 409 `held_balance`. Finance uses "Revoke wakalah & pay out balance" on the ledger page, which revokes, posts the payout journal for each currency, and closes the accounts in one transaction. A later reversal of a spend on a closed account credits the person's `payout_due` account; Finance pays that out with a second payout.
12. **`needs_review` resolution in 3a covers pool events only.** In 3a, web events never get `needs_review` (hard checks block them). Resolving a held-trust `needs_review` event by posting its journal or moving it to sadaqah comes with offline events in 3c. The definer function is generic now.
13. **Opening balances** are entered one at a time on the ledger page by Finance (person, currency, amount, source reference, date), kind `opening_balance`. No spreadsheet import: the design says the import is optional and never blocks Phase 3, and the number of held balances is small. Imported wakalahs use the Phase 2 wakalah form with a back-dated `valid_from`.
14. **Ledger page counters** (active wakalahs, zakat held in trust, expiring in 30 days, missing and needed) come from one definer query cached per country for 5 minutes in the API, not a summary table. "Zakat held in trust" is shown per currency, with a USD equivalent at the latest confirmed rates marked "≈".
15. **Statement download is CSV** (UTF-8 with BOM, so Excel opens Arabic correctly). PDF exports are Phase 4.
16. **Needs review gets a "Money" tab** listing flagged events and open reversal requests. The mockup has no money tab; it reuses the existing tab, row and panel classes. Recorded as a mockup gap.
17. **Proof of delivery** uploads through the Phase 2 presigned flow with a seeded document type `proof_of_delivery` (area `assistance`), linked by `assistance_events.proof_document_id`.

## Review Focus
1. **JOD amounts and Arabic input:** `٥٠٠٫٥٠٠` in JOD saves as `500500` minor units and shows `500.500`; `12.3456` JOD is rejected with a field error, not rounded. Test in Task 1 and Task 10.
2. **Eligibility on the event's date, not today:** a person eligible until 1 Nov and `not_eligible_nisab` from 2 Nov can receive zakat dated 31 Oct (the event stores the earlier determination) and is refused for 3 Nov. An event date after today in the country's time zone is refused. Test in Task 5.
3. **A double-clicked or retried Save** creates one event and one journal. The web form keeps one `Idempotency-Key` per open form, reused on retry, and a new one after "Save & log another". Test in Task 5 and Task 10.
4. **Two Finance users spending the last 100 ILS of one balance at the same moment:** exactly one succeeds; the other gets 409 `insufficient_balance`, and the balance is 0, never negative. Test in Task 4.
5. **Someone reversing their own entry**, including a Country Manager approving the reversal of an event they logged, and a Finance user approving a reversal of a receipt they recorded, is refused with 403 `own_entry`. Test in Task 6.

---

### Task 1: Phase 3a contracts (Zod schemas, permission, OpenAPI stubs)

**Files:**
- Create: `packages/shared/src/schemas/money.ts`; modify `packages/shared/src/schemas/index.ts`, `packages/shared/src/permissions.ts`, `packages/shared/src/money.ts`
- Create: `apps/api/src/modules/money/money.stubs.controller.ts` (temporary, deleted in Task 9)
- Test: `packages/shared/src/schemas/money.test.ts`, `packages/shared/src/money.test.ts`, `packages/shared/src/permissions.test.ts` (extend if present)

**Interfaces:**
- Produces:
  - Enums: `ASSISTANCE_TYPES`, `ASSISTANCE_METHODS` (call 7), `FUNDS = ['zakat','sadaqah']`, `FUNDING_SOURCES = ['pool','held_trust']`, `EVENT_FLAGS = ['pending_rate','needs_review','duplicate']`, `JOURNAL_KINDS = ['receipt','spend','payout','conversion','reversal','opening_balance']`, `REVERSAL_TARGETS = ['event','journal']`.
  - `LogAssistanceSchema`: `{ personId, collectedByPersonId, programId, type, typeOther?, method, item?, quantity? (int ≥1), money: MoneySchema, fund, fundingSource, eventDate (ISO date), reference?, notes?, proofDocumentId?, duplicateReason? }`. Refinements: `typeOther` required when `type='other'`; `item` and `quantity` required when `method='in_kind'`; `fundingSource='held_trust'` requires `fund='zakat'`; amount > 0.
  - `ReceiptSchema`: `{ personId, money, donorRef: /^[A-Z]{1,4}-\d{1,8}$/, receivedOn, scope: WakalahScope, note? }`. `OpeningBalanceSchema`: `{ personId, money, sourceRef (1–100 chars), asOf }`. `ConversionSchema`: `{ personId, from: MoneySchema, toCurrency, reason }`. `RevokePayoutSchema`: `{ wakalahId, reason, method, reference? }`.
  - `ReversalRequestSchema`: `{ target: 'event'|'journal', targetId, reason (min 10 chars) }`. `ReversalDecisionSchema`: `{ decision: 'approve'|'reject', comment? }` (comment required on reject). `ResolveFlagSchema`: `{ flag: EventFlag, reason (min 5) }`.
  - `Money`: add `negate(): Money`, `isPositive(): boolean`, `sub(other: Money): Money` (same currency guard as `add`).
  - `PERMISSIONS` gains `assistance_log`; `ROLE_PERMISSIONS.case_worker` and `.country_manager` gain it. Not locked.
- The stub controller returns 501 for every route in Tasks 5–9 with the real `@Permission` and body schema; regenerate `openapi.json` and `apps/web/src/api/schema.ts`.

- [ ] **Step 1: Write failing tests:** `LogAssistanceSchema` accepts `{amount:'500.500',currency:'JOD'}` and rejects `'12.3456'` JOD and `'0'`; rejects `held_trust` with `fund:'sadaqah'`; rejects `type:'other'` without `typeOther`, and `in_kind` without `item`; `ReceiptSchema` rejects a `donorRef` containing a space or a name; `Money.parse('5.00','ILS').sub(Money.parse('5.01','ILS')).toString()` is `'-0.01'`; `sub` across currencies throws `CurrencyMismatchError`; `ROLE_PERMISSIONS.system_admin` does not include `assistance_log` and `finance` does not either.
- [ ] **Step 2: Run** `npx vitest run packages/shared`. Expected: FAIL.
- [ ] **Step 3: Implement** the schemas, the `Money` methods, the permission, and the stub controller; register it; regenerate the OpenAPI and web types.
- [ ] **Step 4: Run** `npx vitest run packages/shared` and the guard-all-routes test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): Phase 3a money contracts and OpenAPI stubs`.

### Task 2: Assistance events schema

**Files:**
- Create: `db/migrations/0030_assistance.sql`
- Test: `db/assistance.test.ts`

**Interfaces:**
- Produces:
  - `programs.one_off boolean not null default false`.
  - Seed rows in `wakalah_scope_uses` (call 8), and a `document_types` row `proof_of_delivery`.
  - `assistance_events`: `id`, `country_id`, `household_id`, `person_id`, `collected_by_person_id`, `program_id`, `type`, `type_other`, `method`, `item`, `quantity`, `amount_minor bigint`, `currency char(3) references currencies`, `fund`, `funding_source`, `event_date date`, `eligibility_id uuid null` (FK to determinations), `wakalah_id uuid null`, `rate_id uuid null`, `usd_per_unit numeric(20,10) null`, `usd_amount_minor bigint null`, `status text check in ('recorded','reversed') default 'recorded'`, `flag_pending_rate`, `flag_needs_review`, `flag_duplicate` booleans default false, `duplicate_reason`, `reverses_event_id uuid null unique`, `reference`, `notes`, `proof_document_id`, `source text check in ('web','distribution','device') default 'web'`, `created_by`, `created_at`. Checks: `amount_minor > 0 or reverses_event_id is not null`; `funding_source <> 'held_trust' or fund = 'zakat'`; `fund <> 'zakat' or eligibility_id is not null or flag_needs_review`; `(rate_id is null) = (usd_amount_minor is null)`; `flag_pending_rate = (rate_id is null)` at insert time (enforced in the insert trigger, since the definer clears both later).
  - `event_resolutions`: `id`, `country_id`, `event_id`, `flag`, `reason`, `usd_amount_minor null`, `rate_id null`, `resolved_by`, `created_at`.
  - Indexes: `(country_id, person_id, event_date desc, id)`, `(country_id, person_id, program_id, type, event_date)` for the duplicate check, partial `(country_id, created_at, id) where flag_pending_rate or flag_needs_review or flag_duplicate`, `(currency, event_date) where flag_pending_rate`.
  - Guard trigger: BEFORE UPDATE allows only changes made inside `app.resolve_event_flag` (a transaction-local setting `app.flag_resolution = 'on'`) and only to the three flags, `usd_amount_minor`, `rate_id`, `usd_per_unit` (null → value once), and `status` (`recorded` → `reversed`, only when `app.reversal = 'on'`). DELETE and TRUNCATE are refused.
  - `app.resolve_event_flag(p_event uuid, p_flag text, p_reason text) returns void`, security definer: locks the event, refuses a flag that is not set, clears it, and for `pending_rate` looks up the confirmed rate (same rule as the rates service), sets the USD value with half-even rounding, and writes `event_resolutions` and `app.audit_business('event_flag_cleared', …)`. Execute granted to `app_api` and `app_worker`.
  - `app.mark_event_reversed(p_event uuid)`, security definer, called only by the reversal service; sets `status='reversed'` once.
  - RLS `country_scope`, `owner_read`; `app_api` gets `select, insert` only; `app_worker` none (it uses the definer function). `attach_audit` on both tables.

- [ ] **Step 1: Write failing tests:** `app_api` gets `permission denied` on `update assistance_events set amount_minor = 1` and on `delete`; an insert with `amount_minor = 0` and no `reverses_event_id` fails; `held_trust` with `fund='sadaqah'` fails; `app.resolve_event_flag(id,'pending_rate','rate entered')` with a confirmed ILS rate `0.2702702703` on an event of `55500` ILS minor sets `usd_amount_minor = 15000` and writes one resolution row; calling it again fails (`flag not set`); a GZ user cannot see a WB event; RLS and the audit trigger are attached (the migrations test lists both tables).
- [ ] **Step 2: Run** `npx vitest run db/assistance`. Expected: FAIL.
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: Run** it and `npx vitest run db/migrations`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): assistance events with flag-only resolution`.

### Task 3: Held-zakat ledger schema

**Files:**
- Create: `db/migrations/0031_ledger.sql`
- Test: `db/ledger.test.ts`

**Interfaces:**
- Produces:
  - `ledger_accounts`: `id`, `country_id`, `kind text check in ('held','payout_due','zakat_received','zakat_paid_out','fx')`, `person_id null`, `currency`, `balance_minor bigint null`, `closed_at timestamptz null`. Checks: person kinds have `person_id` and `balance_minor >= 0` (not null); organization kinds have neither. Unique `(kind, person_id, currency) nulls not distinct` per country: `unique nulls not distinct (country_id, kind, person_id, currency)`.
  - `ledger_journals`: `id`, `country_id`, `kind` in `JOURNAL_KINDS`, `person_id`, `event_id null unique` (spend), `reverses_journal_id null unique`, `donor_ref null`, `source_ref null`, `scope null`, `rate_id null`, `memo`, `created_by`, `created_at`. Checks: `kind <> 'receipt' or donor_ref is not null`; `kind <> 'opening_balance' or source_ref is not null`; `kind <> 'reversal' or reverses_journal_id is not null`.
  - `ledger_entries`: `id`, `country_id`, `journal_id`, `account_id`, `currency`, `amount_minor bigint check (amount_minor <> 0)`. A BEFORE INSERT trigger checks the entry's currency equals the account's.
  - **Balance per currency:** a `deferrable initially deferred` constraint trigger on `ledger_entries` (after insert, for each row) checks that the journal's entries sum to zero for each currency and that the journal has ≥2 entries; it raises `23514 journal_unbalanced`. A journal with no entries at commit also fails (constraint trigger on `ledger_journals` insert).
  - **Cached balance:** an AFTER INSERT trigger (security definer) on `ledger_entries` adds `amount_minor` to `balance_minor` for `held` and `payout_due` accounts; the `CHECK (balance_minor >= 0)` raises `23514`, which the service maps to `insufficient_balance`. A posting to a closed `held` account raises `account_closed`.
  - `app.ensure_account(p_country uuid, p_kind text, p_person uuid, p_currency char(3)) returns uuid`, security definer: insert-or-select.
  - Grants: `app_api` `select, insert` on journals and entries, `select` on accounts, execute on `ensure_account`; no update or delete anywhere; `app.close_held_accounts(p_person uuid)` security definer sets `closed_at` once. RLS `country_scope` on all three; `attach_audit` on all three.

- [ ] **Step 1: Write failing tests:** a journal `held +1000 ILS / zakat_received −1000 ILS` commits and the `held` balance is 1000; a journal `+1000 / −999` fails at commit with `journal_unbalanced`; a journal with ILS lines `+1000/−1000` and USD lines `+270/−200` fails; a one-line journal fails; a spend of 1001 against a 1000 balance fails with the check violation and leaves 1000; an ILS entry on a USD account fails; `app_api` cannot update `balance_minor` directly; a posting to a closed account fails with `account_closed`.
- [ ] **Step 2: Run** `npx vitest run db/ledger`. Expected: FAIL.
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: Run** it and `npx vitest run db/migrations`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): double-entry held-zakat ledger`.

### Task 4: Ledger service (receipts, spends, opening balances, conversion)

**Files:**
- Create: `apps/api/src/modules/money/ledger.service.ts`, `money.module.ts`, `money.errors.ts`; modify `apps/api/src/app.module.ts`, `apps/api/package.json` (`fast-check` dev)
- Test: `apps/api/src/modules/money/ledger.e2e.test.ts`, `ledger.property.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type Line = { kind: AccountKind; personId?: string; money: Money; };
  class LedgerService {
    post(tx, ctx, j: { kind: JournalKind; personId: string; lines: Line[]; eventId?; reversesJournalId?; donorRef?; sourceRef?; scope?; rateId?; memo? }): Promise<{ journalId: string }>;
    recordReceipt(ctx, input: ReceiptInput): Promise<JournalView>;        // ledger_record_spend
    recordOpeningBalance(ctx, input: OpeningBalanceInput): Promise<JournalView>; // ledger_record_spend
    convert(ctx, input: ConversionInput): Promise<JournalView>;           // ledger_record_spend
    balances(tx, personId): Promise<{ currency; heldMinor: string; payoutDueMinor: string; closed: boolean }[]>;
  }
  ```
  `post` takes `SELECT … FOR UPDATE` on each person account (ordered by id, to avoid deadlocks) before inserting entries, so concurrent spends queue. It maps `23514` on a balance to `409 insufficient_balance` and `account_closed` to `409 account_closed`.
- Receipt: needs an active wakalah for the person on `receivedOn` covering `scope`, or 422 `no_wakalah`. Conversion: uses the confirmed rates for both currencies on the day (`from → USD → to`, half-even at the target's minor digits), lines `held −from / fx +from` and `held +to / fx −to`, and stores both rate ids in `memo`.

- [ ] **Step 1: Write failing tests (real Postgres):** a receipt of `576.00 USD` with `donorRef 'D-2214'` makes the held balance `576.00`; a receipt without an active wakalah gives 422 `no_wakalah`; **two concurrent spends of 100 ILS against a 100 ILS balance → exactly one 201 and one 409 `insufficient_balance`, final balance 0**; a conversion of 370.00 ILS at 0.27 USD/ILS gives `held ILS −370.00`, `held USD +99.90`, and both currencies sum to zero; a Case Worker and a System Admin get 403 on `recordReceipt`; **property test** (`fast-check`, 200 runs): any sequence of receipts, spends that fit, and reversals of earlier journals leaves every journal balanced per currency, every held balance equal to the sum of its entries and ≥0, and reversing everything returns all balances to zero.
- [ ] **Step 2: Run** `npx vitest run apps/api/src/modules/money/ledger`. Expected: FAIL.
- [ ] **Step 3: Implement** `LedgerService` and the module.
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): ledger service with receipts, spends and conversion`.

### Task 5: Logging assistance (checks, rates, duplicates, held spends)

**Files:**
- Create: `apps/api/src/modules/money/assistance.service.ts`, `assistance.checks.ts`, `assistance.controller.ts`
- Test: `apps/api/src/modules/money/assistance.e2e.test.ts`, `assistance.checks.test.ts`

**Interfaces:**
- Consumes: `LedgerService.post`, `RatesService.rateFor`.
- Produces:
  - `POST /api/assistance-events` — `@AnyPermission(['assistance_log','ledger_record_spend'],'country')`, `@Idempotent()`. A `held_trust` body needs `ledger_record_spend`; a `pool` body needs `assistance_log` (403 `forbidden_fund` otherwise). Returns `201 AssistanceEventView` or `409 { code: 'possible_duplicate', previous: { id, eventDate, amount, programId, type } }`.
  - `GET /api/assistance-events/check?personId&programId&type&eventDate&fund&fundingSource&currency` — the same checks without saving, for the form: `{ zakat: 'ok'|'not_eligible'|'no_wakalah'|'wakalah_scope', rate: { usdPerUnit, stale } | null, duplicate: previous | null }`.
  - `checkEvent(tx, input, today: string): Promise<CheckResult>` in `assistance.checks.ts`, pure over data loaded in one round of queries.
  - `AssistanceEventView`: `{ id, personId, collectedByPersonId, programId, type, typeOther, method, item, quantity, amount: string, currency, usdAmount: string|null, fund, fundingSource, eventDate, status, flags: EventFlag[], reversesEventId, journalId, createdBy, createdAt }`.
- Hard check codes (422): `not_eligible` (no `eligible` determination whose `[valid_from, valid_to)` covers the event date at 00:00 in the country's time zone), `no_wakalah`, `wakalah_scope`, `program_country`, `not_enrolled`, `future_date`, `person_household` (collector not in the same household). Held-trust: posts a `spend` journal `held −X / zakat_paid_out +X` in the event currency in the same transaction, even when the event is `pending_rate`.

- [ ] **Step 1: Write failing tests:** a sadaqah one-off event for an enrolled-or-one-off person saves with USD from the latest confirmed rate on or before the date (`555.00 ILS` at `0.2702702703` → `150.00`); with no rate it saves with `flags: ['pending_rate']` and `usdAmount: null`; a stale rate (4 days old) saves and the check endpoint returns `stale: true`; **the eligibility window test from Review Focus 2**; a zakat event for a child stores the child's own determination id, and a not-eligible child is refused even if the collector (guardian) is eligible; held-trust spend of `60.00 USD` with an `orphan` wakalah and type `education` posts a journal and lowers the balance; with only a `rent` wakalah → 422 `wakalah_scope`; a monthly program the household isn't enrolled in → 422 `not_enrolled`, a `one_off` program passes; a second `monthly_cash` for the same person and program within 30 days → 409 `possible_duplicate`, resubmitted with `duplicateReason` → 201 with `flags: ['duplicate']`; **the same `Idempotency-Key` twice → one event, one journal; same key, different amount → 422**; a GZ Case Worker posting with `x-country-id` WB → 403; a Case Worker sending `held_trust` → 403 `forbidden_fund`.
- [ ] **Step 2: Run** `npx vitest run apps/api/src/modules/money/assistance`. Expected: FAIL.
- [ ] **Step 3: Implement** the checks, the service and the controller; remove these routes from the stub controller.
- [ ] **Step 4: Run** it and the guard-all-routes test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): log assistance with zakat, wakalah, program and duplicate checks`.

### Task 6: Reversals with approvals

**Files:**
- Create: `db/migrations/0032_reversals.sql`, `apps/api/src/modules/money/reversal.service.ts`, `reversal.controller.ts`
- Test: `db/reversals.test.ts`, `apps/api/src/modules/money/reversal.e2e.test.ts`

**Interfaces:**
- Produces:
  - Table `reversal_requests`: `id`, `country_id`, `target`, `event_id null`, `journal_id null`, `reason`, `needs_manager bool`, `needs_finance bool`, `manager_approved_by null`, `finance_approved_by null`, `rejected_by null`, `reject_comment`, `status text check in ('open','done','rejected')`, `reversal_event_id null`, `reversal_journal_id null`, `requested_by`, timestamps. One open request per target (partial unique). RLS, audit, `app_api` select/insert, updates only through `app.decide_reversal(...)` (security definer, sets one approval column or rejects).
  - `POST /api/reversals` — any of `assistance_log`, `approve_overrides`, `ledger_record_spend`, `ledger_payout_revoke`; `@Idempotent()`. Sets `needs_manager`/`needs_finance` from call 10.
  - `POST /api/reversals/:id/decision` — manager side needs `approve_overrides`, finance side needs `ledger_record_spend` or `ledger_payout_revoke`; the server picks the side from the caller's permissions and what is still missing. 403 `own_entry` when the caller created the original event or journal.
  - `GET /api/reversals?status=open` — keyset, for the Needs review Money tab.
  - On the last approval, one transaction: insert the reversal event (`reverses_event_id`, negative amount, the original's `rate_id`, `usd_per_unit` and negated `usd_amount_minor`, same flags cleared), call `app.mark_event_reversed`, and, if a journal exists, post a `reversal` journal with negated lines. If the original's `held` account is closed, the restored amount goes to the person's `payout_due` account instead (call 11).

- [ ] **Step 1: Write failing tests:** a pool event reversal approved by a Country Manager who didn't log it → the original shows `status 'reversed'`, a reversal event with `−555.00 ILS` and `−150.00 USD` exists, and the person's USD total is back where it was; the CM who logged the event → 403 `own_entry`; a held-trust event reversal stays `open` after the CM approves and posts after Finance approves, restoring the balance; a receipt reversal after part of it was spent → 409 `receipt_spent` and no partial writes; a second open request on the same target → 409 `reversal_open`; reversing a reversal event → 422 `not_reversible`; reversing a spend after the account was closed credits `payout_due`.
- [ ] **Step 2: Run** `npx vitest run db/reversals apps/api/src/modules/money/reversal`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it, plus the ledger property test (now including reversals through this service). Expected: PASS.
- [ ] **Step 5: Commit** `feat(money): reversals with separation of duties`.

### Task 7: Wakalah revocation with payout

**Files:**
- Modify: `apps/api/src/modules/zakat/wakalah.service.ts`
- Create: `apps/api/src/modules/money/payout.service.ts`; routes in `ledger.controller.ts` (created here)
- Test: `apps/api/src/modules/money/payout.e2e.test.ts`; extend `apps/api/src/modules/zakat/wakalah.e2e.test.ts`

**Interfaces:**
- Produces:
  - Phase 2 revoke refuses with 409 `held_balance` when it is the person's last active wakalah and any `held` balance is above zero.
  - `POST /api/ledger/revoke-payout` — `@Permission('ledger_payout_revoke','country')`, `@Idempotent()`, body `RevokePayoutSchema`. One transaction: revoke the wakalah (Phase 2 columns), post one `payout` journal per currency with a non-zero balance (`held −X / zakat_paid_out +X`), close the `held` accounts. If other wakalahs are still active, it revokes only that one and posts nothing.
  - `POST /api/ledger/payout-due` — `ledger_payout_revoke`, pays out a `payout_due` balance.

- [ ] **Step 1: Write failing tests:** a Case Worker revoking the only wakalah of a person holding `324.00 USD` → 409 `held_balance`; Finance revoke-payout → wakalah revoked, journal `payout` of `324.00`, balance 0, account closed, and a later receipt to that person → 409 `account_closed`; a person with two active wakalahs: revoke-payout of one posts nothing; a person with ILS and USD balances gets two payout journals in one transaction.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(money): revoke wakalah and pay out the held balance`.

### Task 8: Flags: pending-rate sweep and resolutions

**Files:**
- Create: `apps/worker/src/jobs/pending-rate-sweep.ts`, `apps/api/src/modules/money/flags.service.ts`, `flags.controller.ts`, `db/migrations/0033_pending_rate_sweep.sql`
- Modify: `apps/api/src/modules/rates/rates.service.ts` (enqueue the sweep after a confirm), `apps/worker/src/main.ts` (register job and a daily 02:30 UTC schedule)
- Test: `apps/worker/src/jobs/pending-rate-sweep.test.ts`, `apps/api/src/modules/money/flags.e2e.test.ts`

**Interfaces:**
- Produces:
  - `app.sweep_pending_rates(p_currency char(3)) returns integer`, security definer, `app_worker` only: for each event flagged `pending_rate` in that currency (or all currencies when null) with a confirmed rate on or before its date, calls `app.resolve_event_flag(id,'pending_rate','rate confirmed')`. Returns the count.
  - Job `money.pending-rate-sweep` with payload `{ currency: string | null }`, singleton key per currency.
  - `GET /api/money/flagged?flag=&cursor=` — `@AnyPermission(['approve_overrides','ledger_record_spend'],'country')`; Finance sees `pending_rate` and held-trust rows, Country Managers see all three flags. Rows: event view plus person name and ref code.
  - `POST /api/assistance-events/:id/resolve` — body `ResolveFlagSchema`; `duplicate` and `needs_review` need `approve_overrides` and not `own_entry`; `pending_rate` can't be resolved by hand (422 `use_rates`); held-trust `needs_review` → 422 `phase_3c` (call 12).

- [ ] **Step 1: Write failing tests:** two ILS events dated 3 and 5 Dec flagged `pending_rate`; confirming an ILS rate for 4 Dec and running the sweep resolves only the 5 Dec event, with `usdAmount` set; running the sweep again changes nothing (USD set **exactly once**); a CM resolves a `duplicate` flag with a reason → `event_resolutions` row and the flag cleared; the CM who logged it → 403 `own_entry`; the flagged list for a GZ Finance user contains no WB events.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(money): pending-rate sweep and flag resolution`.

### Task 9: Read APIs (person money, ledger holders, counters, statement)

**Files:**
- Create: `apps/api/src/modules/money/money-read.service.ts`, routes in `assistance.controller.ts` and `ledger.controller.ts`, `db/migrations/0034_ledger_counters.sql`
- Delete: `apps/api/src/modules/money/money.stubs.controller.ts`
- Test: `apps/api/src/modules/money/money-read.e2e.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/persons/:id/money` (`records`): `{ totals: { usd: string, byCurrency: {currency, amount}[], events: number, lastEventDate, pendingRateCount }, held: Balance[], heldUsdApprox: string|null }`. Totals add stored USD values of `recorded` events plus their reversals (so a reversed pair nets to zero) and exclude `pending_rate` events from USD.
  - `GET /api/households/:id/assistance?cursor=` (`records`): keyset by `(event_date desc, id)`, rows with program name, person names (for and collected by), method, amount, USD, logged-by name, flags, status.
  - `GET /api/ledger/holders?q=&cursor=` (`ledger_record_spend` or `ledger_payout_revoke`): persons with any wakalah or ledger account, with name, ref code, wakalah scopes, status, valid until, held balances. Name search uses `app.normalize_name` and the trigram index from Phase 2. No ID numbers, no medical fields.
  - `GET /api/ledger/persons/:id/journal?cursor=`: entries for the person's accounts with running balance per currency.
  - `GET /api/ledger/persons/:id/statement.csv`: same rows, UTF-8 with BOM, en or ar headers from `Accept-Language`.
  - `GET /api/ledger/counters` (call 14): `app.ledger_counters(p_country uuid)` security definer; cached in the API per country for 5 minutes.

- [ ] **Step 1: Write failing tests:** after one event (150.00 USD) and one reversed event, totals show `usd '150.00'`, `events 1`; a `pending_rate` event adds to `pendingRateCount` and not to `usd`; the household history walks two pages of 50 in order; holders search `فاطمه` finds `فاطمة`; a Finance user's holders response has no `idLast4`, `idNumber` or medical keys; the statement starts with the BOM and its last running balance equals the held balance; counters are served from the cache on a second call within 5 minutes (one SQL call, spied).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement;** delete the stub controller; regenerate OpenAPI and web types.
- [ ] **Step 4: Run** it, the guard-all-routes test and `npx vitest run apps/api`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): money read endpoints and ledger statement`.

### Task 10: Log assistance screen (LogAssistance mockup)

**Files:**
- Create: `apps/web/src/features/assistance/LogAssistance.tsx`, `log-model.ts`, `assistance.css`
- Modify: `apps/web/src/app/routes.tsx`, `apps/web/src/app/nav.ts` ("Log assistance", needs `assistance_log` or `ledger_record_spend`), `apps/web/src/features/programs/Programs.tsx` (one-off checkbox), `packages/shared/src/i18n/en.json`, `ar.json`
- Test: `apps/web/src/features/assistance/log-model.test.ts`, `apps/web/e2e/visual/log-assistance.spec.ts`, `apps/web/e2e/log-assistance.spec.ts`

**Interfaces:**
- Consumes: `POST /api/assistance-events`, `GET /api/assistance-events/check`, `GET /api/persons/:id/money`, household search from Phase 2, documents presign.
- Produces: route `/assistance/new?personId=` (the Profile's "Log assistance" button links here). Layout as in the mockup: "Who received it" (search, selected card, Given to), mode pills One-off and Monthly program, the form grid, USD equivalent row, notes, proof upload, the two save buttons; aside with the person's year total, last events and the duplicate notice.
- `log-model.ts`: `toPayload(form): LogAssistanceInput` (runs `normalizeDigits` on the amount), `zakatOptionState(check): { disabled; note }`, `newIdempotencyKey()` called on form open and after "Save & log another", never on retry.

- [ ] **Step 1: Write failing tests:** `toPayload` turns `'٥٠٠٫٥٠٠'` JOD into `'500.500'`; `'12.3456'` JOD shows the field error; Zakat is disabled with the mockup's note when `check.zakat` is `not_eligible`; Playwright: a 409 `possible_duplicate` shows the duplicate notice and a required reason field, and saving with a reason succeeds; a network failure followed by retry sends the same `Idempotency-Key` (request interception); `forEachLook` (en/ar, 1440/360): no overflow, no clipped text, contrast, focus ring, compared with LogAssistance.
- [ ] **Step 2: Run** `npx vitest run apps/web` and `npx playwright test log-assistance`. Expected: FAIL.
- [ ] **Step 3: Implement** with the tokens and classes in `apps/web/src/styles/` only; add en and ar keys (ar marked draft as in Phase 2).
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): log assistance screen`.

### Task 11: Profile money (Totals, Assistance history, reversal request)

**Files:**
- Modify: `apps/web/src/features/beneficiaries/Household.tsx`, `PersonPanel.tsx`, `household.css`, i18n files
- Create: `apps/web/src/features/beneficiaries/AssistanceHistory.tsx`, `ReverseDialog.tsx`
- Test: `apps/web/e2e/visual/household.spec.ts` (extend), `apps/web/e2e/assistance-history.spec.ts`

**Interfaces:**
- Consumes: `GET /api/persons/:id/money`, `GET /api/households/:id/assistance`, `POST /api/reversals`.
- Produces: the Totals tiles "Total received" (local currency, "≈ $", rate note, and "N events pending a rate, not included in USD totals" when `pendingRateCount > 0`) and "Assistance events"; the Assistance history table with the mockup's columns (Date, Program, Distribution — "Manual entry" in 3a — Type, For, Collected by, Method, Amount, Logged by), a status chip for reversed and flagged rows, and a "Request reversal" action for holders of `assistance_log` or ledger permissions. A held balance line shows when the person has one.

- [ ] **Step 1: Write failing tests:** Playwright: a reversed event shows struck through with a "Reversed" chip and its reversal row; "Request reversal" requires a reason of 10+ characters and then shows "Reversal requested"; the pending-rate note shows only when the count is above zero; visual spec extended for the new section (en/ar, 1440/360).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): assistance totals and history on the profile`.

### Task 12: Wakalah & held zakat screen (WakalahLedger mockup)

**Files:**
- Create: `apps/web/src/features/ledger/Ledger.tsx`, `ReceiptForm.tsx`, `OpeningBalanceForm.tsx`, `ConvertForm.tsx`, `RevokePayoutDialog.tsx`, `ledger.css`
- Modify: routes, nav ("Wakalah & held zakat", needs a ledger permission), i18n files
- Test: `apps/web/e2e/visual/ledger.spec.ts`, `apps/web/e2e/ledger.spec.ts`

**Interfaces:**
- Consumes: Task 4, 7 and 9 ledger routes; `POST /api/assistance-events` with `held_trust` ("Spend from held balance" opens Log assistance with the fund preset).
- Produces: route `/ledger` (holders table with the four counters) and `/ledger/:personId` (the person's ledger with Date, Entry, Under wakalah for, Received, Spent for her, Balance; buttons Spend from held balance, Record receipt, Opening balance, Convert, Download statement, Revoke wakalah & pay out balance). The mockup's intro line ("Money here already belongs to the beneficiary…") is kept.

- [ ] **Step 1: Write failing tests:** Playwright as Finance: record a receipt with `D-2214` → the balance and ledger row update; revoke & pay out shows the amount per currency in the confirm step and then a zero balance and a "Closed" chip; as a Case Worker, `/ledger` is not in the nav and the route shows the permission page; visual spec (en/ar, 1440/360) compared with WakalahLedger.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): wakalah and held zakat ledger screen`.

### Task 13: Needs review Money tab

**Files:**
- Modify: `apps/web/src/features/review/Review.tsx`, `review-model.ts`, `review.css`, i18n files
- Create: `apps/web/src/features/review/MoneyItems.tsx`
- Test: `apps/web/src/features/review/review.test.ts` (extend), `apps/web/e2e/visual/review.spec.ts` (extend), `apps/web/e2e/review-money.spec.ts`

**Interfaces:**
- Consumes: `GET /api/money/flagged`, `GET /api/reversals?status=open`, `POST /api/assistance-events/:id/resolve`, `POST /api/reversals/:id/decision`.
- Produces: a "Money" tab (shown when the user holds `approve_overrides` or a ledger permission) with two lists: flagged events (flag chips; Resolve with reason for `duplicate`, read-only "waiting for a rate" for `pending_rate`) and reversal requests (what, amount, requested by, which approvals are still needed; Approve / Reject).

- [ ] **Step 1: Write failing tests:** `review-model` hides the tab for a Case Worker and shows it for Finance; Playwright: a CM approves a pool reversal and the item leaves the list; on a held-trust reversal the CM sees "Waiting for Finance" after approving; visual spec extended (en/ar, 1440/360).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): money items in Needs review`.

### Task 14: Phase 3a end-to-end check and runbook

**Files:**
- Create: `apps/web/e2e/money-journey.spec.ts`, `docs/plans/<date>-phase-3a-rulings.md` (filled during execution)
- Modify: `docs/runbooks/first-deploy.md` (worker job, `wakalah_scope_uses` review note, one-off programs step)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the journey test:** Finance records a receipt for an eligible child with an orphan wakalah; Finance spends part of it as held trust; a Case Worker logs a sadaqah one-off for the mother; a CM approves a reversal of the Case Worker's event; Finance revokes and pays out the rest. Then assert: every journal balances, the child's balance is 0 and closed, the mother's USD total is 0, and the audit log has one row per write.
- [ ] **Step 2: Run** `npx playwright test money-journey` and the full suites (`npx vitest run`, `npx playwright test`). Expected: PASS.
- [ ] **Step 3: Update the runbook** and write the rulings file from the ledger.
- [ ] **Step 4: Commit** `test(e2e): Phase 3a money journey; runbook`.
