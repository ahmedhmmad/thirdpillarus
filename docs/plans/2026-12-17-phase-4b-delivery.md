# Phase 4b delivery report: Reach (messaging, digital ID, public apply, invitations)

**Date:** 2026-12-19. **Branch:** `feat/phase-4b-reach` (base `main` at the 3c merge; plan commit `a699800`, last task commit `4ca4a40`, then the Task 18 commits). **Design:** `2026-12-17-phase-4b-design.md`, revision 3 (section 12 wins). **Plan:** `2026-12-17-bms-phase-4b-reach.md`.

**State:** built and tested on the branch. **Not pushed, not merged, not deployed.** No AWS call was made, no real message was sent, no Twilio or Turnstile account was used. Everything below that says "tested" ran against a fake Twilio, a fake Turnstile and a throwaway PostgreSQL.

How to read the status of each item:
- **Implemented and tested:** the code is there and the named tests pass.
- **Implemented, awaiting external step:** the code is there and tested against fakes; it cannot be proven or switched on until a person does the step named.
- **Not done:** not built (stated plainly in section 4).

## 1. The 15 deliverables

The numbered list of 15 is not written out in the repository (the design has no section 13; the review-response document lists 13 items). The 15 below are the Phase 4b scope in design section 2 and the plan's tasks, grouped so each has one status. Where a deliverable has an unfinished edge, it is split into a tested part and a part waiting on an external step.

