# Phase 4b delivery report: Reach (messaging, digital ID, public apply, invitations)

**Date:** 2026-12-19. **Branch:** `feat/phase-4b-reach` (plan commit `a699800`, last task commit `4ca4a40`, then the Task 18 commits). **Design:** `2026-12-17-phase-4b-design.md`, revision 3 (section 12 wins). **Plan:** `2026-12-17-bms-phase-4b-reach.md`. The 15 numbered sections below follow the owner's final delivery list (section 13 of the approval message) in order and by title.

**State:** built and tested on the branch. **Not merged, not deployed.** A backup branch push exists (`origin/feat/phase-4b-reach`, last pushed at `c3312b4`); every later commit, including the main merge and the final-review fixes, is local only. No AWS call was made, no real message was sent, no Twilio or Turnstile account was used. Everything marked tested ran against a fake Twilio, a fake Turnstile and a throwaway PostgreSQL.

**Labels used for every item:**
- **Implemented and tested:** the code exists and the named tests pass.
- **Pending: awaiting approval / credentials / production validation:** the code exists and is tested against fakes; it cannot be proven or switched on until a person does the step named.
- **Not done:** not built.

## Primary acceptance criterion

> A family receives a message, opens the link, and immediately accesses the intended service without unnecessary complexity.

**What proves it (Implemented and tested):**
- The link is the whole credential: `/id#<token>` and `/apply?...#<token>` open with no sign-in, no code and no extra step (`digital-id.e2e.test.ts`, `apply.e2e.test.ts`; web `e2e/visual/digital-id.spec.ts`, `e2e/apply.spec.ts`).
- The page is small and standalone: the public bundles are 55.5 KB (`id.html`) and 52.5 KB (`apply.html`) brotli, and tests assert that nothing leaves the site.
- On a 360 px phone the digital ID shows its QR without scrolling (360 x 740) and has no sideways scroll at 320, 360, 390, 412 and 430 px, in Arabic and English. It shows the next distribution and saves a 1080 px PNG in one tap.
- The application form resumes an interrupted session at its step (server-side draft) and submits once however many times it is tapped. A replaced or expired link shows its own page rather than an error.
- The browser journeys (section 5) run this from invitation to saved PNG.

**Still pending:** a real WhatsApp message arriving on a real phone and its link opening in WhatsApp's in-app browser. That needs live Twilio credentials, an approved template and the controlled live test (section 14). Until then the criterion is proven for everything after the tap, not for the delivery of the message.

## 1. Implementation summary for all 18 tasks

**Implemented and tested.** All 18 tasks are committed on the branch and each was reviewed. The ledger and per-task reports are kept locally in the git-ignored `.superpowers/` folder and are not in the repository; this document copies what it relies on.

**By task** (commit hashes; the first is the feature, the rest are review fixes):

| Task | What | Commits |
|---|---|---|
| 1 | Schema: messaging config, outbox for households, consents, card holders, invitations, permissions (migrations 0051 to 0056) | 0986832, 611ba89 |
| 2 | Infra: messaging KMS key and SSM scope, client IP header, public page headers, optional WAF, six alarms | 88aea7f, 5f1b204 |
| 3 | Messaging core: versioned SSM secrets, config activation and cache, fake Twilio, consent and quiet hours | b20f6ad, 1523cb4 |
| 4 | Twilio client with per-endpoint checks, sync, settings API | de7bbef, aeea064, 0ce80fa, a88aca9 |
| 5 | Twilio settings page | 1520273, ec7dfa8 |
| 6 | Consent events, resolution, STOP/START scoping, staff intake consent | 3fcd396, aa67852, a7c632d |
| 7 | Outbox for family messages: consent, quiet hours, caps, budget, duplicate guard | 57de235, 2302ead |
| 8 | Signed Twilio webhooks, monotonic status, STOP/START, reconciliation, SMS fallback | 7355a04, 332b3b8, f33f716 |
| 9 | Messages and Templates pages, replies | d94f407, f8e9d97 |
| 10 | Digital tokens, holders, spouse cards, scan and offline support | 9b0b2c7, 8e10cd6 |
| 11 | Printed family card matching the design, holder cards, Noto Naskh Arabic | 5baa601, 4d54ba1 |
| 12 | Public digital family ID page, rate limits, next distributions | 52a6d86, 42ce50c, ce2ef6a, c3312b4 |
| 13 | Public application form: drafts, Turnstile, CSRF, idempotent submit, consent wording | fdf7154, 2e80cb7, 206a2ac |
| 14 | Single and bulk invitations with consent carry-over; links stored as references | 4c615eb, 139d035, 529fc89 |
| 15 | Approval issues digital IDs and sends them; profile blocks | 0712564, 9689ce3, 7fbbe8a |
| 16 | Legacy consent migration: dry run, exceptions, undo; import consent | 2acd177, ee86d36 |
| 17 | Country messaging settings, dashboard tiles, Needs review items | 4ca4a40 |
| 18 | Journeys, regenerated API types, delivery report, roadmap, notes, runbook index | a053341, ae25615, 5f6d878 and this fix round |

