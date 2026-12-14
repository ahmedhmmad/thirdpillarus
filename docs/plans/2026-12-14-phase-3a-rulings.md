# Phase 3a (Money): decisions made during implementation

Each line says what was decided, why, and what it costs if wrong. Review and overturn any you disagree with.

**Plan:** `2026-12-13-phase-3a-money.md`. Branch `feat/phase-3a-money` (from main 93e583b). Not yet merged or deployed. Migrations 0030 to 0035.

## Method and user rules
- **Every refusal says why and who or what is needed** (user rule, 2026-12-13). The API returns a stable `error` code, the structured details (for example `approvedSide`, `missingRole`, `createdKind`) and an English `message` for logs. The web shows the en or ar text from i18n keys, in the user's language, filled from those details, never the API's English message. Why: staff need to know what to do next. Cost: one en and one ar key per code.
- **Phase 3a ran on Sonnet for Tasks 11 to 14** (R34) after the Opus weekly limit was reached. Cost: possibly more review rounds.

## Structure and order
- **R1. One stub controller covers every Phase 3a route** until the task that owns the route removes its entry. Why: OpenAPI stays complete for the web. Cost: none.
- **R2. Task 4 creates `ledger.controller.ts`** with receipts, opening balances and conversions (`ledger_record_spend`, idempotent); later tasks add routes. Why: Task 4's service needs routes to be usable. Cost: none.
- **R3. The ledger property test reverses through `LedgerService.post`** (kind `reversal`, negated lines, `reversesJournalId`) and Task 6 reruns it through `ReversalService`. Why: the reversal service did not exist yet. Cost: none.
- **R4. Rate lookup inside a transaction.** `RatesService` gets a tx-taking lookup rather than nesting transactions. Cost: a small refactor.
- **R5. The API enqueues the sweep through an optional `SWEEP_ENQUEUE` port** in the notify module; the queue and schedule live in the worker's `boss.ts`. Why: the existing enqueue pattern. Cost: none.
- **R22. Migrations were renumbered:** Task 7 is 0033, Task 8 is 0034, Task 9 is 0035 (the plan said 0033 and 0034 for Tasks 8 and 9). Cost: plan text is out of date.