| # | Deliverable | Status | Evidence (all in this branch) |
|---|---|---|---|
| 1 | **Revised design and rulings.** Design revision 3, review response, the ruling log R1 to R15 | Implemented and tested (documents) | `2026-12-17-phase-4b-design.md`, `2026-12-17-phase-4b-review-response.md`; rulings in the SDD ledger (see section 6) |
| 2 | **Twilio settings and credentials.** Write-only secrets in SSM under a dedicated KMS key, activation by explicit version, history and rollback, per-endpoint validation, Auth Token check by signature self-test, sender and template sync, country mappings, test connection, test message, global kill switch (ships on) | Implemented and tested against a fake Twilio. **Live Twilio awaiting external step** | api `messaging/settings.e2e.test.ts`, `config.e2e.test.ts`; web `messaging-settings/twilio-settings.test.tsx`, `e2e/twilio-settings.spec.ts`, journey 5 |
| 3 | **Sending engine and reliability.** Outbox row per message, consent and quiet-hour rechecks, caps, budget reservations, duplicate guard (24 h), signed status webhooks, monotonic status, SMS fallback sent once, unknown outcome never resent, reconciliation | Implemented and tested against a fake Twilio. **Live behaviour awaiting external step** (Twilio v2 response shapes are unverified until the live test) | api `messaging/outbox.e2e.test.ts`, `hooks.e2e.test.ts`, `messages.e2e.test.ts`; worker `fallback-check.test.ts`, `reconcile-messages.test.ts`, `send-household-message.test.ts`, `send-email.test.ts`, `send-family-email.test.ts`; db `outbox-households.test.ts`, `messaging-config.test.ts` |
| 4 | **Messages page.** Sent, Queued, Needs attention, Replies and Templates tabs; detail with timeline; resend and send on the other channel; unknown inbound numbers visible to the System Admin | Implemented and tested | web `messages/messages.test.tsx`, `e2e/messages.spec.ts`, visual `messages-*`; api `messages.e2e.test.ts` |
| 5 | **Invitations.** One person or up to 200 (paste or CSV), Invitations tab with status, resend (idempotent), cancel, copy link, expiry, consent carried over to the person | Implemented and tested | api `invitations/invitations.e2e.test.ts`; web `invitations/invitations.test.tsx`, `e2e/invitations.spec.ts`, journey 1; visual `invitations-*` |
| 6 | **Public application form.** Four steps, drafts that survive interruptions (server side, 7 days), the same intake services as staff, country on/off with paused message, owner-fixed consent wording (version `2026-12-v1`), CSRF and Origin checks, Turnstile on submit that fails closed, idempotent submit | Implemented and tested against a fake Turnstile. **Production Turnstile keys awaiting external step.** **Arabic consent wording awaiting native review and the owner's wording sign-off** | api `public/apply.e2e.test.ts`, `turnstile.test.ts`, `client-ip.test.ts`; shared `public-application.test.ts`; web `apply.test.tsx`, `e2e/apply.spec.ts` (320, 360, 390, 412, 430 px, ar and en, no sideways scroll, 44 px targets, nothing stored in the browser, nothing leaves the site), journey 1 |
| 7 | **Public digital family ID.** Direct link, no extra step, shared component per country (default and Egypt), next distribution (hidden when none qualifies), Save to phone PNG 1080 px, no photo by default, rate limits with HMAC keys, uniform answers for invalid or revoked links | Implemented and tested | api `public/digital-id.e2e.test.ts`, `rate-limit.e2e.test.ts`; web `public.test.tsx`, `e2e/visual/digital-id.spec.ts` (5 widths, QR in view at 360 x 740, PNG IHDR width 1080, no external request), journey 1 |
| 8 | **Printed card, spouse cards and token recovery.** Card matches `IDCard.dc.html` (85.6 x 54 mm), one card per holder where the country allows spouse cards, printed and digital independent, encrypted copy so staff can resend or copy a link (each reveal audited), revocation reaches phones | Implemented and tested. **A physical print and QR scan is pending** (section 3) | api `distributions/holders.e2e.test.ts` (second scan of one household is "already collected", two phones offline, digital scans with holder, revoke), `scan.e2e.test.ts`; field `scan/classify_test.dart`; web `printing.spec.ts`, journey 2, visual `id-card` |
| 9 | **Messaging consent.** Per person, contact point, channel and purpose; STOP and START scoped to the channel; shared numbers across households (STOP withdraws for everyone on the number, START restores nothing and opens a follow-up item); invitation consent before a person exists; consent-preserving imports | Implemented and tested | api `messaging/consent.e2e.test.ts`, `hooks.e2e.test.ts` (STOP/START cases), `consent-migration.e2e.test.ts`; db `messaging-consents.test.ts`; web journey 3 |
| 10 | **Legacy consent migration.** Dry run that writes nothing, exceptions for shared and relative numbers, apply, undo by batch, import evidence | Implemented and tested on a fixture (`task-16-dry-run-fixture.json`, labelled "fixture, not production": 72 beneficiaries, 54 to grant, 6 exception categories counted, row counts identical before and after). **Production run awaiting the owner's authorization** (`/bms/consent-migration-authorized` is deliberately not created) | api `messaging/consent-migration.e2e.test.ts`; web `consent-migration.test.tsx`; runbook `legacy-consent-migration.md` |
| 11 | **Approval to digital ID.** Approval issues the digital ID and queues one message with the link (reference only, no plaintext link in the outbox) plus the approval email where allowed; profile blocks (digital ID, Communications, history); staff pick a holder when the head is deceased | Implemented and tested. **Live delivery awaiting external step** (item 2) | api `families/approval-messaging.e2e.test.ts`; web `beneficiaries/reach.test.tsx`, visual `reach`; journey 1 |
| 12 | **Country settings, dashboard and Needs review.** External link on/off and paused message, invitation expiry, quiet hours, fallback hours, family email, digital ID on approval, spouse cards, helpline, budgets; dashboard tiles ("Call needed", "Consent follow-up", "Messages delayed", "Mapping needs attention"); Needs review items for messaging | Implemented and tested | api `reference/country-settings-messaging.e2e.test.ts`, `messaging/needs-review.e2e.test.ts`; web `country-settings-messaging.test.tsx`, visual `country-messaging` |
| 13 | **Public-page protection and WAF as code.** `no-store`, `noindex`, CSP, client IP header, rate limits, Turnstile, CSRF; AWS WAF written as code and **off** (no `AWS::WAFv2::*` resource while off) | Protection: implemented and tested. **WAF activation awaiting the owner's decision** | infra `waf.test.ts`, `stacks.test.ts`; api public e2e (headers, 429s, uniform answers) |
| 14 | **Monitoring, alarms and runbooks.** Six new alarms and log metric filters, metric name contract, `waf.md`, `messaging-live-test.md`, `legacy-consent-migration.md`, first-deploy additions, runbook index | Implemented and tested (infra synth). **Alarms exist only after a deploy** | infra tests (alarm count 4 to 10, KMS keys 3 to 4); `docs/runbooks/README.md` |
| 15 | **Journeys, acceptance and this report.** Five journeys, full suites, visual check at 0 differing, regenerated API types, roadmap and architecture notes | Implemented and tested (section 2) | `apps/web/e2e/journeys-4b.spec.ts` |

