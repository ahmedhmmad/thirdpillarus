# BMS Phase 4a: Dashboard and PDF Exports Implementation Plan (revision 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Revision 2 (2026-12-15)** applies the review decisions (Q1–Q8, F1–F22) and the fact check against the code (C1–C11, listed at the end). In short:
- Metrics are grouped by time scope (`current`, `selected_period`, `all_time`) and every scope is shown on screen and in the PDF.
- Combining countries happens on the server. Snapshots keep internal id sets (staff, programs) so distinct counts are never double counted, and those ids never leave the server.
- Money follows an append-only ledger: gross, reversed and net USD. Reversal events are counted separately. A pending-rate event is a counted event and is excluded from USD only.
- Exports freeze their data at request time. The worker renders the frozen data and never recalculates. Retries use the same data.
- Lock and permission are checked at request, at worker start, before the file is finalized, and at download.
- Jobs are claimed atomically per attempt, released when an attempt fails, kept alive by a heartbeat, and watched by a sweeper. A stale attempt can never finish a job.
- Chromium runs without network access, with `shm_size`, as a non-root user, and is tested inside the real worker image.
- Task 0 verifies facts about the project before any code is written.

**Goal:** The Home page becomes the mockup's dashboard. It shows key figures, applications and decision times, people reached, assistance by program and country, partners, and what needs attention, for the chosen period and countries. Staff with the `export` permission download it as a PDF in English or Arabic, and Finance downloads a ledger statement as a PDF next to the existing CSV.

**Architecture:** A new API module, **reporting**, which owns three tables:
- `report_snapshots` holds, per country and per standard period, versioned figures as JSON. It is refreshed every 15 minutes, when a distribution closes, and when pending events get a rate.
- `report_refresh_state` is a single row with a dirty marker, so no refresh request is lost.
- `report_exports` holds the PDF jobs, including the frozen data each job renders.

One internal SQL function, `app.report_figures_internal(country, from, to)`, is the single definition of every number. It has no grants. Two entry points call it: `app.report_figures_api` for the API, which checks the user's permission inside the database, and `app.report_refresh` for the worker. The API calls it live for a custom range.

Figures are additive across countries: sums and counts, never averages or percentages. Distinct counts that may repeat across countries (staff, programs, partner programs) are combined from id sets kept in the snapshot. A shared `combineFigures` in `packages/shared` runs in the API and the worker only. The web receives the combined figures and never sees the id sets.

PDFs follow the spec: headless Chromium in the worker, one job at a time. The worker renders a server-side HTML template with the app's own fonts and prints it to `exports/<id>-<attempt>.pdf` in the files bucket. The browser downloads it through a short-lived presigned URL.

