# Phase 5b — Tags, Eligibility rules, Program fit, Outside aid, Possible same home — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- tags added to people automatically from intake answers;
- program rules that suggest programs;
- the Program fit step after intake;
- aid from other organisations recorded on the family;
- a review list of families who may share a home;
- the three dashboard blocks that were waiting for these.

**Architecture:**
- **One shared rule engine.** It lives in `packages/shared/src/rules/` and evaluates `{field, op, value}[]` conditions, all of which must be true, against a fact object built from a person or a household. Tag rules and program rules both use it, and so do the "Test on…" panels.
- **Stored tags.** Tags are stored in `person_tags`. They are recomputed when intake answers change (API, in the same transaction) and nightly (worker job).
- **Program suggestions** are computed on read; they are not stored.
- **Same-home matching** is a nightly worker job plus a check on intake save. It writes candidate pairs to `home_match_reviews`. Address normalisation is a pure shared function.

**Tech Stack:** NestJS + Kysely + Postgres RLS, pg-boss worker, React/Vite, zod (packages/shared), vitest + Testcontainers, Playwright visual specs.

**Spec:** docs/plans/2026-12-07-third-pillar-bms-design.md (lines 46, 266-290). Mockup screens: Tags.dc.html, EligibilityRules.dc.html, ProgramFit.dc.html, HomeMatches.dc.html, Dashboard. The owner's decisions of 2026-12-21 are recorded in the Global Constraints below.

**Depends on:** Phase 5a, merged first. This plan uses its form catalog (`packages/shared/src/forms/catalog.ts`), `form_versions` and the `resolveForm` lock rule.

## Global Constraints

**Tags**
- **Automatic only.** Tags are added only from intake answers; staff can't add or remove them by hand.
- **Seeds:** the mockup's 7 tags come set up, in this order:
  - Widow: female + marital widowed + adult;
  - Widower: male + marital widowed;
  - Amputee: condition includes amputee;
  - New Medical Evacuee: has condition + evacuated + months since evacuation ≤ 6;
  - Medical Case: has condition + evacuated + months since evacuation > 6;
  - Cancer Patient: has condition + condition includes cancer;
  - Orphan: **father deceased + age < 18**.
- **The mother's status is information only** for Orphan. A child whose mother has died or remarried still gets the tag.
- **Admin edits:** admins (`tags` permission) create tags and edit their rules. Operators: `is`, `includes`, `at_most`, `more_than`. Saving rules is audited.
- **When tags are re-checked:** whenever a person's or household's intake answers change, and every night at 02:00 UTC.
- **No side effects:** gaining or losing a tag never changes enrollments and sends nothing. The profile and the yearly review show **"Tags changed since enrolment"** when a person's current tags differ from their tags on the enrolment date.
- **Tag rules lock questions:** any form question used by a tag rule or a program rule becomes **locked** in form settings automatically. `resolveForm` treats it as locked, and the editor shows the reason "Used by the tag 'X'" / "Used by the program 'Y'".

**Evacuation date**
- A new medical question, `medical.evacuatedOn` (date). It is shown only when evacuated = Yes, and then it is **locked and required**.
- Families already on file have no date. Their evacuee tags are not applied, and the profile and the Tags test panel show **"Evacuation date missing"** for staff to fill in. **Never guess a date.**

**Program rules**
- **Suggestions only:** they never enroll anyone. They are global, edited on the Programs screen (`programs` permission, system admin), with a "Test against a family" panel.
- **Operators:** `is`, `includes`, `does_not_include`, `is_one_of`.
- **Fields:** head has tag, a member has tag, currently enrolled in, anyone has a medical condition, highest medical urgency, housing situation.
- **No capacity:** program capacity per location is **not** shown. The "places open" line is dropped, because programs don't store a number of places.

**Program fit**
Everything in the mockup's ProgramFit screen:
- match strength Strong / Possible / Available, with reasons marked ✓ (met) or ? (needs checking);
- a decision per program: Confirm, Waitlist or Not now;
- Not now needs one of 5 reasons: does not meet criteria, family did not want it, already supported by another organization, no funding, other with text;
- the extra questions asked on Confirm, as the mockup shows (General Cash: purpose and amount requested);
- **for Orphan Sponsorship, choosing which children to put forward**;
- **"+ Add a program the rules didn't suggest"**;
- the family's recorded **outside aid**, shown on the screen;
- "Send for approval" stays disabled until every program has a decision;
- the country admin approves the intake and the confirmed programs together;
- Waitlist creates `enrollments.status = 'waiting_list'`.

**Outside aid**
- A section on the family profile with organisation, type of aid, amount (optional, with currency), and from and to dates (to is optional).
- Shown on the profile, on Program fit and in the dashboard's "Outside aid reported" block.
- It doesn't affect eligibility or zakat.
- Permission: `records_edit` to add or edit, `records` to view.