## 2. (a) Implemented and tested: the evidence

Run on 2026-12-19 on the branch tip, one suite at a time (DB suites with `TESTCONTAINERS_HOST_OVERRIDE` and `--maxWorkers=2`).

| Check | Result |
|---|---|
| `npx -y pnpm@9 run typecheck` | clean (after regenerating the OpenAPI document and web types for all of 4b; no web type errors were exposed) |
| `run lint` (eslint and stylelint) | clean |
| `run check:i18n` | "i18n keys in sync" |
| `-F @bms/web run size` | public bundles: `id.html` 55.5 KB and `apply.html` 52.5 KB brotli, each under the 120 KB budget; staff app 152.65 KB brotli |
| `packages/shared` vitest | 20 files, 237 passed |
| `packages/messaging` vitest | 6 files, 34 passed |
| `db` vitest | 39 files passed, 1 skipped; 340 passed, 3 skipped |
| `apps/worker` vitest | 26 files, 175 passed |
| `apps/api` vitest | 94 files, 1195 passed |
| `apps/web` vitest | 504 passed |
| `infra` vitest | 9 files, 151 passed |
| Playwright, everything except `@visual` | 327 tests: 324 passed on the first full run and 3 failed because 4b added calls their call-count assertions did not expect (the household screen now also reads `/reach`; the dashboard also reads `/api/dashboard/messaging`). The three expectations were updated in this task; both spec files were rerun and all 69 pass. The five journeys are included |
| Visual check (`scripts/visual-container.mjs --check`, Linux container) | 338 passed, `visual-container: differing screenshots: 0` |
| `apps/field` `flutter test` | 476 passed, 2 skipped |

**The five journeys** (`apps/web/e2e/journeys-4b.spec.ts`, 5 of 5 pass). The browser talks to a mocked API as in every spec in this folder, with the Twilio and Turnstile answers faked. Each journey proves what the screens ask for, show and refuse; the server and worker legs of the same journey are proven against a real database in the tests named here.