Also on the branch by the owner's decision: users can revoke or wipe their own phone (3f4c933, migration 0063).

**By area** (the same work grouped by deliverable; A1 to A15 so they are not confused with this report's sections; tasks in brackets are the ones that built it: A2 = 3 to 5, A3 = 6 to 8, A4 = 9, A5 = 14, A6 = 13, A7 = 12, A8 = 10 and 11, A9 = 6 and 8, A10 = 16, A11 = 15, A12 = 17, A13 = 2 and 12 to 13, A14 = 2 and 18, A15 = 18):

| Area | Deliverable | Status | Evidence (all in this branch) |
|---|---|---|---|
| A1 | **Revised design and rulings.** Design revision 3, review response, the ruling log R1 to R15 | Implemented and tested (documents) | `2026-12-17-phase-4b-design.md`, `2026-12-17-phase-4b-review-response.md`; rulings in the SDD ledger (see section 6) |
| A2 | **Twilio settings and credentials.** Write-only secrets in SSM under a dedicated KMS key, activation by explicit version, history and rollback, per-endpoint validation, Auth Token check by signature self-test, sender and template sync, country mappings, test connection, test message, global kill switch (ships on) | Implemented and tested against a fake Twilio. **Live Twilio Pending: awaiting approval / credentials / production validation** | api `messaging/settings.e2e.test.ts`, `config.e2e.test.ts`; web `messaging-settings/twilio-settings.test.tsx`, `e2e/twilio-settings.spec.ts`, journey 5 |
| A3 | **Sending engine and reliability.** Outbox row per message, consent and quiet-hour rechecks, caps, budget reservations, duplicate guard (24 h), signed status webhooks, monotonic status, SMS fallback sent once, unknown outcome never resent, reconciliation | Implemented and tested against a fake Twilio. **Live behaviour Pending: awaiting approval / credentials / production validation** (Twilio v2 response shapes are unverified until the live test) | api `messaging/outbox.e2e.test.ts`, `hooks.e2e.test.ts`, `messages.e2e.test.ts`; worker `fallback-check.test.ts`, `reconcile-messages.test.ts`, `send-household-message.test.ts`, `send-email.test.ts`, `send-family-email.test.ts`; db `outbox-households.test.ts`, `messaging-config.test.ts` |
| A4 | **Messages page.** Sent, Queued, Needs attention, Replies and Templates tabs; detail with timeline; resend and send on the other channel; unknown inbound numbers visible to the System Admin | Implemented and tested | web `messages/messages.test.tsx`, `e2e/messages.spec.ts`, visual `messages-*`; api `messages.e2e.test.ts` |
| A5 | **Invitations.** One person or up to 200 (paste or CSV), Invitations tab with status, resend (idempotent), cancel, copy link, expiry, consent carried over to the person | Implemented and tested | api `invitations/invitations.e2e.test.ts`; web `invitations/invitations.test.tsx`, `e2e/invitations.spec.ts`, journey 1; visual `invitations-*` |
| A6 | **Public application form.** Four steps, drafts that survive interruptions (server side, 7 days), the same intake services as staff, country on/off with paused message, owner-fixed consent wording (version `2026-12-v1`), CSRF and Origin checks, Turnstile on submit that fails closed, idempotent submit | Implemented and tested against a fake Turnstile. **Production Turnstile keys Pending: awaiting approval / credentials / production validation.** **Arabic consent wording awaiting native review and the owner's wording sign-off** | api `public/apply.e2e.test.ts`, `turnstile.test.ts`, `client-ip.test.ts`; shared `public-application.test.ts`; web `apply.test.tsx`, `e2e/apply.spec.ts` (320, 360, 390, 412, 430 px, ar and en, no sideways scroll, 44 px targets, nothing stored in the browser, nothing leaves the site), journey 1 |
| A7 | **Public digital family ID.** Direct link, no extra step, shared component per country (default and Egypt), next distribution (hidden when none qualifies), Save to phone PNG 1080 px, no photo by default, rate limits with HMAC keys, uniform answers for invalid or revoked links | Implemented and tested | api `public/digital-id.e2e.test.ts`, `rate-limit.e2e.test.ts`; web `public.test.tsx`, `e2e/visual/digital-id.spec.ts` (5 widths, QR in view at 360 x 740, PNG IHDR width 1080, no external request), journey 1 |
| A8 | **Printed card, spouse cards and token recovery.** Card matches `IDCard.dc.html` (85.6 x 54 mm), one card per holder where the country allows spouse cards, printed and digital independent, encrypted copy so staff can resend or copy a link (each reveal audited), revocation reaches phones | Implemented and tested. **A physical print and QR scan is pending** (section 3) | api `distributions/holders.e2e.test.ts` (second scan of one household is "already collected", two phones offline, digital scans with holder, revoke), `scan.e2e.test.ts`; field `scan/classify_test.dart`; web `printing.spec.ts`, journey 2, visual `id-card` |
| A9 | **Messaging consent.** Per person, contact point, channel and purpose; STOP and START scoped to the channel; shared numbers across households (STOP withdraws for everyone on the number, START restores nothing and opens a follow-up item); invitation consent before a person exists; consent-preserving imports | Implemented and tested | api `messaging/consent.e2e.test.ts`, `hooks.e2e.test.ts` (STOP/START cases), `consent-migration.e2e.test.ts`; db `messaging-consents.test.ts`; web journey 3 |
| A10 | **Legacy consent migration.** Dry run that writes nothing, exceptions for shared and relative numbers, apply, undo by batch, import evidence | Implemented and tested on a fixture (`task-16-dry-run-fixture.json`, labelled "fixture, not production": 72 beneficiaries, 54 to grant, 6 exception categories counted, row counts identical before and after). **Production run awaiting the owner's authorization** (`/bms/consent-migration-authorized` is deliberately not created) | api `messaging/consent-migration.e2e.test.ts`; web `consent-migration.test.tsx`; runbook `legacy-consent-migration.md` |
| A11 | **Approval to digital ID.** Approval issues the digital ID and queues one message with the link (reference only, no plaintext link in the outbox) plus the approval email where allowed; profile blocks (digital ID, Communications, history); staff pick a holder when the head is deceased | Implemented and tested. **Live delivery Pending: awaiting approval / credentials / production validation** (item 2) | api `families/approval-messaging.e2e.test.ts`; web `beneficiaries/reach.test.tsx`, visual `reach`; journey 1 |
| A12 | **Country settings, dashboard and Needs review.** External link on/off and paused message, invitation expiry, quiet hours, fallback hours, family email, digital ID on approval, spouse cards, helpline, budgets; dashboard tiles ("Call needed", "Consent follow-up", "Messages delayed", "Mapping needs attention"); Needs review items for messaging | Implemented and tested | api `reference/country-settings-messaging.e2e.test.ts`, `messaging/needs-review.e2e.test.ts`; web `country-settings-messaging.test.tsx`, visual `country-messaging` |
| A13 | **Public-page protection and WAF as code.** `no-store`, `noindex`, CSP, client IP header, rate limits, Turnstile, CSRF; AWS WAF written as code and **off** (no `AWS::WAFv2::*` resource while off) | Protection: implemented and tested. **WAF activation awaiting the owner's decision** | infra `waf.test.ts`, `stacks.test.ts`; api public e2e (headers, 429s, uniform answers) |
| A14 | **Monitoring, alarms and runbooks.** Six new alarms and log metric filters, metric name contract, `waf.md`, `messaging-live-test.md`, `legacy-consent-migration.md`, first-deploy additions, runbook index | Implemented and tested (infra synth). **Alarms exist only after a deploy** | infra tests (alarm count 4 to 10, KMS keys 3 to 4); `docs/runbooks/README.md` |
| A15 | **Journeys, acceptance and this report.** Five journeys, full suites, visual check at 0 differing, regenerated API types, roadmap and architecture notes | Implemented and tested (section 2) | `apps/web/e2e/journeys-4b.spec.ts` |

## 2. Updated architecture and design documentation

**Implemented and tested (documents):**
- `docs/plans/2026-12-17-phase-4b-design.md` (revision 3, section 12 wins) and `2026-12-17-phase-4b-review-response.md`.
- `docs/plans/2026-12-07-third-pillar-bms-design.md`: new subsection "Messaging, public pages and tokens" with the outbox, consent, webhook, credential, public-page and token architecture.
- `docs/plans/2026-12-08-bms-implementation-roadmap.md`: the 4b row (built, not merged) and a 4c note.
- `docs/runbooks/README.md` (new index) and the runbooks `messaging-live-test.md`, `legacy-consent-migration.md`, `waf.md`, `first-deploy.md` (4b prerequisites).
- The ruling log R1 to R15 is in the ledger (section 15 summarizes it).

## 3. Database migration and recovery documentation

**Implemented and tested:** migrations `0051` to `0068` (`db/migrations`), none editing `0001` to `0050`: messaging config, outbox households, messaging consents, card holders, invitations and public tables, permissions, history SIDs, outbox engine, webhooks, unknown-inbound read function, public digital ID functions, public apply, own-device self-manage, invitation flow, link reference, consent migration, country helpline. They run through the normal deploy; the db suite (39 files) applies all of them to a fresh database.
- Public routes reach data only through SECURITY DEFINER functions granted to `app_public`; STOP/START use definer functions; `rate_counters` is deliberately unaudited (ruling R5).
- Backward compatibility: the existing deploy rule applies (a migration must be backward-compatible with the previous container; `first-deploy.md`, "Rollback").
- Recovery: no migration is destructive. A consent migration batch is undone from the Consent migration screen (events are reversed, nothing deleted). Database recovery is the existing RDS point-in-time recovery and AWS Backup described in `first-deploy.md` and `backup-account.md`; no new recovery mechanism was added.
- **Pending: production validation:** the migrations have run only on throwaway databases. Staging is the first real run (section 14).

## 4. Automated test results

Run on 2026-12-19 on commit `d7cb4ea` (the branch after the merge of main and the final-review fixes; only documentation changed after it), one suite at a time (DB suites with `TESTCONTAINERS_HOST_OVERRIDE` and `--maxWorkers=2`). The Flutter row was not rerun: nothing under `apps/field` changed since it was last run.

| Check | Result |
|---|---|
| `npx -y pnpm@9 run typecheck` | clean (after regenerating the OpenAPI document and web types for all of 4b; no web type errors were exposed) |
| `run lint` (eslint and stylelint) | clean |
| `run check:i18n` | "i18n keys in sync" |
| `-F @bms/web run size` | public bundles: `id.html` 55.5 KB and `apply.html` 52.5 KB brotli, each under the 120 KB budget; staff app 152.65 KB brotli |
| `packages/shared` vitest | 20 files, 237 passed |
| `packages/messaging` vitest | 6 files, 34 passed |
| `db` vitest | 39 files passed, 1 skipped; 340 passed, 3 skipped |
| `apps/worker` vitest | 26 files, 177 passed |
| `apps/api` vitest | 95 files, 1219 passed |
| `apps/web` vitest | 63 files, 507 passed |
| `infra` vitest | 9 files, 153 passed |
| Playwright, everything except `@visual` | 327 passed on `d7cb4ea`. (At Task 18, 3 of 327 failed because 4b added calls their call-count assertions did not expect (the household screen now also reads `/reach`; the dashboard also reads `/api/dashboard/messaging`). The three expectations were updated in this task. The five journeys are included) |
| Visual check (`scripts/visual-container.mjs --check`, Linux container) | 338 passed, `visual-container: differing screenshots: 0` (rerun on `d7cb4ea`) |
| `apps/field` `flutter test` | 476 passed, 2 skipped |

**Final-review fixes (whole-branch review, f77e6a9..393f80f), all in `d7cb4ea`:**
- **C1 (Critical), fixed:** a STOP now reaches invitation numbers. Migration `0068` records a STOP on a number with nobody on it (an invitation number) and a START lifts it; the send job refuses an invitation row to a stopped number; invitation create, resend and bulk refuse it (`invitation_number_stopped`, row problem `number_stopped`, en and ar, saying only the family can lift it); `copyInvitationConsent` never copies a stopped channel. Tests: invitations e2e (5), hooks e2e (1), worker (1).
- **I2 (Important), fixed:** the claim runs under a per-number transaction lock and the 24 h duplicate guard also yields to an earlier row still in flight. Test: three concurrent rows for one number send exactly one.
- **I3 (Important, from the re-review), fixed:** a row that meets an earlier row still in flight for the same number and template is now held 5 minutes (`duplicate_in_flight`) instead of suppressed; on the recheck it is suppressed as `duplicate_recent` if the earlier row was sent, and sent normally if that one failed or was suppressed (head without consent, spouse with). An invitation waiting on such a hold reads as "Waiting to be sent" (queued stays pending). Tests: two new worker tests (head suppressed then spouse sent; earlier sent then later suppressed) and the concurrency test. After this fix the worker suite is 26 files, 179 passed, web 508 passed; the other counts in section 4 are unchanged (no other code changed).
- **I1 (Important), fixed:** this section was rerun on the final commit, and the "Not pushed" statement was corrected (above).
- **M1, M2:** scope notes added to the architecture document. **M3:** consent is checked before the budget is reserved. **M4:** reset-password and resend-invite refuse the system user. **M5:** the parked minors stay parked (UI wording and test additions, listed in section 15; none is a defect in the merged behaviour).

## 5. End-to-end beneficiary journey results

**Implemented and tested** (5 of 5 pass; browser leg against a mocked API with fake Twilio and Turnstile answers, server and worker legs proven by the named real-database tests). The primary acceptance criterion is checked above.

| Journey | Browser leg (journeys spec) | Server and worker leg (test that proves it) |
|---|---|---|
| 1. Invite, two sessions on a 360 px phone, approve, digital ID, save PNG | staff sends the invitation (body and idempotency key checked); the family opens the link at 360 px, fills step 1 and a draft is saved; a second session resumes the draft at its step and submits with the fake Turnstile token; the Messages page shows the queued `approval_digital_id` message; `/id#...` shows the next distribution and Save to phone downloads a PNG named `family-id-TP-GZ-00611.png` | `approval-messaging.e2e.test.ts` (approval queues the message with a link reference), `apply.e2e.test.ts` (draft, resume, idempotent submit) |
| 2. Spouse cards: two cards print, the second scan is refused | one issue request prints two fronts and two backs (only the spouse's says "Spouse card"); no token reaches the page source after printing | `holders.e2e.test.ts` (second scan: "already collected" naming who collected; two phones offline: collected-twice exception) |
| 3. STOP from a shared number, then START | a START on a shared number is an open follow-up item that takes the arrangement only and restores nothing by itself | `hooks.e2e.test.ts` ("إيقاف" withdraws WhatsApp for both people; "START on a shared number opens follow-up and restores nothing") |
| 4. WhatsApp undelivered, SMS fallback sent once | the Messages list shows the undelivered WhatsApp row and exactly one SMS row labelled "Sent after another channel did not work" | `fallback-check.test.ts` ("fallback creates one SMS row with fallback key; a second run creates none"; unknown outcome never falls back) |
| 5. Twilio settings: bad is rejected, good is active without a restart, rollback | a bad secret shows "Twilio did not accept these credentials, so nothing was saved" and the saved mask stays; a good save shows the new mask and the saved notice; rollback restores the earlier mask; versions sent are 3, 3, then 4 | `settings.e2e.test.ts`, `config.e2e.test.ts` |

## 6. Mobile compatibility results

**Implemented and tested:**
- Playwright viewport runs at 320, 360, 390, 412 and 430 px, Arabic and English (`apps/web/e2e/apply.spec.ts`: all four steps and the confirmation, no sideways scroll, form targets at least 44 px; `e2e/visual/digital-id.spec.ts`: no sideways scroll at all five widths, QR in view at 360 x 740, 1080 px PNG, no external request; journey 1 at 360 px).
- Visual runs: the Linux container check compared 338 screenshots with **0 differing**, including mobile baselines for the apply form (390 and 320 px), digital ID, card, consent follow-up, country messaging and household reach (table in section 7).
- Flutter suite (`apps/field`): 476 passed, 2 skipped, including the scan classification of digital and family cards with holders.

**Pending: production validation:** checks on real devices (an Android and an iPhone, slow connection) and the **WhatsApp in-app browser** check (open the application link and the digital ID inside WhatsApp). Documented in design section 9 F; not done.

## 7. Side-by-side design screenshots

**Pending: awaiting approval.** What exists: Playwright baselines of the 4b screens, drawn in the Linux container and compared on every run (0 differing); they guard against change, they are not a comparison with the mockups. What remains: a side-by-side of each baseline against its mockup (`*.dc.html` prototype), which needs the mockup screenshots to be exported and the owner's visual sign-off. This report includes no mockup screenshots and makes no claim that the screens match them. The table pairs each screen with its prototype file and its baseline. Paths are under `apps/web/e2e/__screenshots__/`.

| Screen | Prototype | Baseline files (en and ar) |
|---|---|---|
| Public application form (steps, errors, closed, expired, submitted, 320 px contact) | `PublicForm.dc.html` | `visual/apply.spec.ts/apply-*-{en,ar}-390-linux.png` (18 files) |
| Digital family ID, default and Egypt | `DigitalID.dc.html`, `DigitalIDEgypt.dc.html` | `visual/digital-id.spec.ts/digital-id-{default,egypt}-{en,ar}-linux.png` |
| Printed card, front, back, spouse (300 dpi) | `IDCard.dc.html` | `visual/id-card.spec.ts/id-card-*-linux.png` (8 files) |
| Invitations list and invite form; link notices | `Invitations.dc.html` | `invitations.spec.ts/invitations-{list,invite}-{en,ar}-1280-linux.png`, `invitation-{expired,replaced}-{en,ar}-390-linux.png` |
| Messages (Sent, Needs attention, Templates) | `Communications.dc.html` | `messages.spec.ts/messages-{sent,attention,templates}-{en,ar}-1280-linux.png` |
| Twilio settings (credentials, mappings) | none (system screen) | `twilio-settings.spec.ts/messaging-{credentials,mappings}-{en,ar}-1280-linux.png` |
| Household profile: digital ID, consent, history | `Profile.dc.html` | `visual/reach.spec.ts/household-reach-{en,ar}-{desktop,mobile}-linux.png` |
| Country messaging settings, dashboard tiles, Needs review items | `CountrySettings.dc.html` | `visual/country-messaging.spec.ts/{country-messaging,dashboard-messaging,review-messaging}-{en,ar}-{desktop,mobile}-linux.png` |
| Consent migration and follow-up | none | `visual/consent-migration.spec.ts/{consent-migration,consent-follow-up}-{en,ar}-{desktop,mobile}-linux.png` |

**Pending:** the side-by-side review described at the top of this section.

## 8. Printed and digital QR scanning results

**Implemented and tested (automated):**
- Digital: the web and the field app share scan vectors; a digital token classifies the same on both (`packages/shared` vectors, Dart `scan/classify_test.dart`); the API scans a digital ID like a family card, with its holder, and a revoked one answers "revoked" with no household details (`holders.e2e.test.ts`, `scan.e2e.test.ts`); the QR on the page is generated and rendered (`public.test.tsx`).
- Printed: the card renders at 85.6 x 54 mm in print media with the QR as an image, the token is never kept in the page, and 300 dpi baselines exist (`e2e/printing.spec.ts`, `visual/id-card.spec.ts`).

**Pending: production validation:**
- Digital: scanning the QR from a phone screen with the field app in an emulator or on a device. Not done.
- Printed: a physical print and a scan with the field app. Not done.

## 9. Shared phone number and spouse-card test results

**Implemented and tested** (real database):
- Shared number: STOP in Arabic ("إيقاف") from a number shared by two people withdraws WhatsApp for both; START on a shared number restores nothing and opens a follow-up item (`messaging/hooks.e2e.test.ts`); the follow-up screen takes the arrangement only (journey 3, `consent-migration.test.tsx`); migration treats shared numbers as exceptions, never grants (`consent-migration.e2e.test.ts`).
- Spouse cards: with the country setting off only the head's card is issued and naming a spouse is refused with the reason; with it on one card per head and spouse is issued, and reissuing the head leaves the spouse card valid; scanning either records one collection for the household, the second scan is "already collected" naming who collected; two holders on two phones offline give a collected-twice exception, not a second collection; revoking the spouse card leaves the head card working (`distributions/holders.e2e.test.ts`; field `scan/classify_test.dart`; printing in journey 2).

## 10. Legacy consent migration dry-run results

**Implemented and tested on a fixture, labelled "fixture, not production"** (`docs/plans/evidence/4b/legacy-consent-dry-run-fixture.json`, committed copy): cutoff 2026-06-01, 72 beneficiaries, 70 eligible, 65 with a valid phone, 54 tuples to grant; 2 already consented, 3 opted out, 3 without a phone, 2 invalid phone, 6 sharing a number within a household, 4 across households, 2 across numbers, 2 relatives' numbers. Row counts before and after the dry run were identical (it writes nothing). Apply twice equals once; undo by batch (`consent-migration.e2e.test.ts`).

**Pending: awaiting approval:** the dry run against the real production dataset, which needs the owner's written authorization and the evidence (description, reference, date). The SSM parameter `/bms/consent-migration-authorized` is deliberately not created; production refuses to run without it. Runbook: `docs/runbooks/legacy-consent-migration.md`.

## 11. Corrected infrastructure cost estimates

**Implemented and tested (estimate and alarm count); Pending: production validation** (real bills are known only after a deploy).

Sources: design section 8 (revision 3 corrected the double-counted KMS key of revision 2), and Task 2's report (6 new alarms; existing monitoring has 4; one extra KMS key; metric filters and the client-IP CloudFront function free). Alarm count was confirmed by the infra tests (4 to 10 alarms, 3 to 4 KMS keys).


| | Staging | Production |
|---|---|---|
| Baseline | about $38 to $41 | about $51 to $53 (spec core subtotal) |
| Dedicated KMS key | +$1.00 | +$1.00 |
| Six new alarms ($0.10 each beyond the 10 free; staging uses 4 today, so exactly 10) | +$0.00 to $0.60 | +$0.00 to $0.60 |
| Log metric filters, client-IP function | $0 | $0 |
| **Total** | **about $39 to $42.60** | **about $52 to $54.60** |

Not included: Twilio messages (capped by the budgets and the daily spend alarm), SES email (cents), Turnstile (free), WAF (off; about $10 to $12 a month for the app and $8 to $10 for Cognito if turned on). Nothing recurring is switched on by 4b.


## 12. Remaining external dependencies

All **Pending: awaiting approval / credentials / production validation**. Each item is finished on the branch and stops at a person.

| Item | What is needed | Who | Notes |
|---|---|---|---|
| **Live Twilio and production messaging activation** | A Twilio account, a WhatsApp sender approved by Meta, approved Content templates in Arabic and English (each country team signs off the wording), Egypt's SMS sender ID, SES production access for family email (staging stays in the sandbox). Then the controlled live test below, then a separate written decision | Owner | **The kill switch stays on**: the shipped default is paused globally and every country is off. Twilio v2 response shapes (senders, content) are unverified until a live test |
| **Production legacy consent migration** | Written authorization with the evidence (description, reference, date), a reviewed dry run on production data, shared-number follow-up decided | Owner | The SSM parameter `/bms/consent-migration-authorized` **must not be created** until then; the production run refuses without it. The dry run in this report is a fixture |
| **AWS WAF** | A decision per environment (cost about $10 to $12 a month for the app, about $8 to $10 more for Cognito) | Owner | `enableWaf` and `enableCognitoWaf` default to false; start in `count` mode. Before enabling, run `cdk diff`: the managed Common rule set is used twice in one ACL (once with the body-size rule in count mode for the field app) and the webhook path needs a rate rule if wanted (see `waf.md`) |
| **DNS** | None is changed by 4b. The public pages use the existing app domain; no new record | None | Staging keeps the `auth` address from PR #29. A friendlier short link (for example a separate host for `/apply`) is not part of 4b |
| **SSM `/bms/public-rate-key`** | `openssl rand -base64 32` stored as a SecureString before the first 4b deploy | Operator, once per environment | **Deploy prerequisite: the API will not boot in production without it** (at least 32 characters). Step added to `first-deploy.md` |
| **Production Turnstile keys** | Create a Turnstile widget for the app domain; save the site key and secret on the Twilio settings page | Owner or operator | The form **fails closed**: with no secret, production answers "Applications cannot be sent right now" and accepts nothing. Staging uses Cloudflare's published always-pass test pair; **never leave the test pair in production** |
| **Native Arabic review** | A native speaker reads every Arabic string added in 4b: the three consent texts, the invitation and application messages, the public form and ID page, the refusal messages | Owner (reviewer of their choice) | Arabic was written by the builder and checked for layout, not for idiom |
| **The owner's wording reviews** | Sign-off of the owner-fixed consent wording (`PUBLIC_CONSENT_WORDING` version `2026-12-v1`; staff intake `STAFF_INTAKE_WHATSAPP_WORDING`) and of each message template | Owner, then Meta approval | Changing a consent text means a new version; consent events record the version the person saw |
| **Other deploy prerequisites** | Migrations 0051 to 0067 run through the normal deploy. `TURNSTILE_MODE`, the messaging key alias and Turnstile settings are rendered by `infra/scripts/render-env.sh`. A privacy-notice update naming Twilio and Turnstile (counsel). Per-country contact details for the "link no longer works" page and approval email (helpline is set in country messaging settings; the card says "ask the team" until it is) | Owner and operator | PR #35 (admin password reset) needs an Identity stack deploy separately; it is not part of 4b |
| **Physical checks** | Print a card and scan it with the field app; open the application link inside WhatsApp's in-app browser; scan a digital ID from a phone screen | Owner or tester | Documented in design section 9 F; not done |

## 13. Production readiness checklist

**Pending: awaiting approval.** The checklist is written; none of it has been run against production.

**Production readiness checklist (design 12.12).** Not authorized in 4b: real family messages, the production legacy migration, production messaging activation, DNS changes, WAF activation, new recurring costs, destructive production operations. Before the first 4b deploy: create `/bms/public-rate-key` (the API will not boot without it); save the Turnstile keys on the messaging settings page (there is no mode switch: any `NODE_ENV=production` server, staging included, uses the live check and fails closed with `human_check_unavailable` until a secret is saved; staging uses Cloudflare's test pair); run `grant app_public to bms_api with inherit false, set true;` as the RDS master (now in `infra/scripts/db-bootstrap.sql`; without it every public page call fails with an internal error); run `cdk diff` on every stack, passing the environment's `alertEmail` and `accountBudget` context to the monitoring stack (without them the diff deletes the alert subscriptions and the budget). After deploy: confirm the kill switch is on and every country is off, open `/apply` and `/id` and check headers (`no-store`, `noindex`, CSP), run the staging fake-Twilio journeys, then the live test above, then ask for the activation decision.

**Staging deploy, 2026-12-19 (done, from the PR branch, not merged).**
- Stacks deployed: compute (messaging KMS key), edge (`/id` and `/apply` behaviours and headers), monitoring (6 new alarms; alert subscriptions and budget kept).
- `/bms/public-rate-key` created; the `app_public` grant run as the master through an SSM port-forward, which was then closed.
- Two deploy defects found and fixed on the branch: the images lacked `packages/messaging` (the first release failed its health check and rolled back automatically, so staging stayed up), and the bootstrap lacked the `app_public` grant.
- Checked after deploy: `/id`, `/apply` and `/apply/i` return 200 with `no-store`, `noindex` and CSP; `GET /api/public/apply/EG/config` answers; an invalid digital ID token gets `link_not_valid`.
- Kill switch: on by default (migration 0051), not changed.
- **Pending:** Turnstile keys are not saved on staging, so a public submit answers `human_check_unavailable` until a System Admin saves Cloudflare's test pair on the messaging settings page.

## 14. Recommended controlled rollout procedure

**Pending: awaiting approval.** The rollout and the live-test procedure are documents (`docs/runbooks/messaging-live-test.md`); none of it has been run.

**Rollout order.** (1) Merge the branch after review. (2) Deploy to staging: operator prerequisites, then the pipeline (migrations 0051 to 0067, new alarms, KMS key). (3) Staging checks with Cloudflare's test Turnstile pair and the fake Twilio. (4) Real Twilio on staging, the controlled live test. (5) Owner's written decisions: Arabic and wording sign-off, templates approved by Meta. (6) Production deploy with messaging still paused. (7) Production legacy migration only after its separate authorization. (8) Messaging activation one country at a time, lowest budget first.

### Controlled live-test procedure (messaging)

A procedure only. **It has not been run and must not be run without the owner's explicit go-ahead for the date, environment and recipients.** The full text is `docs/runbooks/messaging-live-test.md`; this is its summary.

1. **Before anything:** use **staging first**. Enter the real Twilio credentials on the settings screen (write-only) and run Test connection (no message is sent). Confirm the global kill switch is on and every country is off. Choose up to five authorized test numbers, each a named person who agreed in writing and owns the number. No beneficiary, family or imported number. Set a very low country budget and hourly cap (for example 10 messages and 5 an hour). Name a second person who can flip the kill switch.
2. **Run:** record the start time, environment, sender, Content SID, recipients and who is on call. Create the test households with the authorized numbers through the normal consent flow. Lift the global switch and enable the one test country. Send one message to one recipient, wait for the status callbacks, then the others one at a time, never a batch. Cover: a delivered message; a reply STOP then START (restores only what that STOP withdrew); a send during quiet hours (held); an invalid number (fails, no automatic resend); a manual resend.
3. **Check after each send:** one Twilio SID and status moving queued, sent, delivered; no row stuck in `awaiting_investigation` unless induced; no phone number, variable, token or webhook payload in any log; a forged signature gets 403 and no state change; spend and counters match Twilio's console.
4. **Stop at once** on any message to an unlisted number, any secret or number in a log or screen, a duplicate or an automatic resend after an unknown outcome, spend above the test budget, a genuine webhook failing its signature, or a recipient asking to stop.
5. **Kill switch order:** set the global switch; disable the country and set its budget and cap to 0; rotate or delete the Twilio Auth Token (and the SSM parameters if exposed); pause the sender in the Twilio console.
6. **Finish:** remove the test persons and their consent data, set the kill switch back on, record the result and give it to the owner. Production activation is a separate decision.


## 15. Outstanding limitations and known issues

**Not done** items and accepted limitations are listed here; the rest of the list is **Implemented and tested** (documented, reviewed, none blocking).

**Not done (not built in 4b, by design):**
- The other message types (waiting list, not approved, additional document, distribution reminder) are modelled and mapped but sent in 4c. A `message_problem` Needs-review item is listed but not counted in the dashboard's Needs-attention total.
- Hub mode and the supervisor PIN (3d), iOS builds.
- A web screen for a case worker's own phones (parked; suggested "My phones" in Account settings).
- By program and Export CSV in Beneficiaries (Phase 5).

**Parked minors** (reviewers found them acceptable; none blocks): Turnstile site key clear semantics; Mappings drops unsaved picks on refetch; date filter timezone and a database-level unknown-inbound test; no e2e for two of the exception refusals; reissue confirmation; Arabic organisation name consistency; the resend footer wording; message_problem has no "who can act" for users without messages permission; the dashboard month boundary in non-UTC zones; the spend tile excludes reserved amounts; stale applications_off text names the Country Manager; the country form writes every key; a duplicate hint for reviewers; the expiry wording after a sent application; drafts are not behind Turnstile (they are rate limited); a bulk invitation hourly-cap pacing test.

**Accepted limitations:** Turnstile runs on submit only (ruling R10); the Origin must equal the app domain, so the CloudFront default domain is not a supported entry (R11); the invalid-attempt limit blocks only invalid attempts, so a shared connection is not locked out; bulk invitations are sent in the request and the engine paces them (no worker job); the Cognito sign-in throttle alarm was not created (no evidence it is free).


**Rulings that shape this delivery.**

R1 test-message goes through the outbox. R2 invitation messages use the invitation's own consent before a person exists. R3 migration numbers are assigned by task, never edited after commit. R4 path corrections. R5 `rate_counters` is unaudited (a throttle counter), keys are hashes. R6 STOP and START start in the API; R7 they act through SECURITY DEFINER functions across countries. R8 the 24-hour rule is a duplicate guard (same contact, channel and template). R9 the helpline comes from country messaging settings. R10 Turnstile on submit only. R11 Origin is the app domain only. R12 production Turnstile is always live and fails closed. R13 the outbox keeps a link reference, never a link. R14 consent from an expired invitation is still copied on submit. R15 password-reset emails come from Cognito (PR #35, separate). One change on user decision: users can revoke or wipe their own phone (migration 0063).

**Reviewer notes.**

- The journeys are browser-level with a mocked API, as is every spec in `apps/web/e2e`; the end-to-end legs rely on the named API and worker tests, which run against a real database but not in one continuous run.
- The Twilio v2 response shapes and the real Turnstile siteverify behaviour are unverified until a live test.
- 4b added one request to two screens, against the design's "two calls per screen" rule: the household profile reads `/reach` and the dashboard reads `/api/dashboard/messaging` for its messaging tiles (the tiles are optional and the page stands without them). The existing call-count Playwright expectations were updated to count them separately. If the two-call rule should hold strictly, the reach data would need to join the household response.