**Possible same home**
- **Address normalisation** (EN and AR):
  - lower-case;
  - strip punctuation and spaces;
  - Arabic letter normalisation: أ/إ/آ→ا, ة→ه, ى→ي, remove tatweel and diacritics;
  - Arabic-Indic digits → 0-9;
  - **equivalents treated as the same**:
    - building = bldg = bld = بناية = عمارة = مبنى;
    - flat = apt = apartment = unit = شقة;
    - floor N = Nth floor = طابق N = الطابق N;
    - tent = خيمة;
    - shelter = مركز إيواء;
    - classroom = class = room = صف = فصل = غرفة;
    - camp = مخيم;
    - the leading article "al" / "el" / "ال" is dropped.
- **What a match needs:** the same governorate and area. Then compare the normalised details and the extracted unit tokens: building or shelter or camp name, floor, flat or classroom or tent number.
- **High:** the name matches and every extracted unit number is equal.
- **Medium:** the name matches and the unit numbers differ only by swapped digits (12↔21) or by one edit; or the name is within edit distance ≤ 2 and the units are equal.
- **"Other families share this home":** if both families answered it, it raises Medium to High, and it is shown as a reason. Use the existing intake answer; if it doesn't exist, Task 1 adds `housing.sharesWith: 'none'|'related'|'unrelated'` to the catalog (public and staff, optional).
- **Same home: link:** inserts `household_links` with reason `same_home`. Nothing else changes.
- **Needs a visit:** the match stays open, assigned to the case worker of the **more recently registered** family, and visible to both families' case workers.
- **Not the same home:** dismissed for that pair until **either family's address changes**; then the pair may be suggested again.
- **Undo** works for all three.
- **Totals:** Waiting for review, Linked this month, and Families who say they share a home.
- **Who sees it:** country staff with `beneficiaries`, for their own country only. Families never see it.

**Dashboard**
- Turn on "By tag", "Outside aid reported" and the "Possible same home" attention row, which 4a left hidden.

**Across all tasks**
- Every refusal says why and who can act, in EN and AR.
- All strings in EN and AR, and `check:i18n` stays clean.
- Screens match the mockup, and each new screen gets a visual spec.
- Migrations start at the next free number after 5a, which is 0081 if 5a ends at 0080.
- Root checks: `npx -y pnpm@9 run typecheck`, `run lint` and `run check:i18n`.

## Review Focus

1. A tag rule uses a question, and an admin then tries to make it optional in form settings. The editor shows it locked, and the API refuses with 400 `form_question_locked` (Task 2 test).
2. An evacuee with no evacuation date gets neither evacuee tag and shows "Evacuation date missing". Adding a date applies the right tag on save, and the nightly run moves the person to Medical Case after 6 months (Task 3 test).
3. Orphan: a child under 18 whose father is deceased gets Orphan whatever the mother's status, alive, deceased or remarried. At 18 the nightly run removes it (Task 3 test).
4. The mockup's three same-home examples are each flagged, with the expected strength (Task 7 test):
   - same shelter and classroom;
   - "Al-Amal building · Floor 3, flat 7" vs "Al Amal bldg · 3rd floor, apt 7";
   - tent 12 vs tent 21.
   An Arabic pair, «عمارة الأمل ط3 شقة 7» vs «بناية الامل الطابق 3 شقه 7», matches High.
5. A dismissed pair isn't suggested again until one family's address is edited; then it reappears (Task 7 test).

---

### Task 1: Rule engine and facts

**Files:**
- Create: `packages/shared/src/rules/engine.ts`, `facts.ts`, `engine.test.ts`
- Modify: `packages/shared/src/forms/catalog.ts` (add `medical.evacuatedOn`; add `housing.sharesWith` if no such question exists), the shared index

**Interfaces (Produces):**
- `type Condition = { field: string; op: 'is'|'includes'|'at_most'|'more_than'|'does_not_include'|'is_one_of'; value: string|number|boolean|string[] }`
- `evaluate(conds: Condition[], facts: Record<string, unknown>): { ok: boolean; results: { cond: Condition; met: boolean|'unknown' }[] }`. A missing fact gives `'unknown'`, and the overall result is false. Program fit uses `'unknown'` for its ? marks.
- `PERSON_FIELDS` and `HOUSEHOLD_FIELDS`: the field catalogs. Each entry has `{ id, labelEn, labelAr, type, ops, questionId? }`, where `questionId` links the field to a form question for locking.
- `personFacts(p, household, asOf: Date)` and `householdFacts(h, tagsByPerson, enrollments)`: pure builders. Person facts include `sex`, `marital`, `ageYears`, `hasCondition`, `conditions`, `evacuated`, `monthsSinceEvacuation` (null without a date), `fatherDeceased`, `motherStatus` and `role`.