## Money rules
- **R6. USD events use an implicit rate of exactly 1** (no rates row: `rate_id` null, `usd_per_unit` 1, USD amount equals the amount, never `pending_rate`). Why: the spec's "no rate" case only makes sense for non-USD, and a USD event stuck pending forever would be wrong. Cost: a check-constraint carve-out for USD.
- **R7. Flag resolution is split in two:** an internal function with no grants, and an `app_api` wrapper that needs a non-empty staff country scope containing the event's country. The worker reaches it only through the sweep. Why: "empty scope means worker" was a privilege hole. Cost: the sweep calls the internal function.
- **R8. `assistance` was added as a document area** (shared `DOCUMENT_AREAS`, documents types and OpenAPI), for proof of delivery. The documents policy must keep medical rows gated. Cost: admins can create `assistance` document types (harmless).
- **R9. `close_held_accounts` refuses unless the held balance is 0.** Closure follows the payout in the same transaction. Cost: none.
- **R10. A definer function `app.lock_ledger_accounts(ids)`** (scope-checked, ordered by id, `FOR NO KEY UPDATE`) does the row lock. Why: `app_api` has only a SELECT grant and cannot `SELECT ... FOR UPDATE`; this keeps "no UPDATE on ledger_accounts" and the spec's explicit lock. Cost: one function.
- **R11. The journal `created_by` is stamped by a trigger from `app.user_id`** and is not null. Why: the "nobody approves their own entry" rule reads it. Cost: fixtures must set `app.user_id`.
- **R12. "A wakalah active on date d"** means `valid_from <= d`, `valid_until` null or `>= d`, and `revoked_at` null or after d. An opening balance needs an active wakalah of any scope. Cost: none.
- **R13. Balance fields are `held` and `payoutDue`** (decimal strings), renamed from `heldMinor` and `payoutDueMinor` before Tasks 9 to 12 depended on them. The plan text still says `heldMinor`.
- **R14. The duplicate window is 30 days either side of the event date.** Enrollment counts a household-level or person-level active row. Cost: none.
- **R15. `assistance_events.created_by` is stamped from `app.user_id`** (0032 replaces the insert guard; not null). Why: the own-entry rule relies on it. Cost: fixture updates.
- **R16. One person may not approve both sides of a held-trust reversal** (403 `same_approver`). Why: separation of duties. Cost: two different approvers are needed.
- **R17. Reversal targets:** a `journal` target with an `event_id` is 422 `use_event`; reversing a receipt or opening balance whose money is spent is 409 `receipt_spent`. Cost: none.
- **R18. The database forces reversals through an approved request.** The fix was made inside migration 0032, edited in place (branch only, never applied) to keep 0033 and 0034 for later tasks; from the first merge on, migrations are append-only again. `mark_event_reversed` needs a fully approved open request and a matching reversal row (currency, person, rate id, rate, negated USD); a reversal journal insert needs a fully approved open request for the journal or its event. Why: the invariants must hold even if the service is bypassed. Cost: fixture work.
- **R19. Reversal refusals carry specific codes and fields** (`missingRole` on a finished side, structured fields on the `own_entry` and `same_approver` races, stable codes on the 404s, a specific message for a receipt on a closed account). Why: the user rule. Cost: more codes.
- **R20. Resolving `pending_rate` on an event with a reversal partner resolves both at the same rate** in one call, so the pair nets to zero. Cost: redefined `resolve_event_flag_internal` in 0032.
- **R21. A new wakalah for a person whose held accounts were closed reopens them** through a definer function, so later receipts work and history stays in one account. Cost: one function and a hook on wakalah creation.
- **R23. Receipts and opening balances need a covering wakalah active on the date AND not revoked now.** Why: held money must always sit under a live wakalah so it can be paid out. Cost: back-dated receipts after a revocation are refused (with the reasons `revoked_since`, `scope_not_covered`, `none_on_date`).
- **R24. "Another active wakalah"** for the last-wakalah rules means any other unrevoked wakalah with `valid_until` null or `>= today`, future-dated ones included. Why: avoids closing accounts a future wakalah will need. Cost: none.
- **R25. Three revoke-payout race fixes:** the person's wakalah rows are locked in `record()` before insert, locks are taken in id order (a deadlock would have been an unmapped 500), and the `revoked_since` message tells the user to back-date or record a wakalah covering the date when a newer one exists. Cost: none.
- **R26. A held-trust event that needs review refuses with `held_review_not_available`** (not `phase_3c`), with a what-to-do message. Why: the user rule. Cost: none.
- **R27. The ledger counters "missing, needed" exclude persons with a signed, unrevoked future-dated wakalah** (the mockup says "zakat blocked until signed"; consistent with R24). Cost if wrong: a one-line revert. **Implemented** in 0035 (final wave; the first version only excluded wakalahs in force today).
- **Trust boundary.** `app_api` can post a structurally valid journal (balanced, per currency, with an approved reversal where one is needed). The wakalah, scope and spend rules (who may spend, from which account, covered by which wakalah) live in API code, not in the database. Anything that writes to the ledger outside the API service is outside what the database defends.
- **Counters wording (Task 9).** Active and expiring count wakalahs; missing, needed counts persons; "held" sums open held balances only and excludes `payout_due`.

