# BMS Phase 4a: Dashboard and PDF Exports Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Home page becomes the mockup's dashboard. It shows key figures, applications and decision times, people served, assistance by program and country, partners, and what needs attention, for the chosen period and countries. Staff with the `export` permission download it as a PDF in English or Arabic, and Finance downloads a ledger statement as a PDF next to the existing CSV.

**Architecture:** A new API module, **reporting**, which owns two tables:
- `report_snapshots` holds per country and per standard period the figures as JSON, refreshed every 15 minutes and when a distribution closes.
- `report_exports` holds the PDF jobs.

One SQL function, `app.report_figures(country, from, to)`, is the single definition of every number. The worker's refresh job stores its result for the standard periods, and the API calls it live for a custom range. Figures are additive across countries: sums and counts, never averages or percentages. A shared `combineFigures` adds the countries a user picked, so "All countries" needs no extra query.

PDFs follow the spec: headless Chromium in the worker, one job at a time. The worker renders a server-side HTML template with the app's own fonts and prints it to `exports/<id>.pdf` in the files bucket. The browser downloads it through a short-lived presigned URL.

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

**Out of scope here:** the dashboard's "Outside aid reported" block and the "By tag" breakdown (Phase 5: outside aid and the tags editor); the attention rows "Program suggestions" and "Possible same home" (Phase 5); "Call needed – messages off" (4c); list exports such as a beneficiaries CSV (not in the mockup). Sign sheets and cards stay as the browser's print (3b call 18).

## Global Constraints
- **Earlier constraints still apply.** Every Phase 1 to 3b global constraint still applies:
  - RLS form `country_id = ANY ((SELECT app.staff_country_ids()))`
  - `attach_audit`
  - `@Permission` on every route
  - en and ar keys for every string
  - logical CSS
  - `ar-u-nu-latn`
  - bundle budget: the starting bundle stays under 200 KB compressed
  - at most 2 API calls per screen
  - UTC `timestamptz`
  - amounts as strings through `Money`