- [ ] Failing tests:
  - `all conditions must hold`;
  - `missing fact is unknown and fails`;
  - `months since evacuation null when no date`;
  - `at_most/more_than on numbers`;
  - `does_not_include on enrolments`;
  - `orphan facts: father deceased + 15 → ok regardless of motherStatus`.
- [ ] Implement, then export. The tests pass.
- [ ] Commit `feat(rules): shared rule engine and facts`.

### Task 2: Tags and program rules storage and API; questions they use become locked

**Files:**
- Create: `db/migrations/0081_tags_rules.sql`
- Create: `apps/api/src/modules/reference/tags.controller.ts`, `tags.service.ts`, `tags.e2e.test.ts`; program-rules routes in `programs.controller.ts`
- Modify: the form-settings lock check in Task 2 of 5a (`form-settings.service.ts`), and `resolveForm` (via an extra `usedBy` input)

Migration:
- `tags(id, key unique, name_en, name_ar, scope 'person', rules jsonb, active, updated_at)`, seeded with the 7 tags in Global Constraints;
- `person_tags(person_id, tag_id, since date, primary key(person_id, tag_id))`;
- `person_tag_history(person_id, tag_id, added_on, removed_on)` for "Tags changed since enrolment";
- `program_rules(program_id primary key, rules jsonb, updated_at)`.

RLS: `person_tags` follows persons. `tags` and `program_rules` are readable by staff and written by their permission.

**Interfaces (Produces):**
- `GET/POST/PATCH /api/tags` (`tags`), `POST /api/tags/test` (`{personId, rules}` → `evaluate` result).
- `GET/PUT /api/programs/:id/rules` (`programs`), `POST /api/programs/:id/rules/test` (`{householdId, rules}`).
- `usedQuestionIds(): Map<questionId, {kind:'tag'|'program', nameEn, nameAr}[]>`. Form settings treats every question listed here as locked, with its reason.

- [ ] Failing e2e tests:
  - `seed has 7 tags`;
  - `saving rules is audited`;
  - `tag rule using member.maritalStatus makes form-settings refuse required:false on it with form_question_locked`;
  - `program rules test returns per-condition results`;
  - `user without tags → 403`.
- [ ] Implement. The tests pass.
- [ ] Commit `feat(tags): tags and program rules, used questions lock`.

### Task 3: Tag computation (on save and nightly)

**Files:**
- Create: `apps/api/src/modules/families/tagging.ts` (`retagHousehold(trx, householdId, asOf)`), `apps/worker/src/jobs/retag-nightly.ts`, tests
- Modify: the household and person save paths (intake, edit, approval) call `retagHousehold` in the same transaction

`retagHousehold` evaluates every active tag per person, then updates `person_tags` and `person_tag_history`. The nightly job runs at 02:00 UTC over every household, in batches.

- [ ] Failing tests:
  - `evacuee without date gets no evacuee tag`;
  - `adding evacuatedOn 3 months ago → New Medical Evacuee`;
  - `nightly at +7 months → Medical Case, history records the change`;
  - `orphan with deceased mother still tagged`;
  - `turning 18 removes Orphan nightly`;
  - `retag does not touch enrollments`.
- [ ] Implement. The tests pass.
- [ ] Commit `feat(tags): automatic tagging on save and nightly`.

### Task 4: Tags screen, program rules editor, evacuation date in intake

**Files:**
- Create: `apps/web/src/features/tags/Tags.tsx` (and its tests and visual spec)
- Modify: `apps/web/src/features/programs/*` (the "Rules to suggest families" section, "Test against a family", "Edit how tags are assigned" link)
- Modify: intake medical section and profile (the evacuation date shown when evacuated = Yes, required; the profile shows "Evacuation date missing" when evacuated and no date; the profile tag chips and "Tags changed since enrolment" note)
- Modify: nav (Admin "Tags" with `tags`), i18n

The layout follows the mockup Tags.dc.html:
- a tab per tag with its count, and "+ New tag";
- the condition builder (field / op / value, Remove, "+ Add condition");
- "Used by programs";
- the re-check note;
- the "Test on a person" panel;
- "Save tag rules (logged)".

- [ ] Failing web tests:
  - `adds a condition and saves`;
  - `test on a person shows met/unknown per condition`;
  - `evacuation date appears only when evacuated is yes and is required`;
  - `profile shows Evacuation date missing`;
  - `profile shows Tags changed since enrolment`.
- [ ] Build it. The tests pass. Generate the visual screenshots, EN and AR.
- [ ] Commit `feat(tags): tags screen, rules editor, evacuation date`.