## Screens (Tasks 10 to 13)
- **R28. `GET /api/programs` returns `oneOff` and is readable (active, own countries, read-only) by holders of `assistance_log` and `ledger_record_spend`**, as it already is for `approve_applications`. Why: Log assistance cannot list programs otherwise. Cost: a wider read of non-sensitive reference data.
- **R29. `CreateProgramSchema` has `oneOff` (default false) and an audited `PATCH /api/programs/:id` sets it**, gated on `programs`. Why: the brief needs the Programs checkbox. Cost: one more write route.
- **R30. The Log assistance nav item shows for `assistance_log` holders only.** Finance's held-trust spend is on the ledger page (Task 12). Why: Finance has no beneficiary reads, and opening them would be a privacy widening. Cost: Finance cannot use the beneficiary-side screen.
- **R31. `GET /api/persons/:id/money` also returns `recent` (last 4 events) and `byProgram` (year totals per program).** Why: the mockup's aside needs them. Cost: small.
- **R32. The two-calls-per-screen budget counts household plus person money.** Programs are cached reference data, and the interactive check endpoint is outside the budget.
- **R33. Monthly mode is the same form;** the program choice lists the household's active enrollments in non-one-off programs and nothing is pre-filled or locked (3a has no amounts or schedules).
- **R35. The household header stays as styled in Phase 2** (cream, not the mockup's navy band); the Log assistance button sits in the header actions with mockup colours. Cost: the header differs from the mockup until a styling pass.
- **R36. `GET /api/ledger/holders` takes an optional `personId` filter** (same scope and permission). Accepted deviations: amounts are shown as "324.00 USD" (`formatMoney`, multi-currency), and "Authorize at intake" is hidden without the intake permission.
- **R37. Finance gets a "Needs review" nav item that opens the Money tab, not "Beneficiaries".** Keeps R30's privacy stance. Cost: one more nav label.

## Journey test
- **The Phase 3a journey is an API end-to-end test, not Playwright** (`apps/api/src/modules/money/money-journey.e2e.test.ts`). Why: the Playwright suite runs against mocked routes, with no real database, and the journey asserts database facts (balanced journals, closed account, USD total, one audit row per write). Cost: the browser-side money screens are covered by their own mocked specs, not by one real-stack run.

## Deferred
Product questions for the user:
- Gendered "for her" copy on the ledger page; held spends are always collected by or for the held person, while the mockup shows spending for her children. Both are for a later phase.
- The statement CSV has no person identifier.

Final wave or later (code):
- **Time zone:** R12 and R23 compare `revoked_at::date` in the session time zone, not the country time zone (also in Task 4's wakalah check).
- **Sweep:** (one bad event no longer aborts the run: fixed in the final wave, logged by id as a warning) concurrent `*` and per-currency sweeps can deadlock (retry noise); a tampered cursor gives a 500 (shared pattern); the sweep count means "now resolved".
- **Reversal edges:** an `app_api` role can insert an orphan reversal event row with no approved request (consider an insert gate); a reversal can credit `payout_due` while held is open (the service only redirects when closed); a zakat `needs_review` event with no `eligibility_id` cannot be reversed; `created_by` not null needs a user id for worker and device inserts (3c).
- **3c:** held-trust `needs_review` resolution comes with offline events.
- **Ledger:** `reopen_held_accounts` does not require an unrevoked wakalah; duplicated lock-and-read SQL in revoke; the record() `FOR UPDATE` could queue two concurrent intake submits that share guardian and child; the wakalah created_at same-tx check is timestamp based; the balance check runs N+1 times per journal; no exact half-even tie test for conversion; the concurrency test passes without the explicit lock; the conversion response has no stale-rate warning; `JournalView.memo` is JSON text.
- **Counters and lists:** `expiring_30_days` raises a false alarm when a same-scope wakalah continues; the counters cache lags writes by up to 5 minutes and skips the definer scope check on a hit (the guard covers it); no holders index; missing-needed tests for deceased and revoked-only; a holders name-tie test.
- **Enrollment and duplicates:** enrollment is checked as currently active, not active on the event date; the duplicate soft-check can race (acceptable).
- **Schema plumbing:** `eligibility_id`, `wakalah_id` and `proof_document_id` are plain FKs, not bound to person or country (the service validates); the pending flag and rate pairing is enforced at insert only; the insert guard does not check `usd_per_unit` against the rate row; the `country_scope` policy on new tables also names `app_public`; routes lack response schemas.
- **Worker:** the audit-export test assumes an empty audit log.
- **Web (user-rule items, T10):** all done in the final wave (USD state with the local equivalent, a new Idempotency-Key and fresh money when the person or household changes, Programs refusals in en and ar, a visible check-failed message, `no_proof_document_type`, a deceased `personId` in the URL), plus the oversized-amount cap (`amount_too_large`, `quantity_too_large`).
- **Web (other):** figures show decimals where the mockup shows whole figures; the year figure cents and zakat line wording; the programs list truncates at 200; `useRef` lazy init; split `LogAssistance.tsx`; the Arabic draft marker; the open reversal is not remembered after reload; the requester name on reversal cards needs an API change; `Household.tsx` cleanup; the `IconPlus` placement; `nothing_due` and `no_wakalah` keys are not wired; `validation_failed` `invalid_cursor` needs an en and ar key; a stray `[]` argument in `review.test.ts:122`.
- **Audit of Task 4 and 5 messages** (`no_wakalah`, `wakalah_scope`, `not_eligible`, `not_enrolled`, `insufficient_balance`, `account_closed`, `forbidden_fund`, `possible_duplicate`, `future_date`, `proof_document`, `person_household`, conversion errors) for the user rule: **done** in the final wave (each code has its own en and ar text on the web; the API keeps an English message for logs).
- **Merge gate:** the visual suite in check mode before merge (Task 13 rewrote 14 baselines without a check run).

More deferred minors (from the reviews):
- **Task 2.1:** the audit-export fix leaves a naming note on `audit_row`.
- **Task 3:** `lock_ledger_accounts(NULL)` locks nothing (harmless).
- **Task 4:** the concurrency test's `pg_stat_activity` assertion is unfiltered; the person lookup is duplicated in `post`, and its `_ctx` parameter is unused.
- **Task 5:** the time-zone test does not tell local midnight from UTC midnight (the code is correct); the duplicate check shows the previous event's amount (matches profile visibility).
- **Task 9:** the schema helpers are repeated and could be shared.
- **Trust model:** the whole money design relies on the API setting `app.user_id` on every request (journal and event `created_by`, the own-entry rule); anything that writes without it is refused or unattributed.
- **For the user to do:** delete the leftover folder `F:/tp3b` (an unregistered temporary checkout with `node_modules`); the controller's safety check will not delete it.
