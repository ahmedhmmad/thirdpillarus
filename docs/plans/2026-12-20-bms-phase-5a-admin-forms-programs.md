# Phase 5a — Document types, Intake form settings, By program — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give admins three missing screens: the Document types list, the Intake form settings for each location (wording and required/optional, published in versions), and the Beneficiaries "By program" tab with a CSV download.

**Architecture:** The Document types and By program screens sit on existing tables. Form settings add one table, `form_versions`. It holds one row per country per version: a JSON map of overrides keyed by question ID and a status of draft, published or archived. A shared catalog in `packages/shared` lists every question that can be changed, which questions are locked, and why. Both forms take their labels and required flags from the catalog merged with the country's published overrides. Each household records the version its form was filled in with.

**Tech Stack:** NestJS + Kysely + Postgres RLS, React/Vite, zod (packages/shared), vitest + Testcontainers, Playwright visual specs.

**Spec:** docs/plans/2026-12-07-third-pillar-bms-design.md (and the roadmap docs/plans/2026-12-08-bms-implementation-roadmap.md, Phase 5a). Mockup: ThirdPillarBMS.fig, screens "Document types", "Intake form settings" and "Beneficiaries – By program".

## Global Constraints

- Locations = countries `EG`, `GZ`, `WB` (already separate rows). Public link stays `/apply/<CC>`.
- Editable per question: `labelEn`, `labelAr`, `required`. Nothing else. No adding, removing or reordering questions.
- Locked questions are always required, and the editor shows their reason (copy in the catalog, EN+AR). The lock list is **derived, not hand-picked**: every field read by duplicate checks, tagging, eligibility rules, zakat, messaging or the digital ID is locked. At minimum: national ID number, phone, date of birth (all members, children included), full name, sex, family type, governorate, apartment/unit number, type of medical condition, "medically evacuated from Gaza?", cash on hand and rent. The API refuses `required:false` on these: 400 `form_question_locked`, with a message naming the question.
- **Monthly income is "locked, conditional":** it is required whenever the family answers Yes to income or assets (today's condition), and that condition can't be switched off. It is never unconditionally required.
- Consent, privacy and wakalah wording is **not** editable here. It stays in `PUBLIC_CONSENT_WORDING` and its own versioning.
- Copying settings from another location is **out of scope**. It is deferred.
- Permissions: Document types use `document_types`, which only system admins hold. Form settings use `form_editor`. CSV download uses `export`, and the By program list uses `beneficiaries`.
- CSV format follows the ledger `statement.csv` precedent: UTF-8 BOM and CRLF. Columns: name, family ID, covers, status, enrolled, last aid, case worker. **No phone, no ID numbers.**
- Status labels: Active=`active`, Pending=`waiting_list`, Completed=`completed`, Cancelled=`ended`. No "Paused".
- Every refusal says why and who can act, in the user's language (memory: clear-error-messages). All new strings go in EN and AR, and `check:i18n` stays clean.
- Screens match the mockup (memory: ui-must-match-mockup). Each new screen gets a visual spec.
- Root checks: `npx -y pnpm@9 run typecheck`, `run lint` and `run check:i18n`.

## Review Focus

1. A form admin publishes a version while a family is halfway through the form. The family's submission records the version that was published **when the family opened the form** (the draft stores it), and the household gets that number (Task 4 test). A family that resumes later still sees the wording and required flags of its own version, not the newest one (Task 4 test).
2. An admin restores an old version that marked a now-locked question optional. The locked rule wins: the merge ignores `required:false` on locked questions (Task 3 test).
3. Two admins publish at once. Only one row per country is `published`, enforced by a partial unique index, and the second publish retries or returns 409 with a clear message (Task 2 test).
4. A blank label override (`""`) must not blank out a question. Blank means "use the default" (Task 3 test).
5. Arabic names in the CSV open correctly in Excel. Needs the BOM, and fields with commas or quotes must be escaped (Task 6 test).

---

### Task 1: Document types admin screen

**Files:**
- Create: `apps/web/src/features/document-types/DocumentTypes.tsx`, `DocumentTypes.test.tsx`
- Modify: `apps/web/src/app/nav.ts` (`adminTabs()` entry "Document types", shown with `document_types`), the router, `packages/shared/src/i18n/{en,ar}.json`
- Modify: `apps/api/src/modules/families/documents.controller.ts` (PATCH `active:false` also deletes that type's rows from `upload_field_defaults`, in the same transaction; remove the DELETE route or make it return 400 `document_type_delete_disabled`, with a message saying to switch the type off instead)
- Test: `apps/api/src/modules/families/documents.e2e.test.ts`, `apps/web/e2e/visual/document-types.spec.ts`

Switching a type off asks for confirmation, with this text: "Its default upload fields will be removed and are not restored if you switch it back on. Documents families already uploaded are not affected." (EN+AR).

Follow the pattern in `features/locations/Locations.tsx`: a table (Name EN, Name AR, Area, Active switch) and an Add/Edit dialog with both name boxes (both required) and Area general/medical.

- [ ] Failing e2e test: `deactivating a type removes it from upload_field_defaults`, and `DELETE returns 400 document_type_delete_disabled`.
- [ ] Implement the API change. The test passes.
- [ ] Failing web test: `adds a type with Arabic and English names`, and `switching off calls PATCH active:false`.
- [ ] Build the screen, the nav entry and the i18n strings. The tests pass. Add the visual spec and generate its screenshots, EN and AR.
- [ ] Commit `feat(admin): document types screen`.

### Task 2: form_versions table and API

**Files:**
- Create: `db/migrations/0079_form_versions.sql`
- Create: `apps/api/src/modules/reference/form-settings.controller.ts`, `form-settings.service.ts`, `form-settings.e2e.test.ts`; register them in `reference.module.ts`
- Create: `packages/shared/src/schemas/form-settings.ts`

Migration:
```sql
create table form_versions (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries(id),
  version int not null,
  status text not null check (status in ('draft','published','archived')),
  overrides jsonb not null default '{}',
  note text,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  published_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (country_id, version)
);
create unique index form_versions_one_published on form_versions(country_id) where status = 'published';
create unique index form_versions_one_draft on form_versions(country_id) where status = 'draft';
alter table households add column form_version int;
alter table public_drafts add column form_version int;
```
RLS works like other country tables. The public role gets read access to published **and archived** rows (a resumed draft needs its own version), never to drafts.

**Interfaces (Produces):**
- `FormOverridesSchema = z.record(z.string(), z.object({ labelEn: z.string().max(200).optional(), labelAr: z.string().max(200).optional(), required: z.boolean().optional() }))`
- `GET /api/form-settings/:countryId` → `{ published: FormVersion|null, draft: FormVersion|null, history: FormVersion[] }`
- `PUT /api/form-settings/:countryId/draft` with body `{ overrides, updatedAt? }`: creates or updates the single draft, numbered `max(version)+1`. If `updatedAt` doesn't match the stored draft, it returns 409 `form_draft_changed` ("Another admin changed this draft. Reload to see their changes.").
- `DELETE /api/form-settings/:countryId/draft`: discards the draft.
- `POST /api/form-settings/:countryId/publish` with body `{ note? }`: draft → published, and the old published row → archived, in one transaction.
- `POST /api/form-settings/:countryId/restore/:version`: copies that version's overrides into the draft. It does not publish.
- `GET /api/public/form/:cc` → `{ version: number|null, overrides }` (unauthenticated).
- All routes except the public one need `form_editor` scoped to the country. Every write is audited.

- [ ] Failing e2e tests: `save draft then publish makes v1 published`; `second publish archives the first`; `restore copies overrides into draft`; `publish with no draft → 400 form_no_draft`; `PUT with required:false on national_id → 400 form_question_locked`; `user without form_editor → 403`; `concurrent publish leaves exactly one published row`; `stale updatedAt → 409 form_draft_changed`; `DELETE draft removes it`.
- [ ] Implement. Validate locked questions with the catalog from Task 3 (if you build Task 2 first, stub the locked-ID list in shared and Task 3 fills it in). The tests pass.
- [ ] Commit `feat(forms): versioned per-location form settings`.

### Task 3: Question catalog and merge

**Files:**
- Create: `packages/shared/src/forms/catalog.ts`, `catalog.test.ts`

**Interfaces (Produces):**
- `FORM_QUESTIONS: ReadonlyArray<{ id: string; section: 'household'|'members'|'contact'|'income'|'medical'; forms: ('public'|'staff')[]; labelEn: string; labelAr: string; required: boolean; locked?: { en: string; ar: string } }>`. Question IDs match the existing field names (`familyType`, `governorate`, `area`, `housing`, `phone`, `email`, `member.name`, `member.dob`, `member.idNumber`, …). The default labels are the current strings, so nothing changes until an admin edits something.
- `resolveForm(overrides: FormOverrides): Record<string, { labelEn: string; labelAr: string; required: boolean; locked: boolean }>`. Blank labels fall back to the default, and locked questions are always `required:true`.

- [ ] Before writing the list, grep every reader of household/member fields in duplicate checks, tagging, eligibility, zakat, messaging and digital ID (`apps/api/src/modules/**`, `apps/worker/**`, `packages/shared/**`). Lock each field found, and record the source file in a comment next to its catalog entry.
- [ ] Failing tests: `blank override keeps the default label`; `every field in LOCK_SOURCES is locked in the catalog` (`LOCK_SOURCES` is the list of fields that grep found, exported from the catalog); `monthly income is conditional: required when hasIncome is yes, never required otherwise`; `locked question stays required even if override says false`; `unknown override id is ignored`; `every locked question has en and ar reasons`.
- [ ] Implement, then export from the shared index. The tests pass.
- [ ] Commit `feat(forms): question catalog`.

### Task 4: Both forms read the settings, and households record the version

**Files:**
- Modify: `apps/web/src/features/public/apply/*` (a new form loads `GET /api/public/form/:cc` and sends the loaded `formVersion` with its first draft save; a resumed draft's response carries `{ formVersion, overrides }` for **its own** version, and the page uses those, not the latest; labels and required flags come from `resolveForm`; `validate` uses them)
- Modify: `apps/api/src/modules/public/drafts.service.ts` (store the `formVersion` the browser loaded, after checking it is a published or archived version of that country; return it with its overrides when the draft is read; on submit, copy it to each household and check required fields against that version)
- Modify: `apps/web/src/features/intake/*` and the households create service (staff intake loads the published version of the active country and sends `formVersion`; the server checks it is a real version of that country, rejecting others with 400 `form_version_unknown`, checks required fields against it and stores it in `households.form_version`)
- Modify: `packages/shared/src/schemas/families.ts` (`makeValidatedIntakeSchema(phoneCode, resolved?)`: optional questions become optional)

- [ ] Failing tests:
  - api e2e `public submit stores the draft's form_version on the household even if a newer version was published meanwhile`;
  - api e2e `resumed draft returns its own version's overrides after a newer publish`;
  - api e2e `staff intake stores formVersion`;
  - api e2e `staff intake with another country's version → 400 form_version_unknown`;
  - web `apply shows the overridden Arabic label`;
  - web `an optional question can be left empty`.
- [ ] Implement. The tests pass, and the existing apply and intake tests still pass unchanged (no overrides means today's behaviour).
- [ ] Commit `feat(forms): forms follow published settings`.

### Task 5: Intake form settings screen

**Files:**
- Create: `apps/web/src/features/form-settings/FormSettings.tsx`, `FormSettings.test.tsx`, `Preview.tsx`
- Modify: nav `adminTabs()` ("Intake form", shown with `form_editor`), router, i18n
- Test: `apps/web/e2e/visual/form-settings.spec.ts`

The layout follows the mockup:
- a **Search fields** box that filters the question rows by label (EN or AR);
- location tabs EG/GZ/WB, each with its version badge `v<n>`;
- the public link `/apply/<CC>` with a **Copy** button;
- questions grouped by section, each row with EN label, AR label and a Required switch;
- locked rows show "🔒 Always required" and the reason, with the switch disabled;
- a "Draft – not published" bar with **Publish** (with an optional note) and **Discard**;
- a **History** list (version, date, who, note) with **Restore**;
- **Preview** (English / العربية) opens the public form, read-only, with the draft's overrides;
- the note "Forms already submitted keep the wording they were filled in with."

- [ ] Failing web tests: `editing a label saves the draft`; `search filters rows`; `discard deletes the draft`; `409 shows the reload message`; `locked switch is disabled and shows reason`; `publish moves badge to next version`; `restore fills the draft`; `copy puts the link on the clipboard`.
- [ ] Build it. The tests pass. Generate the visual screenshots, EN and AR.
- [ ] Commit `feat(forms): intake form settings screen`.

### Task 6: Program members API

**Files:**
- Modify: `apps/api/src/modules/reference/programs.controller.ts` and `programs.service.ts`
- Test: `apps/api/src/modules/reference/program-members.e2e.test.ts`

**Interfaces (Produces):**
- `GET /api/programs/:id/members?status=active|waiting_list|completed|ended` (`beneficiaries` permission, rows limited to the caller's countries by RLS). Returns `{ program: { id, nameEn, nameAr, activeCount }, rows: { householdId, familyId, name, covers: number, status, enrolledOn, lastAidOn: string|null, caseWorker: string|null }[] }`. Here `lastAidOn` is the latest assistance date for this program, and `covers` is the number of people in the household.
- `GET /api/programs/:id/members.csv?status=` (`export` permission). Same rows, with headers in the caller's language, BOM and CRLF, and the export audited.

- [ ] Failing tests: `lists active members with last aid`; `status filter`; `other country's households not returned`; `csv starts with BOM, CRLF, escapes "a, b" and has no phone column`; `csv prefixes ' to cells starting with = + - @, tab or CR`; `csv without export → 403`.
- [ ] Implement. Reuse the CSV escape helper from the ledger statement; move it to a shared util if it's private. The tests pass.
- [ ] Commit `feat(programs): members list and csv`.

### Task 7: Beneficiaries "By program" tab

**Files:**
- Create: `apps/web/src/features/beneficiaries/ByProgram.tsx`, `ByProgram.test.tsx`
- Modify: nav `viewTabs()` ("By program"), router, i18n
- Test: `apps/web/e2e/visual/by-program.spec.ts`

Layout:
- a program picker;
- a header with the program name and "N active";
- status chips: All, Active, Pending, Completed, Cancelled;
- the table: name (links to the family), family ID, covers, status, enrolled, last aid, case worker;
- **Download CSV**, shown only with `export`, which downloads the current filter.

- [ ] Failing tests: `chips filter rows`; `Pending shows waiting_list rows`; `CSV button hidden without export`; `empty program shows the empty message`.
- [ ] Build it. The tests pass. Generate the visual screenshots, EN and AR.
- [ ] Commit `feat(beneficiaries): by program tab`.

### Task 8: Regenerate and run the checks

- [ ] Regenerate OpenAPI (`cd apps/api && NODE_ENV=test npx tsx scripts/gen-openapi.ts`, then `npx -y pnpm@9 -F @bms/web run gen:api`), and commit the output.
- [ ] Run `typecheck`, `lint`, `check:i18n`, the full API suite in the background, and the web and visual checks. Everything should be green.
- [ ] Commit `chore: regenerate api client for 5a`.