### Task 5: Outside aid

**Files:**
- Create: `db/migrations/0082_outside_aid.sql`: `outside_aid_entries(id, household_id, organisation, aid_type, amount numeric null, currency null, from_date, to_date null, note, created_by, created_at)`, with RLS by household
- Create: API routes `GET/POST/PATCH/DELETE /api/households/:id/outside-aid` (`records` to read, `records_edit` to write, all audited), and the profile section in the web app

- [ ] Failing tests:
  - `add and list outside aid`;
  - `amount optional`;
  - `to_date before from_date → 400 outside_aid_dates`;
  - `other country → not found`;
  - `web: profile lists entries and adds one`.
- [ ] Implement. The tests pass. Generate the visual screenshots.
- [ ] Commit `feat(families): outside aid`.

### Task 6: Program fit step

**Files:**
- Create: `apps/api/src/modules/families/program-fit.service.ts` and its controller: `GET /api/households/:id/program-fit` returns, per program, `{strength:'strong'|'possible'|'available', reasons:[{textEn,textAr,met:true|'unknown'}]}`, together with the household's outside aid; `PUT /api/households/:id/program-fit` saves the decisions
- Create: `apps/web/src/features/intake/ProgramFit.tsx` (step 2 of 3 after intake), tests, visual spec
- Modify: the approval flow, so that the country admin's approval of the intake also approves the confirmed programs (creating enrollments `active`); Waitlist creates `waiting_list`; Not now stores its reason on the decision record

Strength: **Strong** = every condition met; **Possible** = none failed and at least one unknown; **Available** = the program has no rules or was added by hand.

Decision storage: `program_fit_decisions(household_id, program_id, decision, reason, reason_text, extra jsonb, child_person_ids uuid[], decided_by, decided_at)` (migration 0083).

- [ ] Failing tests:
  - `strong/possible/available computed from rules`;
  - `send for approval refused until every program decided` (400 `program_fit_incomplete`);
  - `not now requires a reason`;
  - `orphan sponsorship requires choosing at least one child under 18 with the Orphan tag`;
  - `add a program the rules didn't suggest`;
  - `approval creates active enrolments for confirmed, waiting_list for waitlisted`;
  - `general cash confirm asks purpose and amount`;
  - `web: outside aid shown`.
- [ ] Implement. The tests pass. Generate the visual screenshots, EN and AR.
- [ ] Commit `feat(intake): program fit step`.

### Task 7: Possible same home

**Files:**
- Create: `packages/shared/src/homes/normalize.ts` and `match.ts` (pure, with a thorough test file of EN and AR equivalents)
- Create: `db/migrations/0084_home_matches.sql`: `home_match_reviews(id, country_id, household_a, household_b, strength, reasons jsonb, status 'open'|'visit'|'linked'|'dismissed', assigned_to, address_hash_a, address_hash_b, decided_by, decided_at, created_at, unique(household_a, household_b))`, with RLS by country
- Create: `apps/worker/src/jobs/home-match-nightly.ts`; the intake and address-edit paths run the matcher for that one household
- Create: the API, `GET /api/home-matches` (with the totals) and `POST /api/home-matches/:id/{link|visit|dismiss|undo}` (`beneficiaries`, audited); the web screen `apps/web/src/features/home-matches/HomeMatches.tsx`, in the mockup layout; nav

Rules:
- A dismissed pair reopens only when its current address hashes differ from the stored ones.
- A visit is assigned to the case worker of the more recently registered household.
- A link inserts `household_links` with reason `same_home`, and Undo removes it.

- [ ] Failing tests:
  - shared: the three mockup examples and the Arabic pair from Review Focus 4; `different floor → no match`; `different area → no match`; `sharesWith both answered raises Medium to High`.
  - api:
    - `nightly creates one review per pair`;
    - `dismissed pair not re-suggested`;
    - `address edit reopens dismissed pair`;
    - `visit assigned to newer family's case worker`;
    - `link creates household_links same_home; undo removes it`;
    - `other country cannot see`;
    - `totals`.
  - web: the screen's cards, actions and totals.
- [ ] Implement. The tests pass. Generate the visual screenshots, EN and AR.
- [ ] Commit `feat(homes): possible same home`.

### Task 8: Dashboard blocks, regenerate, checks

- [ ] Turn on the dashboard "By tag", "Outside aid reported" and "Possible same home" blocks that 4a left hidden. Add tests and regenerate the dashboard visual screenshots.
- [ ] Regenerate OpenAPI and the web client. Run typecheck, lint, check:i18n, the full API suite (in the background), and the web and visual checks. Everything should be green.
- [ ] Commit `feat(dashboard): 5b blocks` and `chore: regenerate api client for 5b`.