**Tech Stack:** As in Phases 1 to 3b, plus the following.
- `playwright-core` in `apps/worker`, the same minor version as the web's `@playwright/test`.
- Debian's `chromium` package in the worker image only.
- No new AWS resources.
  - One lifecycle rule on the existing files bucket.
  - `FILES_BUCKET` added to `worker.env`.

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md`, sections:
- §2: server memory, worker, PDF row of the services table
- §3: roles, the `export` and `dashboard` permissions
- §5: pending-rate events in reports, USD rounding
- §8: counts show an "as of" time, dashboard summary tables, heavy work as background jobs
- §9: exports logged, medical excluded, exports beyond a threshold alert System Admins, exports blocked while a country is locked

Other references:
- Roadmap: `docs/plans/2026-12-08-bms-implementation-roadmap.md`.
- Styling: `docs/plans/2026-12-12-bms-ui-styling.md`.
- Mockup: `Third Pillar – Beneficiary Management System-project/Main.dc.html`, the dashboard and its "Export metrics as PDF" dialog.

**Phase 4 is split into plans:**
- **4a:** this plan.
- **4b:** public and invitation intake links, and the public digital ID page.
- **4c:** WhatsApp, SMS and email to families, replies, and the automatic rates feed.

**Out of scope here:** the dashboard's "Outside aid reported" block and the "By tag" breakdown (Phase 5: outside aid and the tags editor); the attention rows "Program suggestions" and "Possible same home" (Phase 5); "Call needed – messages off" (4c); list exports such as a beneficiaries CSV (not in the mockup); household status as it was on a past date (see call 5). Sign sheets and cards stay as the browser's print (3b call 18).

## Global Constraints

- **Earlier constraints still apply.** Every Phase 1 to 3b global constraint still applies:
  - RLS form `country_id = ANY ((SELECT app.staff_country_ids()))`
  - `attach_audit`
  - `@Permission` on every route
  - en and ar keys for every string
  - logical CSS
  - `ar-u-nu-latn`
  - bundle budget: the starting bundle stays under 200 KB compressed
  - UTC `timestamptz`
  - amounts as strings through `Money`
  - `@Idempotent()` plus the `Idempotency-Key` header on requests that create work
- **API calls per screen (amended):** at most two API calls during a screen's initial load. Additional calls are permitted for explicit user interactions, dialogs, pagination, background polling and on-demand operations.
- **Every screen matches its mockup** (`Main.dc.html`) in en LTR and ar RTL at 1440 and 360 px, with a visual spec using `forEachLook`. Anything the mockup does not show is listed in Calls as a mockup gap and reuses existing classes and tokens only.
- **Every refusal says why and what or who is needed**, in the user's language. The body is `{ error, message, params }`, and the web shows `errors.<code>`. Task 1 adds a test that every code in `reporting.errors.ts` has an en and an ar key with all its params.
- **Neutral wording** for beneficiaries in copy and in PDFs.
- **Reports show totals only, never names or personal details** (the mockup's text). The metrics PDF and `report_snapshots` hold no names, ids of persons or households, phone numbers or medical data. Medical tables are never read by any reporting function.
- **Internal staff and program ids** in snapshots are protected data. They never appear in an API response, a PDF, a log line or an error.
- **Counts show an "as of" time** on screen and in the PDF, and **every metric group shows its time scope**: current, selected period, or all time.
- **Pending-rate events are counted as events and excluded from USD totals:** "N events pending a rate, not included in USD totals" (§5).
- **Financial history is append-only.** A reversal is reported in the period it is recorded, as a separate reversed amount and reversal count. It never removes the original event from its own period.
- **Exports are frozen.** An export's figures or rows are captured on the server when it is requested. The worker renders only that frozen data, and retries reuse it. Numbers sent by the browser are never trusted.
- **Every export is recorded in the audit log:** the request, and each download.
- **Lock and permission are enforced over the whole export lifecycle:** at request, at worker start, before the file is finalized, and at download. A locked country blocks the whole export (§9). It is never silently dropped from the report.
- **PDF jobs run one at a time and are idempotent.** Each attempt claims the job atomically, and a failed attempt releases it. Only the current attempt can finish it. Chromium is started per job and always closed in `finally`.
- **No personal or medical data in logs or errors.** Worker and API logs carry ids of exports, codes and timings only. They never carry `report_data`, rendered HTML, names or Chromium console output.
- **Time zones:** timestamps are stored in UTC. Each country has an IANA zone (`countries.time_zone`) that sets its period boundaries. Every timestamp compared with a period (`created_at`, `decided_at`, `approved_at`) is first converted to the country's local date: `(ts at time zone c.time_zone)::date`. `event_date` is already a local date. Times shown to a user (as-of, created) are in the user's zone: the browser's zone on screen, and the `displayTimeZone` sent with the export in the PDF.
- **Migrations continue at `db/migrations/0044_*.sql`,** append-only, each with a test in `db/`. Phase 3c (paused, unmerged) also used 0044 to 0046 and renumbers its files when it resumes. The note is in the 3c ledger. Task 11 checks for the conflict before any merge.
- **Test data only on staging.** No migration or seed inserts sample families or events.
- **No merge, push, deploy or `cdk deploy`** without the user's approval. `cdk diff` needs the user's `aws sso login`.

### Reporting and data integrity requirements (mandatory)

Data integrity first; security by design; privacy by default; one source of truth; no double counting; reproducible, versioned reports; append-only financial history with explicit adjustments; idempotent background jobs; defense in depth; least privilege; explicit metric definitions and time scopes; awareness of several countries and time zones; graceful failure and automatic recovery; operational observability; backward compatibility; no regression in features already built; no unnecessary infrastructure.

- Every reporting metric has an explicit definition, aggregation rule, time scope, inclusion and exclusion criteria, and automated acceptance tests (call 4 and Task 2).
- The dashboard and PDF exports use the same versioned calculation logic (`calcVersion`). Exported reports are generated from immutable data validated on the server and captured for the export request.
- The implementation stays inside the existing architecture: no new services or infrastructure dependencies.

## Calls made in this plan (overturn any)

### Data and periods

1. **One definition of every number, with separate entry points.**
   - `app.report_figures_internal(p_country uuid, p_from date, p_to date) returns jsonb`: `security definer`, `stable`, `set search_path = pg_catalog, pg_temp`, every table and function fully qualified. **No execute grant to anyone**: `revoke execute … from public`.
   - `app.report_figures_api(p_countries uuid[], p_from date, p_to date) returns setof (country_id uuid, figures jsonb)`: definer, granted to `app_api` only. It reads the user from `app.setting_uuid('app.user_id')`, the same session setting that RLS trusts. It raises `insufficient_privilege` unless that user holds `dashboard` in every listed country (through `app.staff_has_permission`, call 1b). It never uses `current_user`, which is the function owner inside a definer function.
   - `app.report_refresh(p_country uuid, p_today date)`: definer, granted to `app_worker` only.
   - Every reporting function: `revoke execute on function … from public`, then grant only the role named here.
   - The spec's "daily summary tables" become **period snapshots**, because distinct counts (people, families, staff) cannot be added up from daily rows.
   - `calcVersion` is an integer constant returned by `app.report_calc_version()` (starts at 1). It is stored in every snapshot and frozen export, and is raised whenever a definition in call 4 changes.
   - Cost if wrong: if a custom range becomes slow, add per-day fact tables behind the same internal function.

   **1b. Permission in SQL (C4).** No such function exists today: `app.staff_country_ids()` (0005) answers country membership only. Role permissions, per-person overrides and the locked-permission rule live in TypeScript (`packages/shared/src/permissions.ts`: `ROLE_PERMISSIONS`, `LOCKED`). Task 2 adds `app.staff_has_permission(p_user uuid, p_country uuid, p_perm text) returns boolean`:
   - It reads `user_country_roles` and `user_permission_overrides`, the same tables as the API guard.
   - The role-to-permission map and the locked list are a SQL table, `app.role_permissions (role, permission)` plus `app.locked_permissions (permission, role)`, filled by the migration from the TypeScript constants as they stand.
   - **Drift guard:** a test in `db/reporting.test.ts` reads `ROLE_PERMISSIONS` and `LOCKED` from `@bms/shared` and asserts the two SQL tables hold exactly the same pairs. A second test walks every role × every permission × with and without an override (grant and revoke, including a grant of a locked permission to a role outside `LOCKED`). It asserts `app.staff_has_permission` gives the same answer as the API guard's function for each fixture. Any future change to `permissions.ts` fails this test until a migration updates the tables.

2. **Standard periods**, computed in each country's own time zone:
   - `month`: the 1st of this month to today
   - `d30`: today minus 29 days to today
   - `quarter`: the first day of this quarter to today
   - `year`: 1 January to today

   **Custom range:** `from` and `to` dates, `from <= to`, at most 366 days, and `to` not in the future in **any** chosen country's zone. It is computed live on request, and the API then reports `asOf` as now. A refusal is 422 `period_invalid` with `{maxDays: 366}`.

   **Different zones:** each country gets its own resolved `from` and `to`. The response says whether all ranges are the same (`sameRange`). When they differ, the dashboard's period text and the PDF header show a small table with one range per country.

3. **Refresh:** worker queue `reporting.refresh`.
   - Cron `*/15 * * * *` UTC.
   - Triggers that mark the data dirty and send a refresh job in the same transaction (C3):
     - **API:** closing a distribution (`DistributionsService.close`).
     - **Worker:** the pending-rate sweep job (`apps/worker/src/jobs/pending-rate-sweep.ts`, which calls `app.sweep_pending_rates`). When it resolves at least one event, it marks dirty and sends a refresh. Finance confirming a rate in the API only queues that sweep, and the sweep is where events get their USD value.
     - **Database:** the reversal of a pending-rate event also sets a rate (`0032_reversals.sql`, the `update … set flag_pending_rate = false …` in the reversal path). That path runs in the API's reversal approval. The approval marks dirty and sends a refresh in its transaction.
   - Both the API helper (`markDirtyAndRefresh(tx)`) and the worker helper (`markDirtyAndRefreshWorker(db, boss)`) call the same `app.report_mark_dirty()` and send the same job.
   - **No lost refreshes:** `report_refresh_state` is one row `{dirty_at, last_started_at, last_finished_at, last_error}`. A trigger sets `dirty_at = now()`. A run records `last_started_at` first, and on finishing, sends another job if `dirty_at > last_started_at`. This holds whatever the queue's singleton semantics. Use the queue's singleton or `stately` policy as well, if the pg-boss version supports it (Task 0), to avoid a pile-up.
   - Each run inserts, per country, a new version of the four standard-period rows in one transaction, with `as_of = now()`. Older versions are kept for 24 hours (call 10a), then pruned, but the latest row is always kept.
   - Full recompute: the volume is thousands of events.
   - Upgrade trigger: if one run takes more than 10 s, move to incremental days.

4. **Figures.** The JSON keys are fixed in `DashboardFiguresSchema` (Task 1). Every count is an integer and every money value a string of minor units. Each group has a time scope.

   **4.1 `current`: as of the computation, ages on today in the country's zone.**
   - Population: households with `status in ('active','active_imported')`, persons not `deceased`.
     - `activeFamilies`.
     - `activeAdults`: dob known and age >= 18 today.
     - `dependents`: dob known and age < 18 today.
     - `ageUnknown`: no dob. **Not counted as adults or dependents.**
   - `applicationsPending`: open review items of kind `application`.
   - `attention`:
     - `openReview {application, missing_documents, safeguarding_visit, zakat_review}`
     - `assistanceNeedsReview`: unresolved `flag_needs_review`
     - `duplicates`: unresolved `flag_duplicate`
     - `pendingRateEvents`: all unresolved pending-rate events, any date
     - `reversalRequests`: pending
     - `distributionsWithoutSheet`: `closed_without_sheet` with no sheet attached

   **4.2 `period`: the selected period.** Timestamps are converted to the country's local date before comparing with the period (C6; Global Constraints, Time zones).
   - `registrations`: `newFamilies` and `newAdults`, for households whose local `approved_at` date (or local `created_at` date for `active_imported`) falls in the period. Adults are those with a known dob and age >= 18 today.
   - `applications`: review items of kind `application`.
     - `received`: local `created_at` date in the period.
     - `approved`, `waitingList` and `denied`: local `decided_at` date in the period, by `decision->>'decision'` in `approve | waiting_list | deny`. Auto-settled items (a `decision` with no such key) are not counted.
     - `secondsApproved`, `secondsWaitingList` and `secondsDenied`: the integer sums of `extract(epoch from decided_at - created_at)`. Averages are computed at display as `seconds / 86400 / n`, rounded to 0.1 day, and show "—" when n = 0.
   - `assistance`: rows of `assistance_events` with `event_date` in the period (`event_date` is already a local date). An **original** row has `reverses_event_id is null`. A **reversal** row has `reverses_event_id` set.
     - `events`: original rows, whatever their current status, including pending-rate rows. A reversal recorded later never removes an event from its own period.
     - `reversalEvents`: reversal rows.
     - `pendingRateEvents`: original rows with `flag_pending_rate`.
     - `grossUsdMinor`: the sum of `usd_amount_minor` of original rows that have a rate.
     - `reversedUsdMinor`: the absolute sum of `usd_amount_minor` of reversal rows that have a rate.
     - `netUsdMinor` = `grossUsdMinor − reversedUsdMinor`. It may be negative in a period that only holds reversals.
     - `staff`: distinct `created_by` of original rows.
     - `programs`: distinct programs of original rows.
     - `byProgram`: `{programId, nameEn, nameAr, events, netUsdMinor}`.
     - `byCurrency`: `{currency, grossMinor, reversedMinor, netMinor}`, local totals including pending-rate rows.
     - When a pending event gets its rate, the next refresh adds it to the USD sums. The event count and the people counts do not change, because the event was already counted.
   - `reach`: counts only **effective** original events, meaning original rows in the period that have not been reversed (no reversal row points at them, as of the computation). A reversed event was assistance that did not happen, so its person is not counted as reached.
     - `directBeneficiaries`: distinct `person_id` of effective events.
     - `householdsServed`: distinct households of those persons.
     - `householdMembersReached`: all non-deceased members of those households.
     - `gender {female, male, unknown}` and `age {a0_5, a6_12, a13_17, a18_35, a36_59, a60, unknown}`: over `householdMembersReached`, with ages on `p_to`.
     - These three counts are never added together or shown under one label.

   **4.3 `allTime`.**
   - `partners`: this country's allocations (latest `run_no` per distribution), one row per partner: `{partnerId, name, country, programs, distributions, families, people, usdMinor}`. `programs` counts `program_partners` links, which are organization-wide. Partner names are organization names, not personal data.

   **4.4 Internal id sets (snapshot only, `SnapshotFiguresSchema`).** `distinct: { staffIds: uuid[], programIds: uuid[], partnerProgramIds: Record<partnerId, programId[]> }`. These are UUIDs only, never names or emails, and never person or household ids. `combineFigures` unions them with a `Set` and sets `assistance.staff`, `assistance.programs` and `partners[].programs` from the union sizes. The API and the worker strip `distinct` before anything leaves the server. `DashboardFiguresSchema` has no `distinct` key, and the response is parsed with it in strict mode.

   **4.5 Across countries.** Every other count is summed. This rests on persons and households belonging to one country only, which Task 0 verifies. If they do not, Task 0 stops and asks.

   **4.6 Reproducibility.** Live dashboard figures for a past period may still change: a pending event gets its rate, a later reversal makes an event no longer effective, or data is corrected. Exports issued earlier stay fixed, because they are frozen (call 10a).

5. **Time scopes shown.** Each dashboard section and each PDF section carries a small scope label: "Now", "{period text}", or "All time". Mockup gap: the mockup has no scope labels. They reuse the existing muted caption class. Household status as it was on a past date is out of scope. Task 0 records whether the audit log already keeps household status changes (old and new values) well enough to build that later, and puts the finding in the roadmap's Phase 5 notes.

6. **One period control.**
   - The header "Period" select holds the state: This month, Last 30 days, This quarter, This year, Custom range…. The mockup's header list has no "30 days". Adding it there is a mockup gap.
   - The Applications card keeps the mockup's pill row (This month / 30 days / Quarter / Year) bound to the same state. When Custom is chosen, no pill is pressed and the card shows the range text.
   - Every `period` section follows the one period. `current` and `allTime` sections ignore it and say so through their scope label.

7. **Country picker:** "All countries" plus each country the user holds `dashboard` in (header select, as in the mockup). A user with one country sees no select, only the name. `countryIds` must be unique: duplicates are 422 `countries_duplicate`.

8. **KPI cards.**
   - Card 2's sub-line reads "in {n} families" instead of "N sponsored orphans", until tags exist (Phase 5). Mockup gap.
   - The adults card adds "{n} age unknown" when `ageUnknown > 0`. Mockup gap.
   - The USD card shows `netUsdMinor` as "≈ $86,420". When `reversedUsdMinor > 0`, a sub-line shows "Gross $X · Reversed $Y". Mockup gap.
   - The pending-rate note sits under the USD card when `pendingRateEvents > 0`.
   - People served shows three labelled numbers (direct beneficiaries, households served, household members reached), and the gender and age bars cover household members reached. Mockup gap: the mockup shows one count.

9. **Not rendered until their phase:** By tag, Outside aid reported, and the attention rows Program suggestions, Possible same home, Call needed – messages off, and Family member application needed.
   - The attention panel shows the rows of call 4.1, each linking to Needs review (`/review?kind=…`) or to the distributions list filtered to "closed without sheet".
   - The panel's total is the sum of its rows.

10. **Rows with names are live and permission-gated.** "Recent assistance events" (last 10, needs `records`) and "Pending Application Review" (oldest 4 open, needs `approve_applications`) come from one second call, `GET /api/dashboard/recent`. A user without the permission does not see the block and the call is not made. An application is "late" (red chip) after 7 days waiting.

10a. **Snapshot versions and staleness.**
   - `report_snapshots` rows carry `version bigint` from a sequence. The dashboard response returns each country's `snapshotVersion`, or `null` when the figures were computed live.
   - Versions are kept for 24 hours, so an export can freeze exactly the figures the user saw (call 12).
   - **Stale warning:** when the oldest `asOf` of a standard-period response is more than 45 minutes old (three missed refreshes), the response has `stale: true` and the dashboard shows the `dashboard.stale` banner: "Figures may be out of date (as of {time}). Updates are delayed." Mockup gap: it reuses the existing warning banner.

### Exports

11. **Export flow.**
    - `POST /api/reports/exports` uses the platform's existing `@Idempotent()` interceptor (C5; `apps/api/src/platform/idempotency.interceptor.ts`, the `idempotency_keys` table) with the required header `Idempotency-Key: <uuid>`. It returns 202 `{id}`.
      - The interceptor replays the stored response for the same key from the same user, so a double click or a retry creates one export.
      - The same key with a different body is refused by the interceptor's existing 422.
      - `report_exports` has no key column of its own.
    - `GET /api/reports/exports/:id` returns the status: `queued | running | done | failed`, with `error` and `errorParams` on failure.
    - `GET /api/reports/exports/:id/download` returns `{url}`, a presigned GET valid for 60 s with `Content-Disposition: attachment; filename=…; filename*=UTF-8''…`.
      - A link already issued can still be used for up to 60 s after a lock or a permission change. This residual window is accepted and written in the runbook. Overturn option: stream the file through the API instead.
    - Only the requester can read their export (RLS on `requested_by = app.user_id`).
    - Files expire after 7 days: S3 lifecycle on prefix `exports/`, and noncurrent versions after 1 day. A download after that is 410 `export_expired`.
    - The web polls every 2 s while queued or running, for at most 3 minutes, then shows "Still working; it will appear under Your recent exports".
    - **Mockup gap:** a small "Your recent exports" list (last 10) in the dialog. It loads when the dialog opens, which the amended call rule allows.

12. **Frozen data.** At request, in the same transaction that inserts the export, the API captures:
    - **Dashboard kind:**
      - Standard period, with `snapshotVersions` given: the snapshot rows of exactly those versions, read under RLS. A version no longer kept is 409 `snapshot_stale`, and the web reloads the dashboard.
      - Standard period, without `snapshotVersions`: the latest snapshot rows. The web leaves them out when the dialog's countries or period differ from the page's.
      - Custom period: `report_figures_api` computed now.
      - Then `combineFigures` runs, `distinct` is stripped, and the result goes into `report_data`.
    - **Statement kind:** the statement rows read through the ledger module's service, with the same columns and order as the CSV, plus the family `ref_code` and the person's display name.
    - Stored on the export row: `report_data jsonb`, `data_as_of timestamptz` (the oldest as-of), `resolved_periods jsonb` (`[{countryId, from, to}]`), `schema_version int` (the `ExportDataSchema` version, starting at 1), and `calc_version int`.
    - The worker never reads ledger, snapshot or source tables. Migration 0045 from revision 1 (`ledger_statement_rows`) is dropped.
    - **Retention:** when an export's file expires (7 days after `finished_at`, or 7 days after `created_at` if it never finished), the sweeper sets `report_data = null`. All other columns and the audit entries stay.
    - Statement `report_data` holds a name. It is protected by the requester-only RLS, by the 7-day purge, and by keeping its values out of the audit log (`attach_audit('report_exports', '{report_data}')`, C8).

13. **Kinds and permissions.**
    - **`dashboard`** needs `export` in every chosen country. Its params:
      - `countryIds` (1..20, unique)
      - `period` (call 2)
      - `sections`: subset of `key_figures, applications, people_served, assistance`, at least one, the mockup's four checkboxes
      - `lang: 'en'|'ar'`
      - `displayTimeZone`: an IANA name. It is valid when `new Intl.DateTimeFormat('en', { timeZone })` does not throw (C9). Not checked against `Intl.supportedValuesOf('timeZone')`, which can omit legacy names browsers still send, such as `Asia/Calcutta`. Refused with 422 `time_zone_invalid`.
      - `snapshotVersions?: {countryId, version}[]`
    - **`statement`** needs any ledger permission (`LEDGER_ANY`) in the person's country, like the CSV. Its params are `{personId, lang, displayTimeZone}`.
    - Each export row stores `required_any text[]` (`['export']` or the `LEDGER_ANY` list). The guard (call 14) checks that, in every one of the row's countries, the requester holds at least one of those permissions.
    - A locked country refuses with 423 `country_locked` `{countryName}`, for every kind and every role, System Admin included.
    - **Limits:**
      - At most 3 of a user's exports may be `queued` or `running` at once. Beyond that, the request is 429 `export_limit` `{max: 3}`.
      - There is no hard daily cap. The threshold alert (call 15) covers heavy use. Overturn: add a daily cap.

14. **Checks over the lifecycle.** `app.report_export_guard(p_id uuid) returns (ok boolean, error text, params jsonb)`, definer, granted to `app_worker`. It checks `countries.locked_at` and `required_any` (through `app.staff_has_permission`) for the requester in every country of the export. It is called:

    | Stage | Lock | Permission | On refusal |
    |---|---|---|---|
    | Request (API) | yes | yes | 423 or 403 |
    | Attempt start (worker, after the claim) | yes | yes | `failed`, `country_locked` or `permission_revoked`, no retry |
    | Before the file is finalized (worker) | yes | yes | same, and the uploaded object is deleted |
    | Download link (API) | yes | yes | 423 or 403 `permission_revoked`; the file is kept |

    `country_locked` and `permission_revoked` are final: the job completes without throwing, so pg-boss does not retry it.

15. **Threshold alert (§9).** When a user's 21st export in a rolling 24 h is requested, every active System Admin gets an in-app notification and a staff email.
    - The count and the insert run after `pg_advisory_xact_lock(hashtext('report_export:' || user_id))`, taken first in the service's transaction, so concurrent requests cannot skip or double the 21st.
    - **No repeat alerts:** the alert is sent only if the count is >= 21 and no `export_threshold` notification for this `userId` exists from the last 24 h. A count that hovers around 21 alerts once per 24 h.
    - A new `staff_notifications.kind = 'export_threshold'`, payload `{userId, count}`.
    - A new staff email template `export_threshold` in en and ar, with the staff member's name and the count, and no beneficiary data.
    - The export itself still runs.

16. **Jobs: claim, release, heartbeat, sweeper.**
    - `report_exports` gains `attempt_count int default 0`, `last_attempt_at`, `heartbeat_at`, `job_id uuid` (the pg-boss job id of the latest send, C2), and `expires_at` (set to `finished_at + 7 days` when done).
    - **Claim:** `app.report_export_claim(p_id) returns (attempt int, kind, lang, params, report_data, …)`. One `update … where id = p_id and (status = 'queued' or (status = 'running' and heartbeat_at < now() - interval '90 seconds')) returning …` sets `status = 'running'`, `attempt_count = attempt_count + 1`, `last_attempt_at = heartbeat_at = now()`. No row returned means another attempt is alive or the job is finished, and the handler exits without error. Two attempts can never run at the same time.
    - **Release (C1):** `app.report_export_release(p_id, p_attempt) returns boolean` sets `status = 'queued'` and `heartbeat_at = null`, only when `status = 'running' and attempt_count = p_attempt`. The handler calls it before rethrowing a non-final error, so pg-boss's retry 30 s later finds a `queued` row and claims it at once. Without it, the retry would find a `running` row with a fresh heartbeat, exit as if done, and leave the export stuck until the sweeper.
    - **Heartbeat:** `app.report_export_heartbeat(p_id, p_attempt)` every 15 s while the attempt runs. It returns false when the attempt is no longer current, and the handler then aborts.
    - **Finish:** `app.report_export_finish(p_id, p_attempt, p_status, p_s3_key, p_size, p_error, p_error_params)` applies only when `status = 'running' and attempt_count = p_attempt`. Otherwise it returns false and changes nothing: a stale attempt cannot finish the job. Allowed moves: `running→done|failed`, and `queued→failed` (sweeper only).
    - **Job id:** the API stores the id returned by `boss.send` in `report_exports.job_id` in the request transaction. The sweeper stores the id of any job it sends again. `app.report_export_set_job(p_id, p_job_id)` (definer, `app_worker`) is the worker's way to update it.
    - **File per attempt:** `exports/<id>-<attempt>.pdf`. A stale attempt's file is never referenced and is removed by the lifecycle rule.
    - **Queue `reporting.pdf`:** `localConcurrency: 1`, `retryLimit: 2`, `retryDelay: 30`, `expireInSeconds: 180`, registered with `includeMetadata: true` so the handler sees `job.retryCount` (C10). A thrown error is released and retried; the final attempt sets `failed` / `pdf_failed`.
    - **Sweeper:** queue `reporting.sweep`, cron `*/5 * * * *`. It acts on rows that are really stuck, judged by last activity rather than creation time:
      - `running` with `heartbeat_at` older than 3 min: back to `queued` with a new `reporting.pdf` job if `attempt_count < 3`, otherwise `failed` / `pdf_failed`.
      - `queued` whose `job_id` is null, or whose job `boss.getJobById(REPORT_PDF_QUEUE, job_id)` reports missing or in a final state (`completed`, `failed`, `cancelled`): send one again and store the new `job_id`, at most once per row per 10 minutes (tracked through `last_attempt_at`).
      - `queued` for more than 60 min: `failed` / `pdf_failed`. This is abnormal with 3 exports per user and one job at a time.
      - Purge `report_data` (call 12) and prune snapshot versions (call 10a).

17. **PDF engine.**
    - `playwright-core` `chromium.launch({ executablePath: process.env.PDF_CHROMIUM_PATH })`. The path is unset in tests, so Playwright's installed Chromium is used. The image sets `/usr/bin/chromium`.
    - **No network:** the context has `javaScriptEnabled: false`, and `page.route('**/*')` aborts every request whose URL does not start with `data:` or `about:`. Fonts and the logo are data URLs. Page numbers use `page.pdf`'s `footerTemplate`, not script.
    - **Isolation:** the worker image already runs as the non-root `node` user (`USER node` in `infra/docker/Dockerfile`, C7). The container gets `shm_size: 256m`. Chromium keeps its sandbox. If the sandbox cannot start in the image (Task 7 tests this), the first fallback is a seccomp profile for Chromium. `--no-sandbox` is used only with the user's approval, recorded here as a call.
    - `page.setContent(html, { waitUntil: 'load' })`, then `page.pdf({ format: 'A4', printBackground: true, margin 12 mm })`.
    - 60 s timeout per attempt, then the browser closes in `finally`.
    - Worker `mem_limit` 512m → 768m. The instance stays a t4g.small, and the §2 upgrade trigger is restated in the runbook.

18. **Fonts:** the worker ships copies of the web's woff2 files in `apps/worker/assets/fonts/`, embedded as data URLs in the template's `@font-face`:
    - IBM Plex Sans Arabic 400 and 700
    - Source Sans 3 400 and 700
    - Oswald 600
    - League Spartan 700

    A test checks they are byte-identical to `apps/web/public/fonts/`.

19. **PDF content.**
    - **Escaping:** every dynamic value goes through one `esc()` helper (HTML-escapes `& < > " '`). There is no other way to put a value into the template. Tests inject `<script>`, `</td>` and `"` in a program name.
    - **Metrics PDF:** in the chosen `lang` (`dir="rtl"` for ar).
      - Header: logo, "Third Pillar", title "Metrics report", period text (or the per-country range table when `sameRange` is false), countries, and "As of {time}" in `displayTimeZone`.
      - Then the chosen sections, each with its scope label, as tables and horizontal bars drawn with CSS widths, no chart library.
      - The pending-rate note, and gross / reversed / net when reversals exist.
      - The footer line "Reports show totals only, never names or personal details." and page numbers.
      - File name `Third-Pillar-metrics-<Mon>-<YYYY>.pdf`, `-last-30-days`, `-Q<n>-<YYYY>`, `-<YYYY>` or `-<from>-to-<to>`, as in the mockup.
    - **Statement PDF:** the CSV's columns and rows, with a header of family ref and person name. File name `statement-<ref>.pdf`.
    - **File names** are ASCII only: every character outside `[A-Za-z0-9._-]` becomes `-`, at most 100 characters. `filename*` carries the same name.

20. **Audit:** each export writes a business audit entry:
    - `export_requested`: kind, countries, period or resolved periods, sections, `calcVersion`; for a statement, `personId`. Never names.
    - `export_downloaded`: once per download link given.

21. **Observability, within the existing setup (no new AWS resources).** Structured log lines, which Task 0 matches to the existing log format and destination:
    - `reporting.refresh`: `{countries, ms, ok}`, and a warning when `ms > 10000` or the run fails
    - `reporting.pdf`: `{exportId, kind, attempt, ms, sizeBytes, outcome, error}`
    - `reporting.sweep`: `{requeued, resent, failed, purged, pruned}`
    - `report_refresh_state.last_error` and the dashboard's stale banner make a failing refresh visible to users.

    Alarms on these logs would be new AWS resources and need approval. They are listed in the runbook as an option.

## Review Focus

1. **A period with reversals, pending-rate events, and an application created at 00:30 Cairo time on the 1st (`2026-10-31T22:30Z`).** An October event reversed in November stays in October's events and gross, and appears in November's reversed amount and `reversalEvents`. A pending-rate event is counted as an event and in reach, and excluded from USD. The application counts as received in November for Cairo. Test in Task 2.
2. **A user with one country asks for "All countries", a custom range or an export naming another country.** They get only their countries' figures. Naming another country is 403 with `needsPermission`. Partner rows come only from their countries' allocations. `report_figures_api` refuses in the database even if the controller check were skipped. Tests in Tasks 2, 4 and 8.
3. **Two countries and the same staff member or program in both.** `assistance.staff` and `programs` count them once. No id appears in the response. Tests in Tasks 1 and 4.
4. **A new country with no data.** The dashboard shows zeros and "—" for average days (never `NaN`, `Infinity` or a 0-width crash), and the PDF renders the same. Tests in Tasks 2, 5 and 9.
5. **An Arabic PDF with a 60-character program name and 30 programs, rendered inside the real worker image.** Arabic font embedded (not a fallback box), RTL order, Latin digits, long names wrap, no clipped cells, bars stay inside their track, no Chromium process left behind. Tests in Tasks 7 and 9.
6. **Chromium crashes, the worker dies mid-job, or a stale attempt wakes up.** A failed attempt is released and the retry succeeds within the 3-minute polling window. A dead worker's job is requeued by the sweeper. The export never stays `running`, and a stale attempt cannot finish the job. The web stops polling and says why. Tests in Tasks 9 and 10.
7. **The country is locked or the permission removed after the request.** The job ends `country_locked` or `permission_revoked` without retries, and a finished file cannot be downloaded. Tests in Tasks 8 and 9.
8. **The dashboard and the PDF disagree.** An export requested with the page's snapshot versions renders exactly the figures on screen, even after a refresh in between. Test in Task 8.

---

### Task 0: Verify project facts (no code)

**Files:** none in the repo. Write the findings in the task report.

**Already checked while writing revision 2** (confirm they still hold; do not redo the research):
- No SQL permission helper exists. `app.staff_country_ids()` (0005) is membership only.
- Pending events get their USD in the worker's `app.sweep_pending_rates` job. The API's rates service only enqueues it. A reversal of a pending event sets a rate in `0032_reversals.sql`.
- `@Idempotent()` exists and stores per user, with replay and a 422 on a different body.
- `app.attach_audit(tbl, sensitive_columns text[])` exists.
- The image runs as `USER node`.

- [ ] **Step 1:** Find and record:
  1. The pg-boss version, and whether it supports queue policies (`singleton`, `stately`), `deadLetter`, `getJobById(queue, id)` and the job states it reports. Where are queue options set today (`apps/worker/src/boss.ts`)?
  2. The function the API guard uses to decide "user U holds permission P in country C" (role map, overrides, `LOCKED`), so Task 2's SQL copy and its cross-check test match it exactly.
  3. How the API and worker connect to PostgreSQL (a login role per app, or `SET ROLE`) and how `app.user_id` is set (`set_config(…, true)` per transaction?).
  4. **Whether a person or household can belong to more than one country.** If yes, **stop and ask**: summing direct beneficiaries across countries would double count, and the fix needs a decision.
  5. Whether the audit log keeps household status changes with old and new values. Record yes or no for the Phase 5 note (call 5).
  6. The exact reversal-approval method that runs the 0032 pending-rate update, for call 3's API trigger.
  7. The worker image's base and architecture (arm64 on t4g). Whether Debian's `chromium` package exists for that base and architecture, and its version against `playwright-core`. Whether this machine's Podman can build and run `--platform linux/arm64` (emulation inside the Podman machine).
  8. The current log format and where worker logs go (CloudWatch group or file).
  9. The file names of Phase 3c's migrations, for the conflict check in Task 11.
- [ ] **Step 2:** If any finding contradicts a call in this plan, stop and report it before Task 1.

### Task 1: Phase 4a contracts (schemas, period helpers, errors, OpenAPI stubs)

**Files:**
- Create:
  - `packages/shared/src/schemas/reporting.ts`
  - `packages/shared/src/reporting.ts` (period helpers, `combineFigures`, `exportFileName`, `safeFileName`, `isValidTimeZone`)
  - `apps/api/src/modules/reporting/reporting.errors.ts`
  - `apps/api/src/modules/reporting/reporting.stubs.controller.ts` (temporary, deleted in Task 4 and Task 8)
- Modify:
  - `packages/shared/src/schemas/index.ts`
  - `packages/shared/src/email.ts` (queue names)
  - `packages/shared/src/i18n/en.json`, `ar.json`
  - `apps/api/src/app.module.ts`
- Test:
  - `packages/shared/src/schemas/reporting.test.ts`
  - `packages/shared/src/reporting.test.ts`
  - `apps/api/src/modules/reporting/errors.i18n.test.ts`

**Interfaces:**
- **Produces enums:**
  - `PERIOD_KINDS = ['month','d30','quarter','year','custom']`
  - `EXPORT_KINDS = ['dashboard','statement']`
  - `EXPORT_STATUSES = ['queued','running','done','failed']`
  - `EXPORT_SECTIONS = ['key_figures','applications','people_served','assistance']`
  - `AGE_BANDS = ['a0_5','a6_12','a13_17','a18_35','a36_59','a60','unknown']`
  - `METRIC_TIME_SCOPES = ['current','selected_period','all_time']`
- **Produces queue names:**
  - `REPORT_REFRESH_QUEUE = 'reporting.refresh'`
  - `REPORT_PDF_QUEUE = 'reporting.pdf'`
  - `REPORT_SWEEP_QUEUE = 'reporting.sweep'`
- **Schemas:**
  - `PeriodSchema`: `{ kind: 'month'|'d30'|'quarter'|'year' } | { kind: 'custom', from: isoDate, to: isoDate }`, with the refinement `from <= to`, span ≤ 366 days.
  - `DashboardQuerySchema`: `{ countryIds: uuid[] (1..20, unique), period }`.
  - `DashboardFiguresSchema` (strict): `{ calcVersion, current, period, allTime }`, with exactly the keys of call 4.1–4.3. Every money value is a string of minor units.
  - `SnapshotFiguresSchema`: `DashboardFiguresSchema` plus `distinct` (call 4.4). Internal: used by the API and the worker, never in an API response.
  - `DashboardResponseSchema`: `{ countries: { countryId, code, name, currency, timeZone, from, to, asOf, snapshotVersion: string | null, figures }[], combined: { asOf, sameRange: boolean, figures }, stale: boolean }`.
  - `RecentSchema`: `{ events?: { date, name, program, countryCode, amount: MoneySchema, usd?: string, by }[], pendingApplications?: { reviewItemId, name, source, people, assignedTo?, waitingDays }[] }`.
  - `CreateExportSchema`: discriminated on `kind`, with the params of call 13; `displayTimeZone` refined with `isValidTimeZone`.
  - `ExportDataSchema` (`schemaVersion: 1`): what `report_data` holds for each kind.
  - `ExportSchema`: `{ id, kind, status, fileName, createdAt, finishedAt?, dataAsOf, error?, errorParams? }`.
- **`reporting.ts`:**
  - `periodRange(period: Period, today: string /* YYYY-MM-DD in the country's zone */): { from: string; to: string }`
  - `todayIn(timeZone: string, now: Date): string`
  - `combineFigures(list: SnapshotFigures[]): SnapshotFigures`: sums every count and money string (as `BigInt`); merges `byProgram` by `programId` and `byCurrency` by currency; keeps partner rows per `partnerId` with summed values; unions `distinct` with `Set`s and sets `staff`, `programs` and `partners[].programs` from the union sizes; refuses mixed `calcVersion`.
  - `stripDistinct(f: SnapshotFigures): DashboardFigures`
  - `averageDays(seconds: number, n: number): number | null`, rounded to 0.1
  - `exportFileName(kind, params, today): string` (call 19)
  - `safeFileName(s: string): string`
  - `isValidTimeZone(tz: string): boolean`: true when `new Intl.DateTimeFormat('en', { timeZone: tz })` does not throw
- **`REPORTING_ERRORS`** (a different body for a used `Idempotency-Key` stays the platform interceptor's existing 422):

  | Code | Status | Params |
  |---|---|---|
  | `period_invalid` | 422 | `maxDays` |
  | `countries_duplicate` | 422 | none |
  | `sections_required` | 422 | none |
  | `time_zone_invalid` | 422 | none |
  | `country_locked` | 423 | `countryName` |
  | `permission_revoked` | 403 | `countryName` |
  | `export_not_found` | 404 | none |
  | `export_not_ready` | 409 | `status` |
  | `snapshot_stale` | 409 | none |
  | `export_expired` | 410 | `days` |
  | `export_limit` | 429 | `max` |
  | `pdf_failed` | 500 | none |

- **Stub routes** (501, with `@Permission` as in Tasks 4 and 8):
  - `GET /api/dashboard`
  - `GET /api/dashboard/recent`
  - `POST /api/reports/exports`
  - `GET /api/reports/exports`
  - `GET /api/reports/exports/:id`
  - `GET /api/reports/exports/:id/download`

- [ ] **Step 1: Write failing tests.** `periodRange`:
  - `{kind:'month'}` on `2026-11-19` → `2026-11-01..2026-11-19`
  - `d30` → `2026-10-21..2026-11-19`
  - `quarter` → `2026-10-01..2026-11-19`
  - `year` → `2026-01-01..2026-11-19`
  - `year` on `2027-01-01` → `2027-01-01..2027-01-01`

  `todayIn`:
  - `('Africa/Cairo', new Date('2026-10-31T22:30:00Z'))` → `'2026-11-01'`
  - at the same instant `2026-12-31T21:30:00Z`: Cairo → `'2026-12-31'`, `Asia/Riyadh` → `'2027-01-01'`
  - the day Cairo's daylight saving time starts and ends (dates from the tz database for 2026): the local date is still correct at 00:30 and 23:30

  `PeriodSchema`:
  - rejects `custom` with 367 days and with `from > to`
  - rejects a future `to` when parsed with the `today` context; `refinePeriod(today)` exposes this

  `DashboardQuerySchema` rejects duplicate `countryIds`.

  `isValidTimeZone`:
  - true for `Africa/Cairo`, `Asia/Gaza`, `UTC` and `Asia/Calcutta`
  - false for `Mars/Base` and `''`

  `combineFigures`:
  - two countries with `grossUsdMinor` `'1000'` and `'2550'` give `'3550'`
  - the same staff id in both countries gives `staff = 1`; two different ones give 2; the same holds for `programs` and `partners[].programs`
  - `byProgram` merges the same `programId`
  - the empty list gives all zeros
  - mixed `calcVersion` throws
  - `stripDistinct` output parses with the strict `DashboardFiguresSchema`, and has no `distinct` key

  `averageDays(0,0)` → `null`; `averageDays(552960, 3)` → `2.1`.

  `exportFileName`:
  - `('dashboard', {period:{kind:'month'}}, '2026-11-19')` → `'Third-Pillar-metrics-Nov-2026.pdf'`
  - `d30` → `'Third-Pillar-metrics-last-30-days.pdf'`
  - `quarter` → `'Third-Pillar-metrics-Q4-2026.pdf'`
  - `year` → `'Third-Pillar-metrics-2026.pdf'`
  - `safeFileName('statement-EG/12 "x".pdf')` → `'statement-EG-12--x-.pdf'`

  `errors.i18n.test.ts`: every code has en and ar with each param.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/shared test` and `--filter @bms/api test errors.i18n`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement the schemas, helpers, errors and stubs.
  - Add i18n keys under `dashboard.*`, `exports.*`, `pdf.*` and `errors.*`, including the scope labels, `dashboard.stale`, and the labels of call 8. The en copy is the mockup's text verbatim where the mockup has it; the ar copy follows it.
  - Register the stubs.
  - Regenerate the OpenAPI and the web API types (`npx -y pnpm@9 --filter @bms/api openapi` and the web's generate script, as in 3b Task 1).
- [ ] **Step 4:** Run the tests again. Expected: PASS. Run `npx -y pnpm@9 -r typecheck`. Expected: 0 errors.
- [ ] **Step 5: Commit.** `feat(shared): Phase 4a reporting contracts`.

### Task 2: Migration 0044 (reporting tables, permission helper and functions)

**Files:**
- Create:
  - `db/migrations/0044_reporting.sql`
  - `db/reporting.test.ts`

**Interfaces:**
- **`app.role_permissions (role text, permission text, primary key (role, permission))`** and **`app.locked_permissions (permission text, role text, primary key (permission, role))`**: filled from `ROLE_PERMISSIONS` and `LOCKED` as they stand (call 1b). Readable by the definer functions only.
- **`app.staff_has_permission(p_user uuid, p_country uuid, p_perm text) returns boolean`:** definer, `stable`. Mirrors the API guard (Task 0, finding 2): the user's roles in that country via `user_country_roles`, then `user_permission_overrides` (grant and revoke), with a grant of a locked permission honoured only for the roles in `app.locked_permissions`. No direct grant; used by the functions below.
- **`report_snapshots`:**
  - Columns: `country_id uuid not null references countries`, `period_kind text check in ('month','d30','quarter','year')`, `period_from date`, `period_to date`, `version bigint not null default nextval('app.report_snapshot_version')`, `calc_version int not null`, `figures jsonb not null` (`SnapshotFiguresSchema`), `as_of timestamptz not null`, `primary key (country_id, period_kind, version)`.
  - A view or query for the latest row per `(country_id, period_kind)`.
  - RLS select for `app_api` by `country_id = ANY ((SELECT app.staff_country_ids()))`.
  - Writes only through `app.report_refresh`. Not audited, because it is a derived cache; the migration comment says so.
- **`report_refresh_state`:** one row (`id boolean primary key default true check (id)`), `dirty_at`, `last_started_at`, `last_finished_at`, `last_error text`. `app.report_mark_dirty()` (definer, granted to `app_api` and `app_worker`) sets `dirty_at = now()`. The worker reads and updates it through definer functions.
- **`report_exports`:**
  - Columns: `id uuid pk`, `kind`, `country_ids uuid[] not null`, `required_any text[] not null`, `params jsonb not null`, `lang text check in ('en','ar')`, `display_time_zone text not null`, `status text default 'queued'`, `file_name text not null`, `report_data jsonb`, `data_as_of timestamptz not null`, `resolved_periods jsonb`, `schema_version int not null`, `calc_version int`, `s3_key text`, `size_bytes int`, `error text`, `error_params jsonb`, `attempt_count int not null default 0`, `last_attempt_at`, `heartbeat_at`, `job_id uuid`, `expires_at`, `requested_by uuid not null default app.setting_uuid('app.user_id') references users`, `created_at`, `started_at`, `finished_at`.
  - Index `(requested_by, created_at desc)`. Index `(status, heartbeat_at)`.
  - RLS for `app_api`: `requested_by = app.setting_uuid('app.user_id')` for select and insert. There is no update or delete policy for `app_api`, except setting `job_id` on its own row in the request transaction: allow it through a definer `app.report_export_set_job` granted to `app_api` and `app_worker`.
  - `app_worker` has no table grant. It works only through the functions below.
  - Audited with `select app.attach_audit('report_exports', '{report_data}')`, so the audit log records that `report_data` changed but never its value.
- **Functions** (all `security definer`, `set search_path = pg_catalog, pg_temp`, fully qualified names, `revoke execute … from public` and then only the grant named):
  - `app.report_calc_version() returns int`: 1. Granted to `app_api` and `app_worker`.
  - `app.report_figures_internal(p_country, p_from, p_to) returns jsonb`: `stable`. No grant. Returns `SnapshotFiguresSchema` (call 4). Every timestamp compared with the period is converted with `at time zone c.time_zone` first.
  - `app.report_figures_api(p_countries uuid[], p_from, p_to)`: granted to `app_api`. Checks `dashboard` for `app.setting_uuid('app.user_id')` in every country with `app.staff_has_permission`, then calls the internal function.
  - `app.report_refresh(p_country, p_today) returns void`: granted to `app_worker`. Inserts a new version of the four standard rows using the same period rules as `periodRange` (written in SQL, cross-checked by the test).
  - `app.report_refresh_begin()`, `app.report_refresh_end(p_error text) returns boolean`: granted to `app_worker`. `end` returns true when `dirty_at > last_started_at` (another run is needed).
  - `app.report_prune()`: granted to `app_worker`. Deletes snapshot versions older than 24 h except the latest per `(country_id, period_kind)`. Sets `report_data = null` on exports past retention (call 12).
  - `app.report_export_claim`, `app.report_export_release`, `app.report_export_heartbeat`, `app.report_export_finish`, `app.report_export_guard`, `app.report_export_sweep_list`: granted to `app_worker` (calls 14 and 16). `app.report_export_set_job`: granted to `app_api` and `app_worker`.
- `staff_notifications.kind` check gains `'export_threshold'`.

- [ ] **Step 1: Write failing tests** against a real PostgreSQL (Testcontainers, `@bms/test-db`).
  - **Seed** one country `Africa/Cairo` / EGP:
    - household A, active, 5 people (one person with no dob); household B, active, 3 people
    - one `denied` household
    - events (the person is named for each, so reach is predictable):
      - 100.00 USD on `2026-11-01`, for a person of A
      - EGP 500.00 with a rate, for a person of B
      - EGP 200.00 `flag_pending_rate`, for a second person of A
      - a 50.00 USD event on `2026-11-05` for a person of B, and its −50.00 reversal on `2026-11-05`. That person has no other November event.
      - a 30.00 USD event on `2026-10-20` for a person of A, and its −30.00 reversal on `2026-11-10`
      - an unrelated event dated `2026-10-31`, for a person of B
    - review items:
      - an application created `2026-10-31T22:30Z` (00:30 on 1 November in Cairo) and approved `2026-11-06T22:30Z` (exactly 6 days)
      - one created and denied on 2026-11-03 (0 s)
      - one created 2026-11-04 and still open
      - one auto-superseded zakat item
  - **Assert** `report_figures_internal(c, '2026-11-01', '2026-11-19')`:
    - `assistance.events = 4` (100 USD, EGP 500, EGP 200 pending, 50 USD original); `reversalEvents = 2`; `pendingRateEvents = 1`
    - `grossUsdMinor` = 10000 + the EGP 500 at its rate + 5000
    - `reversedUsdMinor` = 5000 + 3000
    - `netUsdMinor` = gross − reversed
    - `byCurrency` EGP includes the pending 200.00 in `grossMinor`
    - the October events are excluded from `events`
  - **Assert** for `'2026-10-01'..'2026-10-31'`:
    - `events = 2` (the 30 USD event, though now reversed, and the 31 October event)
    - `grossUsdMinor` includes 3000
    - `reversedUsdMinor = 0`
    - `applications.received = 0`: the 22:30Z application belongs to November in Cairo
  - **Assert** `reach` for November:
    - `directBeneficiaries = 3`: the 100 USD person, the EGP 500 person and the pending EGP 200 person. The 50 USD person is not effective.
    - `householdsServed = 2`, `householdMembersReached = 8`, `age.unknown = 1`
  - **Assert** `current`: `ageUnknown = 1`, and that person is in neither `activeAdults` nor `dependents`.
  - **Assert** applications for November: `received = 3`, `approved = 1`, `denied = 1`, `applicationsPending = 1`, `secondsApproved = 518400`.
  - **Assert** `distinct.staffIds` holds UUIDs only, and no key or value anywhere in the JSON is a name, `ref_code`, phone, or person or household id: walk the JSON and compare every string against the seed's personal values and ids.
  - **Empty country:** every count is 0 and every `seconds*` is 0.
  - **`report_refresh`:**
    - writes 4 rows
    - a second run adds 4 rows with a higher `version` and a newer `as_of`; the latest view shows 4
    - `report_prune` with versions older than 24 h keeps only the latest of each
    - `period_from` for `month` on `2026-11-19` = `2026-11-01`
  - **`report_refresh_state`:** `begin`, then `report_mark_dirty`, then `end` returns true; with no mark in between, `end` returns false.
  - **Permission helper (call 1b):**
    - `app.role_permissions` and `app.locked_permissions` equal the pairs of `ROLE_PERMISSIONS` and `LOCKED` imported from `@bms/shared`
    - for every role, every permission, and no override, a grant override and a revoke override, `app.staff_has_permission` equals the API guard's answer, including a grant of a locked permission to a role outside `LOCKED` (false)
  - **Permissions and RLS:**
    - a Gaza-only staff session sees no Egypt snapshot
    - `report_figures_api` with Egypt, called in a Gaza-only session, raises `insufficient_privilege`
    - `app_api` cannot execute `report_figures_internal` or `report_refresh`
    - `report_exports` rows of another user are invisible, and `app_api` cannot update them
    - `app_worker` cannot select `report_exports` directly
    - `public` has no execute right on any `app.report_*` function or on `app.staff_has_permission` (query `pg_proc` / `has_function_privilege`)
  - **Claim, release and finish:**
    - two concurrent `report_export_claim` calls on a queued row: exactly one gets an attempt
    - a claim on a `running` row with a fresh heartbeat returns nothing; with a heartbeat older than 90 s it returns attempt 2
    - `report_export_release` with the current attempt sets `queued`, and the next claim at once returns attempt 2; with a stale attempt it returns false and changes nothing
    - `report_export_finish` with attempt 1 after attempt 2 started returns false and changes nothing
    - `done → running` is refused
  - **Guard:** a locked country returns `country_locked` with the name; a requester who lost `export` returns `permission_revoked`.
  - **Audit:** an update of `report_data` writes an audit row that names the column and holds no value of it.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/db exec vitest run reporting.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Use `distinct on` and CTEs; read every source table with explicit `country_id = p_country` filters.
- [ ] **Step 4:** Run the test again. Expected: PASS. `EXPLAIN` of `report_figures_internal` on the seed shows index use on `assistance_events (country_id, …)`. If no index starts with `country_id, event_date`, add `create index … on assistance_events (country_id, event_date)` in this migration. Also index `assistance_events (reverses_event_id)` if missing.
- [ ] **Step 5: Commit.** `feat(db): reporting snapshots, exports, figures and permission helper`.

### Task 3: Worker refresh job, dirty marker, and the refresh triggers

**Files:**
- Create:
  - `apps/worker/src/jobs/report-refresh.ts`
  - `apps/worker/src/jobs/report-refresh.test.ts`
  - `apps/api/src/modules/reporting/refresh.ts` (`markDirtyAndRefresh`)
- Modify:
  - `apps/worker/src/boss.ts`, `boss.test.ts`
  - `apps/worker/src/jobs/pending-rate-sweep.ts`, `pending-rate-sweep.test.ts`
  - `apps/api/src/modules/distributions/distributions.service.ts` (close)
  - `apps/api/src/modules/distributions/close.e2e.test.ts`
  - the reversal-approval method found in Task 0 (finding 6), and its e2e test

**Interfaces:**
- Consumes `app.report_refresh`, `report_refresh_begin/end` and `report_mark_dirty` (Task 2), and `REPORT_REFRESH_QUEUE` (Task 1).
- Produces `runReportRefresh(db: Kysely<DB>, boss, now: Date): Promise<{ countries: number; ms: number; again: boolean }>`. It calls `begin`; for each country it calls `app.report_refresh(id, todayIn(tz, now))` in its own transaction; it calls `end(error)`; and when `end` returns true it sends another refresh job. It logs per call 21.
- Produces `markDirtyAndRefresh(tx, boss)` in the API reporting module, exported for the distributions and money modules: `select app.report_mark_dirty()` and `boss.send(REPORT_REFRESH_QUEUE, {}, { db: kyselyBossDb(tx), singletonKey: 'all' })`.
- Produces `markDirtyAndRefreshWorker(db, boss)` in `report-refresh.ts`: the same two calls from the worker.
- Changes `sweepPendingRates` callers in `boss.ts`: when it returns `n > 0`, call `markDirtyAndRefreshWorker`.

- [ ] **Step 1: Write failing tests.**
  - `runReportRefresh` with two countries writes 8 snapshot rows.
  - With `now = 2026-10-31T22:30Z`, Cairo's `month` row starts `2026-11-01`.
  - With a Cairo and an `Asia/Riyadh` country at `2026-12-31T21:30Z`, Cairo's `year` row is 2026 and Riyadh's is 2027.
  - **Lost-update scenario (F7):** start a run; while it runs, call `markDirtyAndRefresh` (a distribution close); let the run finish; assert that a follow-up refresh job exists, and that after it runs the snapshot includes the closed distribution's figures.
  - A failing country sets `last_error`, and the other country is still refreshed.
  - The queue options and the schedule `*/15 * * * *`, asserted the way existing schedules are in `boss.test.ts`.
  - `close.e2e`: closing a distribution marks dirty and sends one `reporting.refresh` job in the same transaction. If the close rolls back, there is neither.
  - **Pending-rate sweep:** a sweep that resolves one event marks dirty and sends a refresh; a sweep that resolves none does neither.
  - **Reversal of a pending event:** approving it marks dirty and sends a refresh in the same transaction.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/worker test report-refresh pending-rate-sweep` and the e2e tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Queue options: `retryLimit: 2`, `expireInSeconds: 300`, `deleteAfterSeconds: JOB_RETENTION_SECONDS`, plus the `stately` (or singleton) policy if Task 0 found support for it.
  - In the API, inject `PG_BOSS` as `NotifyService` does.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(worker): refresh dashboard snapshots without losing updates`.

### Task 4: API reporting module: dashboard reads

**Files:**
- Create:
  - `apps/api/src/modules/reporting/reporting.module.ts`
  - `dashboard.controller.ts`, `dashboard.service.ts`
  - `dashboard.e2e.test.ts`
- Modify:
  - `reporting.stubs.controller.ts` (remove the two dashboard stubs)
  - `app.module.ts`

**Interfaces:**
- **`GET /api/dashboard?countryIds=…&period=month|d30|quarter|year|custom&from&to`:**
  - Permission: `@Permission('dashboard','country')`, checked for **every** id in `countryIds`. A missing one is 403 with `needsPermission: 'dashboard'` and `countryName`. Duplicates are 422 `countries_duplicate`.
  - Returns `DashboardResponseSchema`, parsed in strict mode before sending, so `distinct` can never leak.
  - Standard periods read the latest `report_snapshots` row per country. A country with no snapshot yet is computed live once through `report_figures_api` and returned with `asOf = now` and `snapshotVersion = null`.
  - `custom` calls `report_figures_api` for all countries, after validating the range against each country's today (422 `period_invalid`).
  - `combined` = `stripDistinct(combineFigures(...))`; `asOf` is the oldest; `sameRange` compares the resolved ranges; `stale` per call 10a.
- **`GET /api/dashboard/recent?countryIds=…`:** `@AnyPermission(['records','approve_applications'],'country')`.
  - `events` only if the user holds `records` in that country: last 10 by `created_at` across the chosen countries, with the person's display name, program name, country code, amount, USD and the logger's display name.
  - `pendingApplications` only with `approve_applications`: oldest 4 open, with waiting days.
  - Each list is read through the owning module's exported service (families: `ReviewService.listOpenApplications(ctx, countryIds, limit)`; money: `AssistanceService.recent(ctx, countryIds, limit)`) to keep module boundaries. Add those two methods, with tests in the owning module's e2e file.

- [ ] **Step 1: Write failing e2e tests.**
  - A Country Manager of Egypt asking for Egypt + Gaza gets 403 naming Gaza.
  - Egypt only with `month` returns one country, with `asOf` and `snapshotVersion` equal to the latest snapshot's.
  - Egypt + Gaza for a user with both, with the same staff member logging in both: `combined.figures.period.assistance.staff = 1`, and the raw response body contains no staff id (search the JSON text for the seeded UUIDs).
  - `custom` with 400 days → 422 `period_invalid`, `{maxDays: 366}`.
  - Duplicate `countryIds` → 422.
  - A snapshot older than 45 minutes gives `stale: true`.
  - View Only (`dashboard`, `records`) gets `events` and no `pendingApplications`.
  - Finance (`dashboard` only) gets 403 on `/recent` with `needsPermission`.
  - A country with no snapshot returns figures computed live.
  - The route-permission test lists the two new routes.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/api exec vitest run src/modules/reporting/dashboard.e2e.test.ts` (with the Podman Testcontainers env). Expected: FAIL.
- [ ] **Step 3:** Implement and regenerate the OpenAPI and web types.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(api): dashboard figures and recent rows`.

### Task 5: Web dashboard, part 1 (header, key figures, applications)

**Files:**
- Create:
  - `apps/web/src/features/dashboard/Dashboard.tsx`
  - `dashboard-model.ts`, `dashboard-model.test.ts`
  - `dashboard.css`
  - `KeyFigures.tsx`, `Applications.tsx`, `ScopeLabel.tsx`
  - `apps/web/e2e/dashboard.spec.ts`, `apps/web/e2e/dashboard-fixtures.ts`
  - `apps/web/e2e/visual/dashboard.spec.ts`
- Modify:
  - `apps/web/src/app/routes.tsx`: `/` renders the lazy `Dashboard` for holders of `dashboard`, and the old `Home` header for others
  - `packages/shared/src/i18n/en.json`, `ar.json`

**Interfaces:**
- Consumes the Task 4 API (`combined` for display, `countries` for per-country lines and ranges) and `averageDays` (Task 1). The web does not call `combineFigures`.
- Produces:
  - `usePeriod()`: state `{period, setPeriod}`, kept in the URL query (`?period=month` or `?from=&to=`), so a reload keeps it.
  - `DashboardView(props: { data: DashboardResponse; period; countries })`, reused in Task 6.

- [ ] **Step 1: Write failing tests.**
  - `dashboard-model.test.ts`:
    - the percent text "46% of decisions" uses `approved / (approved + waitingList + denied)`
    - with 0 decisions it shows "—"
    - the "as of" text uses `combined.asOf` in the browser's zone
    - the USD card shows "≈ $86,420" from `netUsdMinor '8642000'`, and the gross / reversed sub-line only when `reversedUsdMinor > 0`
    - a negative net shows with a minus sign, not as NaN
    - `sameRange: false` gives the per-country range text
  - `dashboard.spec.ts` (mocked API as in 3b fixtures):
    - choosing "This quarter" in the header presses the "Quarter" pill
    - pressing "30 days" changes the header select
    - "Custom range…" opens from and to date inputs, and an invalid range shows `errors.period_invalid`
    - a one-country user sees no select
    - each section shows its scope label
    - `stale: true` shows the banner
    - one API call for figures, plus at most one for recent rows, on initial load
  - The visual spec with `forEachLook`, compared with `Main.dc.html`'s header, KPI row and Applications card.
- [ ] **Step 2:** Run the web unit tests and `npx -y pnpm@9 exec playwright test dashboard`. Expected: FAIL.
- [ ] **Step 3:** Implement with the styling plan's tokens and classes.
  - Cards follow the mockup's colours through existing tokens: navy for Received, the blue, amber, red and grey tints for the other outcomes.
  - Averages are shown as "{n} days" with one decimal, and "—" when null.
  - The KPI cards follow call 8.
  - The "as of" line sits under the page header.
- [ ] **Step 4:** Run the tests again. Expected: PASS. Run `node apps/web/scripts/visual-container.mjs --check`. Expected: 0 differing. Starting bundle < 200 KB: the dashboard chunk is lazy.
- [ ] **Step 5: Commit.** `feat(web): dashboard header, key figures and applications`.

### Task 6: Web dashboard, part 2 (people served, assistance, partners, attention, recent)

**Files:**
- Create in `apps/web/src/features/dashboard/`:
  - `PeopleServed.tsx`
  - `AssistanceByProgram.tsx`
  - `PartnersTable.tsx`
  - `Attention.tsx`
  - `RecentEvents.tsx`
- Modify:
  - `Dashboard.tsx`
  - `dashboard.css`
  - the en and ar files
  - `apps/web/e2e/dashboard.spec.ts`
  - the visual spec

**Interfaces:**
- Consumes `DashboardView` and the `/recent` response (Task 4).

- [ ] **Step 1: Write failing tests.**
  - People served:
    - three separately labelled numbers: direct beneficiaries, households served, household members reached
    - gender and age bars: widths are relative to the largest band and never exceed 100%. "· 52%" is computed from `householdMembersReached`, and shows "· —" when 0.
  - Assistance by program: sorted by `netUsdMinor` descending, with bar widths relative to the first; a negative or zero first value gives zero-width bars, not a crash.
  - By country: each line shows local net totals per currency "EGP 1,096,425 (≈ $22,150)".
  - Partners table:
    - all-time rows summed across the chosen countries, with `programs` from the server's union
    - a partner with zeros still listed, as in the mockup
    - "Manage partners ›" only for holders of `partners`
  - Attention:
    - the total "N items waiting" equals the sum of the rows
    - each row links to `/review?kind=<kind>` or `/distributions?filter=without_sheet`
    - rows with 0 are hidden
    - "Open review queue" links to `/review`
  - Recent events and Pending Application Review show only with the permissions of call 10. "Waiting 8 days" gets the late chip, "Waiting 3 days" does not.
  - Empty data shows zeros, no `NaN`.
  - Visual spec for the full page at 1440 and 360, en and ar.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. If the review screen does not yet accept a `kind` filter from the query string, add it, with its test in `review.spec.ts`. If the distributions list does not accept `filter=without_sheet`, add it, with its test in `distributions.spec.ts`.
- [ ] **Step 4:** Run the tests again. Expected: PASS. Visual check: 0 differing.
- [ ] **Step 5: Commit.** `feat(web): dashboard people served, assistance, partners and attention`.

### Task 7: PDF engine in the worker (Chromium, isolation, fonts, image, memory, bucket access)

**Files:**
- Create:
  - `apps/worker/src/pdf/render-pdf.ts`, `render-pdf.test.ts`
  - `apps/worker/src/pdf/fonts.ts`, `fonts.test.ts`
  - `apps/worker/assets/fonts/*.woff2`: copies of the 6 files of call 18
  - `apps/worker/scripts/pdf-image-check.ts`: runs inside the built image (step 3)
- Modify:
  - `apps/worker/package.json` (`playwright-core`, pinned to the web's Playwright version)
  - `infra/docker/Dockerfile`: worker only, `apt-get install --no-install-recommends chromium` (run as root before the existing `USER node`), `ENV PDF_CHROMIUM_PATH=/usr/bin/chromium`, guarded by `if [ "$APP" = worker ]`. The image keeps `USER node`.
  - `infra/compose/docker-compose.yml`: worker `mem_limit: 768m`, `shm_size: 256m`
  - `infra/scripts/render-env.sh`: `FILES_BUCKET` in `worker.env`
  - `infra/lib/data-stack.ts`: files bucket lifecycle rule
  - `infra/test/*`: assert the rule
  - `apps/worker/src/s3-object-store.ts`: `put(key, body, contentType)` and `delete(key)`, added if missing, with a bucket parameter

**Interfaces:**
- `renderPdf(html: string, opts?: { timeoutMs?: number; footerHtml?: string }): Promise<Buffer>`. It launches Chromium, opens a context with `javaScriptEnabled: false`, routes every request that is not `data:` or `about:` to `abort()`, sets the content, prints A4 with `printBackground`, 12 mm margins and the footer template, and closes the browser in `finally`. The default timeout is 60000.
- `fontFaceCss(): string`: `@font-face` rules with base64 data URLs, read once and cached.
- The files bucket lifecycle rule:
  - `{ prefix: 'exports/', expiration: Duration.days(7), noncurrentVersionExpiration: Duration.days(1) }`

- [ ] **Step 1: Write failing tests.**
  - `renderPdf('<html><body><p>مرحبا Hello 123</p></body></html>')` returns a buffer that starts with `%PDF-`.
  - A second call works after the first, so the browser was closed.
  - A page that never finishes loading rejects after `timeoutMs: 500`, and no Chromium process stays behind: the browser's `process()` has exited.
  - **No network:** HTML with `<img src="http://127.0.0.1:<port>/x">` and `<link href="https://example.com/a.css">` renders, and a local test server records zero requests.
  - **No script:** `<script>document.body.innerHTML='X'</script>` has no effect on the output (extract the text with `pdf-parse` or an equivalent dev dependency).
  - `fonts.test.ts`: each worker font is byte-identical (sha256) to `apps/web/public/fonts/<same name>`.
  - The infra test: the files bucket has the `exports/` rule.
  - A compose test, or a grep step in the infra test: worker `mem_limit` is `768m` and `shm_size` is `256m`.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/worker test pdf` and `--filter @bms/infra test`. Expected: FAIL.
- [ ] **Step 3:** Implement, then check in the real image:
  - **Architecture (C11):** if Task 0 found that this machine's Podman can run `linux/arm64`, build and run with `--platform linux/arm64`. Otherwise run the same checks on the native `linux/amd64` build, and record in the task report and the runbook that the arm64 check runs on staging after deploy, with the user's approval, before the first real export.
  - Build: `podman build [--platform linux/arm64] --build-arg APP=worker -f infra/docker/Dockerfile .`. Record the image size before and after in the task report.
  - `podman run --rm [--platform …] --entrypoint /usr/bin/chromium <image> --version`.
  - `podman run --rm [--platform …] --shm-size 256m --memory 768m <image> node_modules/.bin/tsx scripts/pdf-image-check.ts`, which:
    - renders the Arabic 30-program fixture of Task 9 (or a placeholder until Task 9, re-run there) with Chromium's sandbox on, as the `node` user
    - checks `%PDF-` and that no `chromium` process remains afterwards
    - prints the peak memory of the container (`/sys/fs/cgroup/memory.peak`) in the task report
  - If the sandbox fails to start: try a seccomp profile for Chromium. If that also fails, **stop and ask** before using `--no-sandbox`.
  - Run `npx -y pnpm@9 --filter @bms/infra exec cdk synth` and revert any change to `infra/cdk.context.json`.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(worker): isolated headless Chromium PDF engine and export storage`.

### Task 8: Export API (request, freeze, status, list, download, limits, alerts, lock, audit)

**Files:**
- Create in `apps/api/src/modules/reporting/`:
  - `exports.controller.ts`, `exports.service.ts`
  - `exports.e2e.test.ts`
- Modify:
  - `reporting.stubs.controller.ts` (deleted)
  - `reporting.module.ts`
  - `apps/api/src/modules/notify/` (template `export_threshold`, en and ar, and the notification kind)
  - the ledger module: export a `statementRows(ctx, personId)` service method that the CSV builder also uses, if one does not exist
  - the en and ar files

**Interfaces:**
- **`POST /api/reports/exports`:**
  - `@Idempotent()`, with the header `Idempotency-Key` (uuid, required). Body: `CreateExportSchema`. Returns 202 `{id}`.
  - Permission:
    - `dashboard` kind: `@Permission('export','country')`, checked for every `countryIds` entry
    - `statement` kind: `@AnyPermission(LEDGER_ANY,'country')` for the person's country, which is read through the ledger module
  - In one transaction:
    1. `pg_advisory_xact_lock(hashtext('report_export:' || user_id))`.
    2. Check `countries.locked_at` for each country: 423 `country_locked`.
    3. Count the user's `queued` and `running` exports: 3 or more is 429 `export_limit`.
    4. Freeze the data (call 12): snapshot versions, latest snapshots, a live custom computation, or statement rows. Missing versions are 409 `snapshot_stale`.
    5. Insert `report_exports`, with `file_name = exportFileName(…)` (a statement uses the household's `ref_code` through the families service), `required_any`, `data_as_of`, `resolved_periods`, `schema_version` and `calc_version`.
    6. Write the `export_requested` business audit entry (call 20).
    7. Count the user's exports in the last 24 h. At 21 or more, with no `export_threshold` notification for this user in the last 24 h, queue the notification and email to every active System Admin (call 15).
    8. `boss.send(REPORT_PDF_QUEUE, {exportId}, { db: kyselyBossDb(tx) })`, then `app.report_export_set_job(id, jobId)`.
- **`GET /api/reports/exports`:** the requester's last 10.
- **`GET /api/reports/exports/:id`:** `ExportSchema`. It is 404 `export_not_found` for another user's export, because RLS hides it.
- **`GET /api/reports/exports/:id/download`:**
  - Not `done`: 409 `export_not_ready` `{status}`.
  - Past `expires_at`: 410 `export_expired` `{days: 7}`.
  - Locked country: 423 `country_locked`. A lost permission (`required_any` re-checked in every country): 403 `permission_revoked` `{countryName}`.
  - Otherwise: `{url}` from `FileStore.presignGet(s3_key, fileName)` and an `export_downloaded` audit entry.

- [ ] **Step 1: Write failing e2e tests.**
  - A Country Manager of Egypt exports Egypt and gets 202, one `reporting.pdf` job (its id stored as `job_id`) and one `export_requested` audit entry with no names.
  - The same request repeated with the same `Idempotency-Key` returns the same id and creates no second job. The same key with other sections gives the interceptor's 422.
  - **Frozen = on screen (Review Focus 8):** read `/api/dashboard`, run a refresh that changes the figures, then export with the page's `snapshotVersions`. `report_data` equals the screen's `combined.figures`, not the new snapshot.
  - A version older than the 24 h kept gives 409 `snapshot_stale`.
  - A custom-period export freezes the figures at request. Changing the source data afterwards does not change `report_data`.
  - `report_data` of a dashboard export holds no `distinct` key and no seeded id.
  - `displayTimeZone: 'Asia/Calcutta'` is accepted; `'Mars/Base'` gives 422 `time_zone_invalid`.
  - Egypt + Gaza without Gaza is 403 naming Gaza and `needsPermission: 'export'`.
  - View Only (no `export`) gets 403.
  - A locked Egypt gives 423 `country_locked` `{countryName:'Egypt'}`, even for a System Admin.
  - An empty `sections` list gives 422 `sections_required`.
  - A fourth export while 3 are queued gives 429 `export_limit` `{max: 3}`.
  - Another user's export id gives 404.
  - Download while `queued` gives 409 `export_not_ready` `{status:'queued'}`.
  - Download of a `done` export returns a URL and writes `export_downloaded`.
  - Download of a `done` export after the country was locked gives 423. After the user lost `export` it gives 403 `permission_revoked`.
  - With `expires_at` in the past, the download is 410.
  - **Threshold:** the 21st export in 24 h creates one `export_threshold` notification per active System Admin and queues their staff emails. The 22nd creates none. 21 requests sent concurrently (`Promise.all`, each with its own key) create exactly one alert set.
  - A statement export by Finance for a person in their country is 202, and its audit entry has the `personId`. A Case Worker gets 403.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement and regenerate the OpenAPI and web types.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(api): frozen PDF export requests, downloads and the export alert`.

### Task 9: PDF templates, the worker PDF job, and the sweeper

**Files:**
- Create:
  - `apps/worker/src/pdf/esc.ts`, `esc.test.ts`
  - `apps/worker/src/pdf/metrics-template.ts`, `metrics-template.test.ts`
  - `apps/worker/src/pdf/statement-template.ts`, `statement-template.test.ts`
  - `apps/worker/src/pdf/pdf-strings.ts`: reads `@bms/shared` en and ar JSON under `pdf.*`
  - `apps/worker/src/jobs/report-pdf.ts`, `report-pdf.test.ts`
  - `apps/worker/src/jobs/report-sweep.ts`, `report-sweep.test.ts`
- Modify:
  - `apps/worker/src/boss.ts`, `boss.test.ts`
  - `apps/worker/src/main.ts` (`FILES_BUCKET` required outside test)
  - the en and ar files (`pdf.*`)

**Interfaces:**
- `metricsHtml(input: { lang: 'en'|'ar'; displayTimeZone: string; countries: { name: string; currency: string }[]; resolvedPeriods: { countryId; from; to }[]; asOf: string; sections: ExportSection[]; figures: DashboardFigures }): string`
- `statementHtml(input: { lang; displayTimeZone; ref: string; personName: string; rows: StatementRow[] }): string`, where `StatementRow` is the row type the CSV builder uses. Move it to `packages/shared` if the worker cannot import it.
- `runReportPdf(deps: { db; s3; render: typeof renderPdf; now; log }, job: { data: { exportId }; retryCount: number; retryLimit: number }): Promise<void>`. The queue is registered with `includeMetadata: true`.
  1. `report_export_claim`. No row: return.
  2. `report_export_guard`. Refused: `finish(failed, error, params)` and return without throwing.
  3. Start the 15 s heartbeat. If it returns false, abort the render.
  4. Parse `report_data` with `ExportDataSchema` for its `schema_version`, and render it. No source tables are read.
  5. Put `exports/<id>-<attempt>.pdf` with `application/pdf`.
  6. `report_export_guard` again. Refused: delete the object, then `finish(failed, …)`.
  7. `finish(done, s3Key, size)`. If it returns false (a stale attempt), delete the object.
  8. Any other error: on the last pg-boss attempt (`job.retryCount >= job.retryLimit`), `finish(failed, 'pdf_failed')`. Otherwise call `report_export_release(id, attempt)`, then rethrow so pg-boss retries.
  9. Stop the heartbeat in `finally`. Log one line per call 21.
- `runReportSweep(deps: { db; boss; now; log })`: call 16's sweeper rules, using `boss.getJobById` for `queued` rows, plus `report_prune`.

- [ ] **Step 1: Write failing tests.**
  - `esc`: `<script>`, `</td>`, `"`, `'` and `&` are escaped.
  - `metricsHtml`:
    - `lang ar` gives `<html lang="ar" dir="rtl">`
    - digits are Latin (`ar-u-nu-latn`)
    - the footer line is present
    - only the chosen sections appear, each with its scope label
    - the pending-rate note appears when the count > 0, and gross / reversed / net when reversals exist
    - `sameRange: false` gives the per-country range table
    - the as-of time is in `displayTimeZone`
    - all-zero figures render "—" for averages and no `NaN`
    - a 60-character program name is present and its cell has `overflow-wrap: anywhere`
    - a program name of `</td><script>alert(1)</script>` appears escaped
    - the font CSS is included
    - no person name, ref code, phone or id appears: render with figures from the Task 2 seed shape and grep
  - `report-pdf.test.ts`, against a real database, a fake S3 and a real `renderPdf`:
    - a queued dashboard export ends `done`, the S3 key is `exports/<id>-1.pdf`, and the body starts `%PDF-`
    - the job renders `report_data` even after the source tables change (no recalculation)
    - **release and retry (C1):** the first render throws; the row is `queued` again after the handler rethrows; running the handler again (as pg-boss's retry would) claims attempt 2 at once and ends `done` with key `exports/<id>-2.pdf`
    - a render that throws on the last attempt ends `failed` / `pdf_failed`
    - a locked country at attempt start ends `failed` / `country_locked` with `{countryName}`, and the handler does not throw
    - a lock set during rendering ends `failed` / `country_locked`, and the uploaded object is deleted
    - **stale attempt:** attempt 1 is paused; the sweeper requeues; attempt 2 finishes `done`; attempt 1 resumes and its `finish` returns false, and its object is deleted
    - logs captured during the test contain no seeded name, ref code or `report_data` content
    - **Review Focus 5:** an ar PDF with 30 programs renders to `%PDF-`; the same HTML opened with Playwright at A4 width (794 px) has no element with `scrollWidth > clientWidth`, every bar is no wider than its track, and `document.fonts.check("16px \"IBM Plex Sans Arabic\"")` is true
  - `report-sweep.test.ts`:
    - `running` with a 4-minute-old heartbeat and `attempt_count = 1` goes back to `queued` with a new job, and `job_id` is updated
    - the same with `attempt_count = 3` becomes `failed` / `pdf_failed`
    - `running` with a fresh heartbeat is untouched
    - `queued` with a live job (`getJobById` returns `created` or `retry`) is untouched
    - `queued` whose job is missing or `completed` gets one new job and a new `job_id`; a second sweep within 10 minutes sends none
    - `queued` for 61 minutes becomes `failed`
    - `report_data` of an export older than 7 days is purged; other columns stay
    - the schedule `*/5 * * * *` is asserted in `boss.test.ts`
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/worker test pdf report-pdf report-sweep`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - The template uses inline CSS: tokens copied as plain values from `apps/web/src/styles/tokens.css`, with a comment naming the source.
  - Layout:
    - A4
    - section headings in Oswald (Arabic: IBM Plex Sans Arabic)
    - tables with `thead { display: table-header-group }`
    - rows `break-inside: avoid`
  - Re-run Task 7's in-image check with the real 30-program Arabic fixture, and record the peak memory.
- [ ] **Step 4:** Run the tests again. Expected: PASS. Save one en and one ar sample PDF of the seed to the task's report folder, not the repo, for the reviewer.
- [ ] **Step 5: Commit.** `feat(worker): metrics and statement PDFs, idempotent job and sweeper`.

### Task 10: Web export dialog and statement PDF button

**Files:**
- Create:
  - `apps/web/src/features/dashboard/ExportDialog.tsx`
  - `apps/web/src/features/dashboard/use-export.ts`, `use-export.test.ts`
- Modify:
  - `Dashboard.tsx`: the "Export PDF" button, only with `export` in at least one chosen country
  - `apps/web/src/features/ledger/LedgerPerson.tsx`: "Download PDF" next to the CSV
  - the en and ar files
  - `apps/web/e2e/dashboard.spec.ts`, `ledger.spec.ts`
  - the visual spec

**Interfaces:**
- `useExport()`: `{ start(req): Promise<void>; state: 'idle'|'working'|'ready'|'failed'|'slow'; error?: ApiError; download(): Promise<void> }`.
  - `start` creates one `Idempotency-Key` per submit and reuses it if the request is retried after a network error.
  - It sends `snapshotVersions` from the page's response only when the dialog's countries and period equal the page's, and always sends `displayTimeZone` from `Intl.DateTimeFormat().resolvedOptions().timeZone`.
  - It polls `GET /api/reports/exports/:id` every 2 s for at most 3 min.
  - On `done`, `download()` gets the URL and sets `window.location.href` to it.

- [ ] **Step 1: Write failing tests.** `dashboard.spec.ts` (mocked):
  - The dialog matches the mockup: Period pills, Countries pills preset to the page's countries, the four "Include" checkboxes, "Download PDF", and the audit note.
  - With no country or no section, the button is disabled and says why (mockup's disabled style plus `exports.pickOne` hint).
  - A double click sends one request (one key).
  - With unchanged selection the request carries the page's `snapshotVersions`; after changing a country it carries none.
  - queued → running → done shows "<fileName> is ready · Egypt, Gaza", the as-of time, and a Download link.
  - queued → running → queued → running → done (a released retry) keeps showing "working" and ends ready.
  - `failed` with `pdf_failed`, `country_locked` or `permission_revoked` shows `errors.<code>` with its params.
  - 409 `snapshot_stale` reloads the dashboard data and shows `errors.snapshot_stale`.
  - 429 shows `errors.export_limit` with the max.
  - 423 shows `errors.country_locked` with the country name.
  - After 3 min (fake timers) it shows the "Still working…" text and stops polling.
  - "Your recent exports" loads when the dialog opens (not on page load) and lists the last 10 with Download for `done` ones.
  - The dialog is keyboard accessible: focus is trapped, Escape closes, and focus returns to the button.

  `ledger.spec.ts`: "Download PDF" requests a `statement` export with the UI language and downloads it when ready.

  Visual spec of the open dialog, en and ar, 1440 and 360.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Reuse the existing dialog component and pill classes.
- [ ] **Step 4:** Run the tests again. Expected: PASS. Visual check: 0 differing. Bundle check passes.
- [ ] **Step 5: Commit.** `feat(web): export metrics and statements as PDF`.

### Task 11: Journey test, performance check, migration check, staging smoke script, runbook, roadmap

**Files:**
- Create:
  - `apps/api/src/modules/reporting/journey.e2e.test.ts`
  - `db/reporting.perf.test.ts` (skipped unless `BMS_PERF=1`)
  - `scripts/staging-smoke-4a.ts`
  - `docs/runbooks/phase-4a-dashboard-exports.md`
- Modify:
  - `docs/plans/2026-12-08-bms-implementation-roadmap.md`

**Interfaces:**
- Consumes everything above.

- [ ] **Step 1: Write the journey test** with a real database, worker functions called directly, and a fake S3:
  1. Log assistance, including a pending-rate event and a reversal of an event from the previous month.
  2. Close a distribution, which marks dirty and enqueues a refresh.
  3. Run the refresh.
  4. `GET /api/dashboard`: the figures match the seeded events, including gross, reversed, net and `reversalEvents`.
  5. Request an export with the page's snapshot versions.
  6. Run the PDF job: `done`.
  7. Download URL issued.
  8. The audit log has `export_requested` and `export_downloaded`.
  9. Confirm a rate and run the pending-rate sweep: it marks dirty and enqueues a refresh. Run the refresh: the dashboard's USD changes, and the frozen export's `report_data` does not.
  10. Lock the country; the next export is 423 and the earlier export's download is 423.

  `reporting.perf.test.ts`: seed 50,000 events, 5,000 households and 3 countries in the test database. `report_figures_internal` for `year` must take under 2 s per country, and one full refresh under 10 s. Record the times in the task report.

  `staging-smoke-4a.ts` (refuses any host but `app.thirdpillar.us`, reads the session cookie from the file named by `BMS_SESSION_FILE`, prints no cookie values):
  - `GET /api/dashboard` for the user's countries
  - request a `month` export in `en` with the returned snapshot versions and a new `Idempotency-Key`
  - poll until `done`, within 3 min
  - get the download URL
  - fetch it, and check the body starts with `%PDF-`
- [ ] **Step 2:** Run the journey test and the performance test. Expected: PASS. Run the whole suite: API e2e, worker, web unit, Playwright non-visual, visual. Expected: all green.
- [ ] **Step 3: Migration conflict check.** List Phase 3c's migration files (Task 0). Confirm this branch's 0044 does not share a file name, a table or a function name with them, and that all migrations apply from an empty database in order. Record the result, and the renumbering 3c needs, in the 3c ledger.
- [ ] **Step 4: Runbook.**
  - Before deploying:
    - the user runs `aws sso login`, then `cdk diff` for staging (expect only the lifecycle rule)
    - `cdk deploy` with approval
    - the image size, the measured peak memory of one Arabic PDF, and the memory notes
    - the §2 upgrade trigger (memory above 80% or an OOM kill: move to t4g.medium, about +$12 a month)
    - if Task 7 could not run the arm64 image check locally: the arm64 check on staging, with approval, before the first real export
  - After deploying:
    - run the smoke script
    - check `docker stats` for the worker during one PDF
    - check `report_refresh_state` (last finished within 15 min, no `last_error`)
  - Operations:
    - log queries for call 21's lines; optional alarms (new AWS resources, need approval)
    - what to do when the stale banner shows, an export stays queued, or the sweeper fails jobs
    - the accepted 60 s window of an issued download link (call 11)
    - a change to `packages/shared/src/permissions.ts` needs a migration that updates `app.role_permissions` and `app.locked_permissions` (the drift test enforces it)
  - **Rollback:**
    - Redeploy the previous image tags for the api, worker and web. The web's `/` falls back to the old Home.
    - Migration 0044 is additive. Its tables and functions stay and are harmless; no down migration is run.
    - The lifecycle rule stays; it only touches `exports/`.
    - Pending `reporting.*` jobs are left to expire; the previous worker does not subscribe to those queues.
    - Restore `mem_limit` and `shm_size` only if memory is needed back.
  - Roadmap: the 4a row reads "Built on branch `feat/phase-4a-dashboard-exports`; not merged or deployed". Add the Phase 5 note from Task 0 about historical household status.
- [ ] **Step 5:** Commit. `test(e2e): Phase 4a journey, performance, smoke script and runbook`.

---

## Revision 2 fact-check fixes (C1–C11)

| # | Finding | Where fixed |
|---|---|---|
| C1 | A rethrown error left the row `running` with a fresh heartbeat, so pg-boss's retry could not claim it and the export stuck until the sweeper | `report_export_release` (call 16), Task 2 test, Task 9 step 8 and test |
| C2 | The sweeper could not tell whether a queued export still had a job | `job_id` column, `report_export_set_job`, `boss.getJobById` (call 16, Tasks 8 and 9) |
| C3 | Pending events get their USD in the worker's sweep, not the API; a reversal of a pending event also sets a rate | Call 3 triggers, Task 3 |
| C4 | No SQL permission helper exists; permissions live in TypeScript | Call 1b, `app.role_permissions`, `app.locked_permissions`, drift and cross-check tests in Task 2 |
| C5 | `@Idempotent()` already exists, with per-user replay and a 422 on a different body | Call 11, Task 8; the per-table key and `idempotency_conflict` are dropped |
| C6 | `event_date` is a date, so the "00:30" case tested nothing; `created_at` and `decided_at` comparisons had no local-date conversion | Global Constraints (Time zones), call 4.2, Review Focus 1, Task 2 seed |
| C7 | The image already runs as `USER node` | Call 17, Task 7 |
| C8 | `attach_audit` already takes sensitive columns | Call 12, Task 2 |
| C9 | `Intl.supportedValuesOf` can reject legacy zone names browsers send | `isValidTimeZone`, `time_zone_invalid` (call 13, Tasks 1 and 8) |
| C10 | `job.retryCount` needs `includeMetadata: true` | Call 16, Task 9 |
| C11 | An arm64 build may not run on this Windows machine | Task 0 finding 7, Task 7 fallback, runbook |
