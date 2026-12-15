# Phase 3b rulings (overnight 2026-12-15)

Calls taken while building Phase 3b with the user asleep, from the SDD ledger (`.superpowers/sdd/2026-12-15-bms-phase-3b-distributions/progress.md`) and the plan's own 22 calls (`2026-12-15-bms-phase-3b-distributions.md`, "Calls made in this plan"). Format: what, why, cost if wrong. Nothing was pushed, merged or deployed.

## User decision taken before the work
1. **Double collection is not blocked on the scholars** (user, 2026-12-15; replaces plan call 1). It goes to Needs review; a Country Manager other than the override maker picks `keep_as_recorded`, `move_to_sadaqah` (3a reversal plus a new sadaqah event) or `reverse`; the reason (`staff_error | fraud | other`) is separate; no `ruling_pending`. Why: the user decided. Cost if wrong: rework of the decision service and review screen only; the table already allowed all values.

## Rulings by the coordinator
2. **Documents get an owner-kind relaxation** (nullable household/person, CHECK exactly one owner among household, person, partner, distribution) instead of a separate store. Why: reuses the Phase 2 upload, scan and audit path for signed sheets and partner files. Cost: one migration rework.
3. **PermissionGuard 403 body carries `missingPermission` and `errors.permission_denied`.** Why: the clear-error-messages rule. Cost: none worth noting.
4. **`assistance_events` are per item**, unique per (collection, item), not per collection. Why: plan call 4 (1 to 6 items per distribution). Cost: one index change.
5. **Migration 0038 (item and funding edit grants) and `POST recipients/station` accepted.** Why: needed by the brief's own features. Cost: a grant to revoke.
6. **Duplicate household in an add batch is a per-id refusal**, like the other refusals. Why: consistency. Cost: a one-line change.
7. **Held balance is re-checked at collection, not reserved at add.** Why: no reservation machinery in 3b; the check at collection is what protects the ledger. Cost: a family can be added and later refused; the refusal says why (`insufficient_balance`).
8. **Recipient fund is computed on the distribution date** (spec) rather than "today". Cost: a late handover uses the date's eligibility; `created_at` keeps the real time.
9. **Override notification to Country Managers is built now** (extends `staff_notifications.kind`), with no names. Why: the spec requires it. Cost: a small migration.
10. **Lock order is distribution then recipient in collection and reversal.** Why: a deadlock is a defect. Cost: none.
11. **View Only can never issue or revoke family cards**; family-card routes need the beneficiary edit permission. Cost: one guard.
12. **Idempotent replay of token issue returns `tokensShownOnce`, not the plaintext** (`redactResponse`). Why: plaintext is never stored. Cost: a lost response means reissue.
13. **Scan rate limit is in memory per process.** Why: staging is a single task. Cost: must move to a shared store before more than one API instance (see "Needs the user's decision").
14. **A token from another country answers `unknown_token`.** Why: no leak that the token exists. Cost: a worker in the wrong country is told "unknown", not "wrong country".
15. **A partner document must be partner-owned**; a household file cannot be attached to a partner. Cost: none.
16. **An out-of-scope country gets a clear error body, not a bare 403.** Cost: none.
17. **Upload routes and the `closed_without_sheet` reset accepted.** Cost: none.
18. **A reversal on a closed distribution is refused** (`distribution_closed`, ask a Country Manager to reopen); re-close recomputes the allocation. Why: keeps the stored allocation true. Cost: one guard, and one extra step to undo a collection after close.
19. **Reopen accepts an optional new `late_until`;** if the window has passed and none is given it refuses (`reopen_needs_new_date`). Cost: one more field on the reopen form.
20. **Repeat close returns the stored result (200).** A collection after close is `distribution_closed`. Cost: none.
21. **A decision on a closed distribution:** `move_to_sadaqah` and `reverse` are refused whole (`decision_needs_reopen`); `keep_as_recorded` is allowed. Why: no half-state between a stored allocation and a reversal. Cost: a reopen before a late decision.
22. **The moved sadaqah event is `source = web` and takes no part in partner allocation.** Why: the allocation runs on pool events of the distribution at close. Cost: partner reports omit it; parked for the user.
23. **The decider (not the override maker) approves the reversal in the same transaction** (plan call 1 flow). Cost: none.
24. **Partner files open for partner managers** through `GET /api/partners/:id/documents/:documentId/url` under `partners`, with audit. Cost: none.
25. **Task 15 (scan screen) built in a parallel worktree and merged** (user approved) as 1188d89; 44 scan baselines regenerated because the nav gained the Distributions item.
26. **Held-trust distributions carry the assigned staff list in the New form;** `unit = person` is allowed on the form, people added on the detail page. Cost: form changes.
27. **WhatsApp and email reminder claims dropped** (messaging is not built). Cost: the mockup's reminder control is missing.
28. **Not-on-list denials are stored** through `POST /api/distributions/:id/scan-denials` (scan_log with reason). Cost: one route.
29. **Raw permission codes never reach users:** en and ar permission label map for every `needsPermission` text. Cost: a label per new permission.
30. **Request reversal opens the 3a request inline;** collection event ids are exposed on recipient rows; the Exceptions tile gets a duplicate count. Cost: API additions (accepted).
31. **`GET /api/households/:id/distributions` accepted** (permission `distributions`) for the From-a-distribution mode of Log assistance.
32. **`tsconfig.tsbuildinfo` is untracked build output;** it should be ignored (it appears in `git status`). Cost: none.
33. **Task 18 merged into Task 10** after the user decision (call 1).