| Journey | Browser leg (journeys spec) | Server and worker leg (test that proves it) |
|---|---|---|
| 1. Invite, two sessions on a 360 px phone, approve, digital ID, save PNG | staff sends the invitation (body and idempotency key checked); the family opens the link at 360 px, fills step 1 and a draft is saved; a second session resumes the draft at its step and submits with the fake Turnstile token; the Messages page shows the queued `approval_digital_id` message; `/id#...` shows the next distribution and Save to phone downloads a PNG named `family-id-TP-GZ-00611.png` | `approval-messaging.e2e.test.ts` (approval queues the message with a link reference), `apply.e2e.test.ts` (draft, resume, idempotent submit) |
| 2. Spouse cards: two cards print, the second scan is refused | one issue request prints two fronts and two backs (only the spouse's says "Spouse card"); no token reaches the page source after printing | `holders.e2e.test.ts` (second scan: "already collected" naming who collected; two phones offline: collected-twice exception) |
| 3. STOP from a shared number, then START | a START on a shared number is an open follow-up item that takes the arrangement only and restores nothing by itself | `hooks.e2e.test.ts` ("إيقاف" withdraws WhatsApp for both people; "START on a shared number opens follow-up and restores nothing") |
| 4. WhatsApp undelivered, SMS fallback sent once | the Messages list shows the undelivered WhatsApp row and exactly one SMS row labelled "Sent after another channel did not work" | `fallback-check.test.ts` ("fallback creates one SMS row with fallback key; a second run creates none"; unknown outcome never falls back) |
| 5. Twilio settings: bad is rejected, good is active without a restart, rollback | a bad secret shows "Twilio did not accept these credentials, so nothing was saved" and the saved mask stays; a good save shows the new mask and the saved notice; rollback restores the earlier mask; versions sent are 3, 3, then 4 | `settings.e2e.test.ts`, `config.e2e.test.ts` |

**Mobile.** Results come from the Playwright viewport runs: the apply form (all four steps and the confirmation) and the digital ID page at 320, 360, 390, 412 and 430 px, in Arabic and English, with no sideways scroll, targets of at least 44 px on the form, the QR in view at 360 x 740 and the PNG 1080 px wide.

**QR.** Digital: the web scan vectors are shared with the field app (`scan` vectors in shared, Dart `classify_test.dart`), so a digital token classifies the same on web and phone. **Scanning the QR on the screen with the field app in an emulator was not done** (no emulator was run for this report): marked pending. Printed: **pending a physical print and scan** (the 85.6 x 54 mm size and the 300 dpi visual baselines are asserted by tests, not by a real scanner).

## 3. (b) Built but waiting for an external approval or action

Nothing here is a defect. Each item is finished on the branch and stops at a person.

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

### Controlled live-test procedure (messaging)

A procedure only. **It has not been run and must not be run without the owner's explicit go-ahead for the date, environment and recipients.** The full text is `docs/runbooks/messaging-live-test.md`; this is its summary.

1. **Before anything:** use **staging first**. Enter the real Twilio credentials on the settings screen (write-only) and run Test connection (no message is sent). Confirm the global kill switch is on and every country is off. Choose up to five authorized test numbers, each a named person who agreed in writing and owns the number. No beneficiary, family or imported number. Set a very low country budget and hourly cap (for example 10 messages and 5 an hour). Name a second person who can flip the kill switch.
2. **Run:** record the start time, environment, sender, Content SID, recipients and who is on call. Create the test households with the authorized numbers through the normal consent flow. Lift the global switch and enable the one test country. Send one message to one recipient, wait for the status callbacks, then the others one at a time, never a batch. Cover: a delivered message; a reply STOP then START (restores only what that STOP withdrew); a send during quiet hours (held); an invalid number (fails, no automatic resend); a manual resend.
3. **Check after each send:** one Twilio SID and status moving queued, sent, delivered; no row stuck in `awaiting_investigation` unless induced; no phone number, variable, token or webhook payload in any log; a forged signature gets 403 and no state change; spend and counters match Twilio's console.
4. **Stop at once** on any message to an unlisted number, any secret or number in a log or screen, a duplicate or an automatic resend after an unknown outcome, spend above the test budget, a genuine webhook failing its signature, or a recipient asking to stop.
5. **Kill switch order:** set the global switch; disable the country and set its budget and cap to 0; rotate or delete the Twilio Auth Token (and the SSM parameters if exposed); pause the sender in the Twilio console.
6. **Finish:** remove the test persons and their consent data, set the kill switch back on, record the result and give it to the owner. Production activation is a separate decision.

## 4. Not done, and accepted limitations

**Not done (not built in 4b, by design):**
- The other message types (waiting list, not approved, additional document, distribution reminder) are modelled and mapped but sent in 4c. A `message_problem` Needs-review item is listed but not counted in the dashboard's Needs-attention total.
- Hub mode and the supervisor PIN (3d), iOS builds.
- A web screen for a case worker's own phones (parked; suggested "My phones" in Account settings).
- By program and Export CSV in Beneficiaries (Phase 5).

**Parked minors** (reviewers found them acceptable; none blocks): Turnstile site key clear semantics; Mappings drops unsaved picks on refetch; date filter timezone and a database-level unknown-inbound test; no e2e for two of the exception refusals; reissue confirmation; Arabic organisation name consistency; the resend footer wording; message_problem has no "who can act" for users without messages permission; the dashboard month boundary in non-UTC zones; the spend tile excludes reserved amounts; stale applications_off text names the Country Manager; the country form writes every key; a duplicate hint for reviewers; the expiry wording after a sent application; drafts are not behind Turnstile (they are rate limited); a bulk invitation hourly-cap pacing test.

**Accepted limitations:** Turnstile runs on submit only (ruling R10); the Origin must equal the app domain, so the CloudFront default domain is not a supported entry (R11); the invalid-attempt limit blocks only invalid attempts, so a shared connection is not locked out; bulk invitations are sent in the request and the engine paces them (no worker job); the Cognito sign-in throttle alarm was not created (no evidence it is free).

## 5. Costs and rollout

**Costs** (design section 8, with the alarm count from Task 2; the six alarms are the six named in `monitoring-stack`: Api5xxRate, ApiLatencyP95, PublicRefusals, InvalidTokenBurst, MessagingFailureRate, MessagingSpendDaily).

| | Staging | Production |
|---|---|---|
| Baseline | about $38 to $41 | about $51 to $53 (spec core subtotal) |
| Dedicated KMS key | +$1.00 | +$1.00 |
| Six new alarms ($0.10 each beyond the 10 free; staging uses 4 today, so exactly 10) | +$0.00 to $0.60 | +$0.00 to $0.60 |
| Log metric filters, client-IP function | $0 | $0 |
| **Total** | **about $39 to $42.60** | **about $52 to $54.60** |

Not included: Twilio messages (capped by the budgets and the daily spend alarm), SES email (cents), Turnstile (free), WAF (off; about $10 to $12 a month for the app and $8 to $10 for Cognito if turned on). Nothing recurring is switched on by 4b.

**Production readiness checklist (design 12.12).** Not authorized in 4b: real family messages, the production legacy migration, production messaging activation, DNS changes, WAF activation, new recurring costs, destructive production operations. Before the first 4b deploy: create `/bms/public-rate-key`; confirm Turnstile keys and mode; run `cdk diff` on every stack. After deploy: confirm the kill switch is on and every country is off, open `/apply` and `/id` and check headers (`no-store`, `noindex`, CSP), run the staging fake-Twilio journeys, then the live test above, then ask for the activation decision.

**Rollout order.** (1) Merge the branch after review. (2) Deploy to staging: operator prerequisites, then the pipeline (migrations 0051 to 0067, new alarms, KMS key). (3) Staging checks with Cloudflare's test Turnstile pair and the fake Twilio. (4) Real Twilio on staging, the controlled live test. (5) Owner's written decisions: Arabic and wording sign-off, templates approved by Meta. (6) Production deploy with messaging still paused. (7) Production legacy migration only after its separate authorization. (8) Messaging activation one country at a time, lowest budget first.

## 6. Rulings that shape this delivery

R1 test-message goes through the outbox. R2 invitation messages use the invitation's own consent before a person exists. R3 migration numbers are assigned by task, never edited after commit. R4 path corrections. R5 `rate_counters` is unaudited (a throttle counter), keys are hashes. R6 STOP and START start in the API; R7 they act through SECURITY DEFINER functions across countries. R8 the 24-hour rule is a duplicate guard (same contact, channel and template). R9 the helpline comes from country messaging settings. R10 Turnstile on submit only. R11 Origin is the app domain only. R12 production Turnstile is always live and fails closed. R13 the outbox keeps a link reference, never a link. R14 consent from an expired invitation is still copied on submit. R15 password-reset emails come from Cognito (PR #35, separate). One change on user decision: users can revoke or wipe their own phone (migration 0063).

## 7. Concerns for the reviewer

- The fifteen-deliverable list is reconstructed (section 1 note); confirm it matches the owner's list.
- The journeys are browser-level with a mocked API, as is every spec in `apps/web/e2e`; the end-to-end legs rely on the named API and worker tests, which run against a real database but not in one continuous run.
- The Twilio v2 response shapes and the real Turnstile siteverify behaviour are unverified until a live test.
- 4b added one request to two screens, against the design's "two calls per screen" rule: the household profile reads `/reach` and the dashboard reads `/api/dashboard/messaging` for its messaging tiles (the tiles are optional and the page stands without them). The existing call-count Playwright expectations were updated to count them separately. If the two-call rule should hold strictly, the reach data would need to join the household response.