- **Every screen matches its mockup** (`Main.dc.html`) in en LTR and ar RTL at 1440 and 360 px, with a visual spec using `forEachLook`. Anything the mockup does not show is listed in Calls as a mockup gap and reuses existing classes and tokens only.
- **Every refusal says why and what or who is needed**, in the user's language. The body is `{ error, message, params }`, and the web shows `errors.<code>`. Task 1 adds a test that every code in `reporting.errors.ts` has an en and an ar key with all its params.
- **Neutral wording** for beneficiaries in copy and in PDFs.
- **Reports show totals only, never names or personal details** (the mockup's text). The metrics PDF and `report_snapshots` hold no names, ids of persons or households, phone numbers or medical data. Medical tables are never read by `app.report_figures`.
- **Counts show an "as of" time** on screen and in the PDF.
- **Pending-rate events are excluded from USD totals and counted:** "N events pending a rate, not included in USD totals" (§5).
- **Every export is recorded in the audit log:** the request, and each download.
- **A locked country blocks exports** (§9).
- **PDF jobs run one at a time.** Chromium is started per job and always closed in `finally`.
- **Migrations continue at `db/migrations/0044_*.sql`,** append-only, each with a test in `db/`. Phase 3c (paused, unmerged) also used 0044 to 0046 and renumbers its files when it resumes. The note is in the 3c ledger.
- **Test data only on staging.** No migration or seed inserts sample families or events.
- **No merge, push, deploy or `cdk deploy`** without the user's approval. `cdk diff` needs the user's `aws sso login`.

## Calls made in this plan (overturn any)

### Data and periods

1. **One definition of every number:** `app.report_figures(p_country uuid, p_from date, p_to date) returns jsonb`.
   - It is `security definer` with `search_path = pg_catalog`, and executable by `app_api` and `app_worker`. The caller checks access: the API by `@Permission('dashboard','country')` for every country asked.
   - The spec's "daily summary tables" become **period snapshots** (`report_snapshots`), because distinct counts (people, families, staff) cannot be added up from daily rows.
   - Cost if wrong: if a custom range becomes slow, add per-day fact tables behind the same function.
2. **Standard periods**, computed in each country's own time zone (`countries.time_zone`):
   - `month`: the 1st of this month to today
   - `d30`: today minus 29 days to today
   - `quarter`: the first day of this quarter to today
   - `year`: 1 January to today

   **Custom range:** `from` and `to` dates, `from <= to`, at most 366 days, `to` not in the future. It is computed live on request, and the API then reports `asOf` as now. A refusal is 422 `period_invalid` with `{maxDays: 366}`.
3. **Refresh:** worker queue `reporting.refresh`.
   - Cron `*/15 * * * *` UTC, `singletonKey: 'all'`.
   - The API also sends a job inside the distribution close transaction (`DistributionsService.close`) with `singletonKey: 'all'`, so a burst of closes runs one refresh.
   - Each run replaces, per country, the four standard-period rows in one transaction and sets `as_of = now()`.
   - Full recompute: the volume is thousands of events.
   - Upgrade trigger: if one run takes more than 10 s, move to incremental days.
4. **Figures** (JSON keys fixed in `DashboardFiguresSchema`, Task 1). Every count is an integer and every money value a string of minor units.
   - **People and families: point in time at refresh.** `households.status in ('active','active_imported')`, persons not `deceased`.
     - `activeAdults` is age >= 18 on `p_to`.
     - `newAdults` is adults whose household `approved_at` (or `created_at` for `active_imported`) falls in the period.
     - `dependents` is age < 18.
     - `activeFamilies`.
     - A person with no `dob` counts as an adult, and is counted in `ageUnknown`.
   - **Assistance:** `assistance_events` with `event_date` in the period.
     - `usdMinor` is the sum of `usd_amount_minor` over all rows with a rate, including negative reversal rows, so a reversal nets out in the period it is recorded.
     - `events` is rows with `reverses_event_id is null and status = 'recorded'`.
     - `staff` is distinct `created_by` of those rows.
     - `pendingRateEvents` is rows with `flag_pending_rate`.
     - `byProgram`: `{programId, nameEn, nameAr, usdMinor, events}`.
     - `byCurrency`: `{currency, amountMinor}` local totals.
     - `programs`: distinct programs with an event.
     - `people`: distinct `person_id` aided.
   - **Applications:** review items of kind `application`.
     - `received` is created in the period.
     - `approved`, `waitingList` and `denied` are decided in the period, by `decision->>'decision'` in `approve | waiting_list | deny`. Auto-settled items (a `decision` with no such key) are not counted.
     - `pending` is open now.
     - `daysSum{Approved,WaitingList,Denied}` is the sum of `extract(epoch from decided_at - created_at)/86400`, rounded to 0.1 day. The averages are computed in the web as `daysSum / n`, and show "—" when n = 0.
   - **People served:** all non-deceased members of households with at least one counted event in the period.
     - `servedPeople` and `servedFamilies`.
     - `gender {female, male, unknown}`.
     - `age {a0_5, a6_12, a13_17, a18_35, a36_59, a60, unknown}` on `p_to`.
   - **Partners:** all time, this country's allocations (latest `run_no` per distribution), one row per partner.
     - `{partnerId, name, country, programs, distributions, families, people, usdMinor}`.
     - `programs` counts `program_partners` links (organization-wide).
     - Partner names are organization names, not personal data.
   - **Attention: point in time.**
     - `openReview {application, missing_documents, safeguarding_visit, zakat_review}`
     - `assistanceNeedsReview`: unresolved `flag_needs_review`
     - `duplicates`: unresolved `flag_duplicate`
     - `pendingRateEvents`
     - `reversalRequests`: pending
     - `distributionsWithoutSheet`: `closed_without_sheet` with no sheet attached
5. **One period control.**
   - The header "Period" select holds the state: This month, Last 30 days, This quarter, This year, Custom range…. The mockup's header list has no "30 days". Adding it there is a mockup gap.
   - The Applications card keeps the mockup's pill row (This month / 30 days / Quarter / Year) bound to the same state. When Custom is chosen, no pill is pressed and the card shows the range text.
   - People served "uses the same period as Applications", as in the mockup. Every section follows the one period except Partners (all time, as in the mockup).
6. **Country picker:** "All countries" plus each country the user holds `dashboard` in (header select, as in the mockup). A user with one country sees no select, only the name.
7. **KPI card 2 sub-line** reads "in {n} families" instead of "N sponsored orphans", until tags exist (Phase 5). Mockup gap.
8. **Not rendered until their phase:** By tag, Outside aid reported, and the attention rows Program suggestions, Possible same home, Call needed – messages off, and Family member application needed.
   - The attention panel shows the rows of call 4, each linking to Needs review (`/review?kind=…`) or to the distributions list filtered to "closed without sheet".
   - The panel's total is the sum of its rows.
9. **Rows with names are live and permission-gated.** "Recent assistance events" (last 10, needs `records`) and "Pending Application Review" (oldest 4 open, needs `approve_applications`) come from one second call, `GET /api/dashboard/recent`. A user without the permission does not see the block and the call is not made. An application is "late" (red chip) after 7 days waiting.

### Exports

10. **Export flow.**
    - `POST /api/reports/exports` returns 202 `{id}`.
    - `GET /api/reports/exports/:id` returns the status: `queued | running | done | failed`, with `error` on failure.
    - `GET /api/reports/exports/:id/download` returns `{url}`, a presigned GET valid for 60 s with `Content-Disposition: attachment; filename=…`.
    - Only the requester can read their export (RLS on `requested_by = app.user_id`).
    - Files expire after 7 days: S3 lifecycle on prefix `exports/`, and noncurrent versions after 1 day. A download after that is 410 `export_expired`.
    - The web polls every 2 s while queued or running, for at most 3 minutes, then shows "Still working; it will appear under Exports".
    - **Mockup gap:** a small "Your recent exports" list (last 10) in the dialog.
11. **Kinds and permissions.**
    - **`dashboard`** needs `export` in every chosen country. Its params:
      - `countryIds` (1..n)
      - period (call 2)
      - `sections`: subset of `key_figures, applications, people_served, assistance`, at least one, the mockup's four checkboxes
      - `lang: 'en'|'ar'`
    - **`statement`** needs any ledger permission in the person's country, like the CSV. Its params are `{personId, lang}`.
    - A locked country refuses with 423 `country_locked` `{countryName}`, for every kind.
12. **Threshold alert (§9):** when a user's 21st export in a rolling 24 h is requested, every active System Admin gets an in-app notification and a staff email.
    - A new `staff_notifications.kind = 'export_threshold'`, payload `{userId, count}`.
    - A new staff email template `export_threshold` in en and ar, with the staff member's name and the count, and no beneficiary data.
    - The export itself still runs.
13. **PDF engine.**
    - `playwright-core` `chromium.launch({ executablePath: process.env.PDF_CHROMIUM_PATH })`. The path is unset in tests, so Playwright's installed Chromium is used. The image sets `/usr/bin/chromium`.
    - `page.setContent(html, { waitUntil: 'load' })`, then `page.pdf({ format: 'A4', printBackground: true, margin 12 mm })`.
    - 60 s timeout per job, then the browser closes in `finally`.
    - Queue `reporting.pdf`: `localConcurrency: 1`, `retryLimit: 2`, `retryDelay: 30`, `expireInSeconds: 180`. After the last failure the row is `failed`, with `error = 'pdf_failed'`, and the web shows `errors.pdf_failed`.
    - Worker `mem_limit` 512m → 768m. The instance stays a t4g.small, and the §2 upgrade trigger is restated in the runbook.
14. **Fonts:** the worker ships copies of the web's woff2 files in `apps/worker/assets/fonts/`, embedded as data URLs in the template's `@font-face`:
    - IBM Plex Sans Arabic 400 and 700
    - Source Sans 3 400 and 700
    - Oswald 600
    - League Spartan 700

    A test checks they are byte-identical to `apps/web/public/fonts/`.
15. **PDF content.**
    - **Metrics PDF:** in the chosen `lang` (`dir="rtl"` for ar).
      - Header: logo, "Third Pillar", title "Metrics report", period text, countries, "As of {time}" in the user's language.
      - Then the chosen sections as tables and horizontal bars drawn with CSS widths, no chart library.
      - The pending-rate note.
      - The footer line "Reports show totals only, never names or personal details." and page numbers.
      - File name `Third-Pillar-metrics-<Mon>-<YYYY>.pdf`, `-last-30-days`, `-Q<n>-<YYYY>`, `-<YYYY>` or `-<from>-to-<to>`, as in the mockup.
    - **Statement PDF:** the CSV's columns and rows, with header family ref and person name, and file name `statement-<ref>.pdf`.
16. **Audit:** each export writes a business audit entry:
    - `export_requested`: kind, countries, period, sections, no names
    - `export_downloaded`: once per download link given

## Review Focus
1. **A period with reversals, pending-rate events and an event at 00:30 on the 1st in Cairo time.** The reversed aid nets to zero. Pending-rate events are excluded from USD and counted. The 00:30 event falls in the new month. Test in Task 2.
2. **A user with one country asks for "All countries", a custom range or an export naming another country.** They get only their countries' snapshots; naming another country is 403 with `needsPermission`; partners rows come only from their countries' allocations. Tests in Tasks 4 and 8.
3. **A new country with no data.** The dashboard shows zeros and "—" for average days (never `NaN`, `Infinity` or a 0-width crash), and the PDF renders the same. Tests in Tasks 2, 5 and 9.
4. **An Arabic PDF with a 60-character program name and 30 programs.** Arabic font embedded (not a fallback box), RTL order, Latin digits, long names wrap, no clipped cells, and bars stay inside their track. Test in Task 9.
5. **Chromium crashes or the worker is down.** The export ends `failed` with a clear message after retries, and never stays `running` (the job expires after 180 s and the row is failed by the expiry handler). The web stops polling and says why. Tests in Tasks 7 and 10.

---

### Task 1: Phase 4a contracts (schemas, period helpers, errors, OpenAPI stubs)

**Files:**
- Create:
  - `packages/shared/src/schemas/reporting.ts`
  - `packages/shared/src/reporting.ts` (period helpers, `combineFigures`, `exportFileName`)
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
- **Produces queue names:**
  - `REPORT_REFRESH_QUEUE = 'reporting.refresh'`
  - `REPORT_PDF_QUEUE = 'reporting.pdf'`
- **Schemas:**
  - `PeriodSchema`: `{ kind: 'month'|'d30'|'quarter'|'year' } | { kind: 'custom', from: isoDate, to: isoDate }`, with the refinement `from <= to`, span ≤ 366 days.
  - `DashboardQuerySchema`: `{ countryIds: uuid[] (1..20), period }`.
  - `DashboardFiguresSchema`: the keys of call 4, exactly, with every money value a string of minor units.
  - `DashboardResponseSchema`: `{ countries: { countryId, code, currency, from, to, asOf, figures }[] }`.
  - `RecentSchema`: `{ events?: { date, name, program, countryCode, amount: MoneySchema, usd?: string, by }[], pendingApplications?: { reviewItemId, name, source, people, assignedTo?, waitingDays }[] }`.
  - `CreateExportSchema`: discriminated on `kind`, with the params of call 11.
  - `ExportSchema`: `{ id, kind, status, fileName, createdAt, finishedAt?, error? }`.
- **`reporting.ts`:**
  - `periodRange(period: Period, today: string /* YYYY-MM-DD in the country's zone */): { from: string; to: string }`
  - `todayIn(timeZone: string, now: Date): string`
  - `combineFigures(list: DashboardFigures[]): DashboardFigures`: sums every count and money string, merges `byProgram` by `programId` and `byCurrency` by currency, and keeps partner rows per `partnerId` with summed values.
  - `averageDays(sum: number, n: number): number | null`
  - `exportFileName(kind, params, today): string` (call 15)
- **`REPORTING_ERRORS`:**

  | Code | Status | Params |
  |---|---|---|
  | `period_invalid` | 422 | `maxDays` |
  | `country_locked` | 423 | `countryName` |
  | `export_not_found` | 404 | none |
  | `export_not_ready` | 409 | `status` |
  | `export_expired` | 410 | `days` |
  | `pdf_failed` | 500 | none |
  | `sections_required` | 422 | none |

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

  `todayIn('Africa/Cairo', new Date('2026-10-31T22:30:00Z'))` → `'2026-11-01'`.

  `PeriodSchema`:
  - rejects `custom` with 367 days and with `from > to`
  - rejects a future `to` when parsed with the `today` context; `refinePeriod(today)` exposes this

  `combineFigures`:
  - two countries with `usdMinor` `'1000'` and `'2550'` give `'3550'`
  - `byProgram` merges the same `programId`
  - the empty list gives all zeros

  `averageDays(0,0)` → `null`; `averageDays(19.2, 3)` → `6.4`.

  `exportFileName`:
  - `('dashboard', {period:{kind:'month'}}, '2026-11-19')` → `'Third-Pillar-metrics-Nov-2026.pdf'`
  - `d30` → `'Third-Pillar-metrics-last-30-days.pdf'`
  - `quarter` → `'Third-Pillar-metrics-Q4-2026.pdf'`
  - `year` → `'Third-Pillar-metrics-2026.pdf'`

  `errors.i18n.test.ts`: every code has en and ar with each param.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/shared test` and `--filter @bms/api test errors.i18n`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement the schemas, helpers, errors and stubs.
  - Add i18n keys under `dashboard.*`, `exports.*` and `errors.*`. The en copy is the mockup's text verbatim; the ar copy follows it.
  - Register the stubs.
  - Regenerate the OpenAPI and the web API types (`npx -y pnpm@9 --filter @bms/api openapi` and the web's generate script, as in 3b Task 1).
- [ ] **Step 4:** Run the tests again. Expected: PASS. Run `npx -y pnpm@9 -r typecheck`. Expected: 0 errors.
- [ ] **Step 5: Commit.** `feat(shared): Phase 4a reporting contracts`.

### Task 2: Migration 0044 (reporting tables and `app.report_figures`)

**Files:**
- Create:
  - `db/migrations/0044_reporting.sql`
  - `db/reporting.test.ts`

**Interfaces:**
- **`report_snapshots`:**
  - Columns: `country_id uuid not null references countries`, `period_kind text check in ('month','d30','quarter','year')`, `period_from date`, `period_to date`, `figures jsonb not null`, `as_of timestamptz not null`, `primary key (country_id, period_kind)`.
  - RLS select for `app_api` by `country_id = ANY ((SELECT app.staff_country_ids()))`.
  - Writes only through `app.report_refresh`. Not audited, because it is a derived cache; the migration comment says so.
- **`report_exports`:**
  - Columns: `id uuid pk`, `kind`, `country_ids uuid[] not null`, `params jsonb not null`, `lang text check in ('en','ar')`, `status text default 'queued'`, `file_name text not null`, `s3_key text`, `size_bytes int`, `error text`, `requested_by uuid not null default app.setting_uuid('app.user_id') references users`, `created_at`, `started_at`, `finished_at`.
  - Index `(requested_by, created_at desc)`.
  - RLS for `app_api`: `requested_by = app.setting_uuid('app.user_id')` for select and insert. There is no update or delete policy for `app_api`. `app_worker` updates status through `app.report_export_set_status(id, status, s3_key, size, error)` (definer).
  - Audited with `attach_audit`.
- **Functions:**
  - `app.report_figures(p_country uuid, p_from date, p_to date) returns jsonb`. Definer, `stable`, `search_path = pg_catalog`, fully qualified names. Grant execute to `app_api` and `app_worker`. The keys are those of call 4.
  - `app.report_refresh(p_country uuid, p_today date) returns void`. Definer: upserts the four standard rows using the same period rules as `periodRange` (written in SQL, cross-checked by the test). Grant execute to `app_worker` only.
  - `app.report_export_set_status(...)`. Grant execute to `app_worker` only. Allowed moves: `queued→running`, `running→done|failed`, `queued→failed`.
- `staff_notifications.kind` check gains `'export_threshold'`.

- [ ] **Step 1: Write failing tests** against a real PostgreSQL (Testcontainers, `@bms/test-db`).
  - **Seed** one country `Africa/Cairo` / EGP:
    - two active households (5 and 3 people, one person without dob)
    - one `denied` household
    - events:
      - 100.00 USD on `2026-11-01`
      - EGP 500.00 with rate
      - EGP 200.00 `flag_pending_rate`
      - a reversed 50.00 USD event plus its −50.00 reversal on `2026-11-05`
      - an event dated `2026-10-31`
    - review items:
      - an application created 2026-11-02 and approved 2026-11-08 (6.0 days)
      - one denied same day (0.0)
      - one open
      - one auto-superseded zakat item
  - **Assert** `app.report_figures(c, '2026-11-01', '2026-11-19')`:
    - `assistance.usdMinor` = 10000 + the EGP 500 at its rate (the reversal pair nets 0)
    - `events = 2`, `pendingRateEvents = 1`
    - the October event is excluded
    - `applications.received = 3`, `approved = 1`, `denied = 1`, `pending = 1`, `daysSumApproved = 6.0`
    - `servedFamilies = 2`, `servedPeople = 8`, `age.unknown = 1`
    - no key anywhere in the JSON contains a name, `ref_code`, phone or person id: walk the JSON and assert the values are numbers, numeric strings, program, partner or currency fields only
  - **Empty country:** every count is 0 and `daysSum*` is 0.
  - **`report_refresh`:**
    - writes 4 rows
    - a second run replaces them (still 4) with a newer `as_of`
    - `period_from` for `month` on `2026-11-19` = `2026-11-01`
  - **RLS:**
    - a Gaza-only staff session sees no Egypt snapshot
    - `report_exports` rows of another user are invisible
    - `app_api` cannot update `report_exports` or execute `report_refresh`
  - **`report_export_set_status`:** refuses `done → running`.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/db exec vitest run reporting.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Use `distinct on` and CTEs; read every source table with explicit `country_id = p_country` filters.
- [ ] **Step 4:** Run the test again. Expected: PASS. `EXPLAIN` of `report_figures` on the seed shows index use on `assistance_events (country_id, …)`. If no index starts with `country_id, event_date`, add `create index … on assistance_events (country_id, event_date)` in this migration.
- [ ] **Step 5: Commit.** `feat(db): reporting snapshots, exports and report_figures`.

### Task 3: Worker refresh job and refresh on distribution close

**Files:**
- Create:
  - `apps/worker/src/jobs/report-refresh.ts`
  - `apps/worker/src/jobs/report-refresh.test.ts`
- Modify:
  - `apps/worker/src/boss.ts`
  - `apps/api/src/modules/distributions/distributions.service.ts` (close)
  - `apps/api/src/modules/distributions/close.e2e.test.ts`

**Interfaces:**
- Consumes `app.report_refresh` (Task 2) and `REPORT_REFRESH_QUEUE` (Task 1).
- Produces `runReportRefresh(db: Kysely<DB>, now: Date): Promise<{ countries: number; ms: number }>`. For each country, it calls `app.report_refresh(id, todayIn(tz, now))` in its own transaction. It logs `{ms}` and warns when `ms > 10000` (call 3).

- [ ] **Step 1: Write failing tests.**
  - `runReportRefresh` with two countries writes 8 snapshot rows.
  - With `now = 2026-10-31T22:30Z`, Cairo's `month` row starts `2026-11-01`.
  - The queue is created with `singletonKey` and the schedule is `*/15 * * * *`. Extend `boss.test.ts` the way existing schedules are asserted.
  - `close.e2e`: closing a distribution sends exactly one `reporting.refresh` job in the same transaction. If the close rolls back, there is no job.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/worker test report-refresh` and the close e2e. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Queue options: `retryLimit: 2`, `expireInSeconds: 300`, `deleteAfterSeconds: JOB_RETENTION_SECONDS`.
  - In the API, inject `PG_BOSS` into the close path and use `boss.send(REPORT_REFRESH_QUEUE, {}, { db: kyselyBossDb(tx), singletonKey: 'all' })`, as `NotifyService` does.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(worker): refresh dashboard snapshots every 15 minutes and on close`.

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
  - Permission: `@Permission('dashboard','country')`, checked for **every** id in `countryIds`. A missing one is 403 with `needsPermission: 'dashboard'` and `countryName`.
  - Returns `DashboardResponseSchema`.
  - Standard periods read `report_snapshots`. A country with no snapshot yet is computed live once through `report_figures` and returned with `asOf = now`.
  - `custom` calls `app.report_figures` per country with the country's `periodRange` validation (422 `period_invalid`).
- **`GET /api/dashboard/recent?countryIds=…`:** `@AnyPermission(['records','approve_applications'],'country')`.
  - `events` only if the user holds `records` in that country: last 10 by `created_at` across the chosen countries, with the person's display name, program name, country code, amount, USD and the logger's display name.
  - `pendingApplications` only with `approve_applications`: oldest 4 open, with waiting days.
  - Each list is read through the owning module's exported service (families: `ReviewService.listOpenApplications(ctx, countryIds, limit)`; money: `AssistanceService.recent(ctx, countryIds, limit)`) to keep module boundaries. Add those two methods, with tests in the owning module's e2e file.

- [ ] **Step 1: Write failing e2e tests.**
  - A Country Manager of Egypt asking for Egypt + Gaza gets 403 naming Gaza.
  - Egypt only with `month` returns one country, with `asOf` equal to the snapshot's.
  - `custom` with 400 days → 422 `period_invalid`, `{maxDays: 366}`.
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
  - `KeyFigures.tsx`, `Applications.tsx`
  - `apps/web/e2e/dashboard.spec.ts`, `apps/web/e2e/dashboard-fixtures.ts`
  - `apps/web/e2e/visual/dashboard.spec.ts`
- Modify:
  - `apps/web/src/app/routes.tsx`: `/` renders the lazy `Dashboard` for holders of `dashboard`, and the old `Home` header for others
  - `packages/shared/src/i18n/en.json`, `ar.json`

**Interfaces:**
- Consumes the Task 4 API and `combineFigures` and `averageDays` (Task 1).
- Produces:
  - `usePeriod()`: state `{period, setPeriod}`, kept in the URL query (`?period=month` or `?from=&to=`), so a reload keeps it.
  - `DashboardView(props: { data: DashboardResponse; period; countries })`, reused in Task 6.

- [ ] **Step 1: Write failing tests.**
  - `dashboard-model.test.ts`:
    - the percent text "46% of decisions" uses `approved / (approved + waitingList + denied)`
    - with 0 decisions it shows "—"
    - the "as of" text uses the **oldest** `asOf` of the chosen countries
    - the USD card shows "≈ $86,420" from `'8642000'`
  - `dashboard.spec.ts` (mocked API as in 3b fixtures):
    - choosing "This quarter" in the header presses the "Quarter" pill
    - pressing "30 days" changes the header select
    - "Custom range…" opens from and to date inputs, and an invalid range shows `errors.period_invalid`
    - a one-country user sees no select
    - one API call for figures, plus at most one for recent rows
  - The visual spec with `forEachLook`, compared with `Main.dc.html`'s header, KPI row and Applications card.
- [ ] **Step 2:** Run the web unit tests and `npx -y pnpm@9 exec playwright test dashboard`. Expected: FAIL.
- [ ] **Step 3:** Implement with the styling plan's tokens and classes.
  - Cards follow the mockup's colours through existing tokens: navy for Received, the blue, amber, red and grey tints for the other outcomes.
  - Averages are shown as "{n} days" with one decimal, and "—" when null.
  - The pending-rate note sits under the Assistance KPI when the count > 0.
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
  - Gender and age bars: widths are relative to the largest band and never exceed 100%. "· 52%" is computed from `servedPeople`, and shows "· —" when 0.
  - Assistance by program: sorted by `usdMinor` descending, with bar widths relative to the first.
  - By country: each line shows local totals per currency "EGP 1,096,425 (≈ $22,150)".
  - Partners table:
    - all-time rows summed across the chosen countries
    - a partner with zeros still listed, as in the mockup
    - "Manage partners ›" only for holders of `partners`
  - Attention:
    - the total "N items waiting" equals the sum of the rows
    - each row links to `/review?kind=<kind>` or `/distributions?filter=without_sheet`
    - rows with 0 are hidden
    - "Open review queue" links to `/review`
  - Recent events and Pending Application Review show only with the permissions of call 9. "Waiting 8 days" gets the late chip, "Waiting 3 days" does not.
  - Empty data shows zeros, no `NaN`.
  - Visual spec for the full page at 1440 and 360, en and ar.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. If the review screen does not yet accept a `kind` filter from the query string, add it, with its test in `review.spec.ts`.
- [ ] **Step 4:** Run the tests again. Expected: PASS. Visual check: 0 differing.
- [ ] **Step 5: Commit.** `feat(web): dashboard people served, assistance, partners and attention`.

### Task 7: PDF engine in the worker (Chromium, fonts, image, memory, bucket access)

**Files:**
- Create:
  - `apps/worker/src/pdf/render-pdf.ts`, `render-pdf.test.ts`
  - `apps/worker/src/pdf/fonts.ts`, `fonts.test.ts`
  - `apps/worker/assets/fonts/*.woff2`: copies of the 6 files of call 14
- Modify:
  - `apps/worker/package.json` (`playwright-core`, pinned to the web's Playwright version)
  - `infra/docker/Dockerfile`: worker only, `apt-get install --no-install-recommends chromium` and `ENV PDF_CHROMIUM_PATH=/usr/bin/chromium`, guarded by `if [ "$APP" = worker ]`
  - `infra/compose/docker-compose.yml`: worker `mem_limit: 768m`
  - `infra/scripts/render-env.sh`: `FILES_BUCKET` in `worker.env`
  - `infra/lib/data-stack.ts`: files bucket lifecycle rule
  - `infra/test/*`: assert the rule
  - `apps/worker/src/s3-object-store.ts`: `put(key, body, contentType)` already exists or is added, with a bucket parameter

**Interfaces:**
- `renderPdf(html: string, opts?: { timeoutMs?: number }): Promise<Buffer>`. It launches Chromium, sets the content, prints A4 with `printBackground` and 12 mm margins, and closes the browser in `finally`. The default timeout is 60000.
- `fontFaceCss(): string`: `@font-face` rules with base64 data URLs, read once and cached.
- The files bucket lifecycle rule:
  - `{ prefix: 'exports/', expiration: Duration.days(7), noncurrentVersionExpiration: Duration.days(1) }`

- [ ] **Step 1: Write failing tests.**
  - `renderPdf('<html><body><p>مرحبا Hello 123</p></body></html>')` returns a buffer that starts with `%PDF-`.
  - A second call works after the first, so the browser was closed.
  - A page that never finishes loading rejects after `timeoutMs: 500`, and no Chromium process stays behind: the browser's `process()` has exited.
  - `fonts.test.ts`: each worker font is byte-identical (sha256) to `apps/web/public/fonts/<same name>`.
  - The infra test: the files bucket has the `exports/` rule.
  - A compose test, or a grep step in the infra test: worker `mem_limit` is `768m`.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/worker test pdf` and `--filter @bms/infra test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Build the worker image locally with Podman: `podman build --build-arg APP=worker -f infra/docker/Dockerfile .`.
  - Record the image size before and after in the task report.
  - Run `podman run --rm --entrypoint /usr/bin/chromium <image> --version` to prove Chromium is there.
  - Run `npx -y pnpm@9 --filter @bms/infra exec cdk synth` and revert any change to `infra/cdk.context.json`.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(worker): headless Chromium PDF engine and export storage`.

### Task 8: Export API (request, status, list, download, alerts, lock, audit)

**Files:**
- Create in `apps/api/src/modules/reporting/`:
  - `exports.controller.ts`, `exports.service.ts`
  - `exports.e2e.test.ts`
- Modify:
  - `reporting.stubs.controller.ts` (deleted)
  - `reporting.module.ts`
  - `apps/api/src/modules/notify/` (template `export_threshold`, en and ar, and the notification kind)
  - the en and ar files

**Interfaces:**
- **`POST /api/reports/exports`:**
  - Body: `CreateExportSchema`. Returns 202 `{id}`.
  - Permission:
    - `dashboard` kind: `@Permission('export','country')`, checked for every `countryIds` entry
    - `statement` kind: `@AnyPermission(LEDGER_ANY,'country')` for the person's country, which is read through `MoneyService`/ledger reads
  - In one transaction:
    1. Check `countries.locked_at` for each country: 423 `country_locked`.
    2. Insert `report_exports` with `file_name = exportFileName(…)`. A statement uses the person's household `ref_code` through the families service.
    3. Write the `export_requested` business audit entry.
    4. Count the user's exports in the last 24 h. When it reaches exactly 21, queue the notification and email to every active System Admin (call 12).
    5. Run `boss.send(REPORT_PDF_QUEUE, {exportId}, { db: kyselyBossDb(tx) })`.
- **`GET /api/reports/exports`:** the requester's last 10.
- **`GET /api/reports/exports/:id`:** `ExportSchema`. It is 404 `export_not_found` for another user's export, because RLS hides it.
- **`GET /api/reports/exports/:id/download`:**
  - Not `done`: 409 `export_not_ready` `{status}`.
  - Older than 7 days: 410 `export_expired` `{days: 7}`.
  - Otherwise: `{url}` from `FileStore.presignGet('exports/<id>.pdf', fileName)` and an `export_downloaded` audit entry.
  - Permission: `@Permission('export','country')` for `dashboard` kind, or `LEDGER_ANY` for `statement`, re-checked against the export's countries at download time.

- [ ] **Step 1: Write failing e2e tests.**
  - A Country Manager of Egypt exports Egypt and gets 202, one `reporting.pdf` job and one `export_requested` audit entry with no names.
  - Egypt + Gaza without Gaza is 403 naming Gaza and `needsPermission: 'export'`.
  - View Only (no `export`) gets 403.
  - A locked Egypt gives 423 `country_locked` `{countryName:'Egypt'}`, even for a System Admin.
  - An empty `sections` list gives 422 `sections_required`.
  - Another user's export id gives 404.
  - Download while `queued` gives 409 `export_not_ready` `{status:'queued'}`.
  - Download of a `done` export returns a URL and writes `export_downloaded`.
  - With `created_at` set to 8 days ago, the download is 410.
  - The 21st export in 24 h creates one `export_threshold` notification per active System Admin and queues their staff emails. The 22nd creates none.
  - A statement export by Finance for a person in their country is 202. A Case Worker gets 403.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement and regenerate the OpenAPI and web types.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(api): PDF export requests, downloads and the export alert`.

### Task 9: PDF templates and the worker PDF job

**Files:**
- Create:
  - `apps/worker/src/pdf/metrics-template.ts`, `metrics-template.test.ts`
  - `apps/worker/src/pdf/statement-template.ts`, `statement-template.test.ts`
  - `apps/worker/src/pdf/pdf-strings.ts`: reads `@bms/shared` en and ar JSON under `pdf.*`
  - `apps/worker/src/jobs/report-pdf.ts`, `report-pdf.test.ts`
- Modify:
  - `apps/worker/src/boss.ts`
  - `apps/worker/src/main.ts` (`FILES_BUCKET` required outside test)
  - the en and ar files (`pdf.*`)

**Interfaces:**
- `metricsHtml(input: { lang: 'en'|'ar'; countries: { name: string; currency: string }[]; from: string; to: string; asOf: string; sections: ExportSection[]; figures: DashboardFigures }): string`
- `statementHtml(input: { lang; ref: string; personName: string; rows: StatementRow[] }): string`, where `StatementRow` is the row type the CSV builder already uses. Export it from the ledger reads, or move it to `packages/shared` if the worker cannot import it.
- `runReportPdf(deps: { db; s3; render: typeof renderPdf; now }, exportId: string): Promise<void>`:
  1. `set_status running`.
  2. Load figures: `report_figures` per country, with `combineFigures`. Statement rows come through a new definer `app.ledger_statement_rows(p_person uuid) returns table (...)` with the same columns, in the same order, as the CSV, because `app_worker` has no grant on the ledger tables; it is added as migration `0045_statement_rows.sql`, granted to `app_worker` only, with its test in `db/statement-rows.test.ts`.
  3. Render, then put `exports/<id>.pdf` with `application/pdf`.
  4. `set_status done` with the size.
  5. On the final failure, `set_status failed` with `error 'pdf_failed'`. Also register `boss.onComplete` or an expiry handler, or check `job.retryCount === retryLimit`, so an expired job also fails the row.

- [ ] **Step 1: Write failing tests.**
  - `metricsHtml`:
    - `lang ar` gives `<html lang="ar" dir="rtl">`
    - digits are Latin (`ar-u-nu-latn`)
    - the footer line is present
    - only the chosen sections appear
    - the pending-rate note appears when the count > 0
    - all-zero figures render "—" for averages and no `NaN`
    - a 60-character program name is present and its cell has `overflow-wrap: anywhere`
    - the font CSS is included
    - no person name, ref code or phone appears: render with figures from the Task 2 seed shape and grep
  - `report-pdf.test.ts`, against a real database, a fake S3 and a real `renderPdf`:
    - a queued dashboard export ends `done`, the S3 key is `exports/<id>.pdf`, and the body starts `%PDF-`
    - a render that throws ends `failed` / `pdf_failed` on the last attempt and stays `running` → retry before that
    - **Review Focus 4:** an ar PDF with 30 programs renders to `%PDF-`; the same HTML opened with Playwright at A4 width (794 px) has no element with `scrollWidth > clientWidth`, every bar is no wider than its track, and `document.fonts.check("16px \"IBM Plex Sans Arabic\"")` is true.
- [ ] **Step 2:** Run `npx -y pnpm@9 --filter @bms/worker test pdf report-pdf`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - The template uses inline CSS: tokens copied as plain values from `apps/web/src/styles/tokens.css`, with a comment naming the source.
  - Layout:
    - A4
    - section headings in Oswald (Arabic: IBM Plex Sans Arabic)
    - tables with `thead { display: table-header-group }`
    - rows `break-inside: avoid`
- [ ] **Step 4:** Run the tests again. Expected: PASS. Save one en and one ar sample PDF of the seed to the task's report folder, not the repo, for the reviewer.
- [ ] **Step 5: Commit.** `feat(worker): metrics and statement PDFs`.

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
  - It polls `GET /api/reports/exports/:id` every 2 s for at most 3 min.
  - On `done`, `download()` gets the URL and sets `window.location.href` to it.

- [ ] **Step 1: Write failing tests.** `dashboard.spec.ts` (mocked):
  - The dialog matches the mockup: Period pills, Countries pills preset to the page's countries, the four "Include" checkboxes, "Download PDF", and the audit note.
  - With no country or no section, the button is disabled and says why (mockup's disabled style plus `exports.pickOne` hint).
  - queued → running → done shows "<fileName> is ready · Egypt, Gaza" and a Download link.
  - `failed` shows `errors.pdf_failed`.
  - 423 shows `errors.country_locked` with the country name.
  - After 3 min (fake timers) it shows the "Still working…" text and stops polling.
  - "Your recent exports" lists the last 10 with Download for `done` ones.
  - The dialog is keyboard accessible: focus is trapped, Escape closes, and focus returns to the button.

  `ledger.spec.ts`: "Download PDF" requests a `statement` export with the UI language and downloads it when ready.

  Visual spec of the open dialog, en and ar, 1440 and 360.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Reuse the existing dialog component and pill classes.
- [ ] **Step 4:** Run the tests again. Expected: PASS. Visual check: 0 differing. Bundle check passes.
- [ ] **Step 5: Commit.** `feat(web): export metrics and statements as PDF`.

### Task 11: Journey test, staging smoke script, runbook, roadmap

**Files:**
- Create:
  - `apps/api/src/modules/reporting/journey.e2e.test.ts`
  - `scripts/staging-smoke-4a.ts`
  - `docs/runbooks/phase-4a-dashboard-exports.md`
- Modify:
  - `docs/plans/2026-12-08-bms-implementation-roadmap.md`

**Interfaces:**
- Consumes everything above.

- [ ] **Step 1: Write the journey test** with a real database, worker functions called directly, and a fake S3:
  1. Log assistance, including a pending-rate event and a reversal.
  2. Close a distribution, which enqueues a refresh.
  3. Run the refresh.
  4. `GET /api/dashboard`: the figures match the seeded events.
  5. Request an export.
  6. Run the PDF job: `done`.
  7. Download URL issued.
  8. The audit log has `export_requested` and `export_downloaded`.
  9. Lock the country; the next export is 423.

  `staging-smoke-4a.ts` (refuses any host but `app.thirdpillar.us`, reads the session cookie from the file named by `BMS_SESSION_FILE`, prints no cookie values):
  - `GET /api/dashboard` for the user's countries
  - request a `month` export in `en`
  - poll until `done`, within 3 min
  - get the download URL
  - fetch it, and check the body starts with `%PDF-`
- [ ] **Step 2:** Run the journey test. Expected: PASS. Run the whole suite: API e2e, worker, web unit, Playwright non-visual, visual. Expected: all green.
- [ ] **Step 3: Runbook.** Before deploying:
  - the user runs `aws sso login`, then `cdk diff` for staging (expect only the lifecycle rule)
  - `cdk deploy` with approval
  - the image size and memory notes
  - the §2 upgrade trigger (memory above 80% or an OOM kill: move to t4g.medium, about +$12 a month)

  After deploying:
  - run the smoke script
  - check `docker stats` for the worker during one PDF

  Roadmap: the 4a row reads "Built on branch `feat/phase-4a-dashboard-exports`; not merged or deployed".
- [ ] **Step 4:** Commit. `test(e2e): Phase 4a journey; smoke script and runbook`.