## Plan-level calls (unchanged by review; the plan lists the cost of each)
Recipient unit per distribution (call 2); held-trust distributions built, duplicate override refused on them (3); 1 to 6 items and `AID_KIND_MAP`, clothing and hygiene reported under `other` (4); status model and "Completed is Close" (5); `DST-<country>-<4 digits>` codes (6); partners organization-wide with the `partners` permission (7); allocation rule, needs scholar confirmation but does not block (8); default station per distribution (9); QR is the raw token, not a URL (10); plaintext tokens shown once (11); online scanning contract for 3c (12); identity check flag (13); manual marking and reversal-based undo of Received (14); table overrides (15); From-a-distribution mode (16); close without sheet allowed and flagged (17); browser print of an A4 sheet (18); signed sheets as `signed_sheet` documents (19); no rule-based suggestions (20); locations cannot be deleted (21); collected-twice review covers pool events (22).

## Needs the user's decision
- **Moved sadaqah is outside partner allocation.** After `move_to_sadaqah` the new sadaqah event is `source = web` and no partner snapshot or allocation counts it. Decide whether partner reports should count it (and which funder, if any, covers it).
- **Scan rate limit lives in memory per process.** Fine for one staging task; needs a shared store (Redis or the database) before more than one API instance runs.
- **Photos and partner files need `records`.** A file uploaded in another country, or by someone without `records`, is a 404 under RLS for the viewer (a partner file uploaded cross-country, a beneficiary photo on the scan screen). Decide whether partner managers and distribution staff get a narrower read path.
- **Mockup gaps:** no logo field on partners; no snapshot grouping or sheet column; no held-trust checkbox; one amount row per kind when several kinds are chosen; station management, family-add by search and paste of reference codes; "Suggested by program rule" not rendered (needs tags, Phase 5); "Mark all children received" and guardian grouping not built; WhatsApp/email reminders not built; the Received undo is a reversal request (mockup shows an instant undo); mixed-order Arabic "received" badge. Each reuses existing classes and tokens only.
- **Family card size.** Printed at 85.6 x 54 mm (ID-1) on A4; confirm the size with the printer. The Arabic name span uses the English-name class (font fallback), and the card shows a monogram, not the photo.
- **Single-Country-Manager countries cannot decide duplicates.** The decider must differ from the override maker, so a country with one Country Manager cannot resolve a double collection they made. Decide whether a System Admin or Finance may decide in that case.
- **Reversal after close leaves its allocation row** (stored allocation is not edited); the funding summary "covered" still counts it until re-close. Current guard refuses reversal after close (ruling 18); decide whether a reopen-free path is wanted.
- **Allocation rule needs scholar confirmation** (plan call 8): zakat budgets only cover all-zakat households; sadaqah budgets cover anyone.
- **Sadaqah-from-ineligible rule** (an ineligible household's event is sadaqah, Zakat-only blocks them) follows spec §6; confirm with the scholars together with the above.
- **Partner budget "used by" is not filled** (the brief did not ask).
- **Dashboard alert for `closed_without_sheet`** is Phase 4; today it shows in the list, the detail page and Needs review.
- **apps/api standalone `tsc` has 14 to 15 pre-existing errors** (lib typing, swagger types); root `tsc` is clean. Not from this branch.
- **Arabic copy** (795 strings) needs native review: `2026-12-15-phase-3b-arabic-review.md`.
- **Minors for a final fix wave (Task 16 review):** hide the "From a distribution" pill without the distributions permission; the `already_decided {previousAt}` race text; a cross-country test pin.
- **Other parked items (from the task reviews):** the `country_mismatch` refusal on signed sheets is untested (no :countryId route); an upload to a cancelled distribution is allowed (attaching refuses); abandoned pending uploads are never cleaned up; first-side approval of a reversal on a closed distribution is refused only at the final side; the cancelled-distribution branch of that guard is untested; a multi-item partial reversal has no test; the date window is not checked on manual marks; the "no head" message uses a cosmetic `.replace`; the staff list shows English names only and per-user permission overrides are not read for it; the distribution detail and recipient routes have hand-written response types instead of OpenAPI response schemas, and the detail page makes 4 calls on load (budget is 2); more than 200 families on one distribution means more calls; the Task 11 draft Arabic wording needs the native review above; PATCH cannot clear optional distribution fields and a date change does not re-check eligibility; a stale "no-op" doc comment on `revokeFamily`.
