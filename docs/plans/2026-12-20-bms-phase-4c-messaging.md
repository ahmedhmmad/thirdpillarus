# Phase 4c: Messages to Families, Replies and Rates Feed — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn on the four remaining family messages (waiting list, not approved, additional document, distribution reminder) with their per-type settings. Let staff read and answer family replies. Fetch exchange and metal rates daily as proposals for Finance. Close the few delivery gaps the new messages open.

**Architecture:** Everything rides on the Phase 4b engine, which already has these, so 4c reuses them and doesn't rebuild them:

| 4b already has | Where |
|---|---|
| Atomic claim (`queued` → `processing` in one update) | `send-household-message.ts` |
| Retries with backoff for 429/503, held until quiet hours end | `send-household-message.ts` (`MAX_ATTEMPTS = 4`, `quietUntil`) |
| An unclear result is never resent: `awaiting_investigation`, then looked up in Twilio | `reconcile-messages.ts` |
| WhatsApp → one SMS fallback after failure or `fallbackHours` | `fallback-check.ts` |
| "Message problem" review item when a message can't reach the family | `outbox.service.ts`, `messaging-review.service.ts` |
| Status callbacks keyed by outbox id (`?o=`) | `hooks.service.ts` |
| Recheck right before sending (pause, type, template, quiet hours, consent, budget) | `send-household-message.ts` |

A trigger calls `OutboxService.queueHouseholdMessage` inside the business transaction. Replies extend `inbound_messages`, Needs review and the household profile. The rates feed is one daily worker job that inserts `proposed` rows into `rates`.

**Tech Stack:** NestJS + Kysely (API), pg-boss (worker), Postgres with RLS, React/Vite (web), vitest + Testcontainers, Playwright visual tests.

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md` §7 (Sending, Replies from families, Safeguards, Gold and silver prices) and §5 (Rates). Phase 4b design: `docs/plans/2026-12-17-phase-4b-design.md` §5.2. Mockup: `Communications.dc.html` (message types panel), `Profile.dc.html` (Communications section).

## Global Constraints

- **Earlier constraints still apply** (Phases 1 to 4b): RLS form `country_id = ANY ((SELECT app.staff_country_ids()))`, `attach_audit`, `@Permission` on every route, en and ar keys for every string, logical CSS, `ar-u-nu-latn`, at most 2 API calls per screen, UTC `timestamptz`.
- Variables come from an allowlist per purpose. Never a denial reason, amount, zakat status or ID number.
- Quiet hours 21:00–07:00 in `countries.time_zone` (never a fixed offset). They hold automatic messages. Manual replies in that window warn, never block.
- Denials go out the next morning, so staff can still undo them (call 3).
- The same template is never sent to the same number twice in 24 hours (4b rule).
- Free-text replies only within 24 hours of the family's last message on that number.
- STOP and START stay per number. A STOP'd number gets nothing, replies included.
- Every refusal says why and what is needed, in the user's language. Every new error code has en and ar keys with all its params, checked by a test like 4a's `errors.i18n.test.ts`.
- The staging recipient allowlist (`MESSAGING_ALLOWED_RECIPIENTS`) applies to every send, replies included.
- **Simplest option wins:** reuse 4b's engine; no setup or screen beyond the design and mockup.
- Migrations are add-only from 0070, each with a test in `db/`. Regenerate OpenAPI, web `schema.ts` and field ARB after schema or text changes. Update visual snapshots that change.
- **No merge, push, deploy or live send** without the user's approval.

## Calls made in this plan (overturn any)

1. **New purposes start off.** The four 4c purposes default to `enabled = false` in every country; the 4b purposes keep their behaviour. A purpose can be switched on only when the country has a template mapped for it (422 `template_not_mapped`). *If wrong:* default on, but then a deploy sends messages nobody chose.
2. **Versioned keys,** so a cancelled message never blocks a later valid one:
   - `decision:<reviewItemId>:<decisionNo>:<purpose>`, where `decisionNo` counts decisions on that item, undone ones included;
   - `remind:<distributionId>:v<scheduleVersion>:<recipientId>:<date>`, where `distributions.schedule_version` goes up on every date change, cancel, reschedule or allocation rerun;
   - `doc:<documentId>:<missingNo>:additional_document`.

   Cancelling uses the prefix up to the item id.
3. **Next morning:** a decision made from 07:00 to 23:59 local goes out at 09:00 the next day. One made from 00:00 to 06:59 goes out at 09:00 the same day. Staff always get at least 2 hours to undo.
4. **Reminders are same-day messages.** A reminder not sent by 21:00 local on its date is suppressed `reminder_expired` instead of going out late. A reminder date already past, while the distribution is still ahead, becomes today (so `d7` on a distribution 3 days out still tells the family). Duplicate dates collapse.
5. **The worker re-checks at send time** that the purpose is still enabled (`type_disabled`). For reminders, it also checks that the distribution is still `scheduled`, the recipient is still `waiting`, and the row's version is current (`reminder_not_needed`). Changing a timing affects new schedules only; the panel says so.
6. **Message problem covers the new purposes.** A 4c message suppressed for STOP, no number or permanent failure opens 4b's existing `message_problem` item. A reminder opens it only when its date is before the distribution day, because afterwards a call no longer helps. No new review item kind.
7. **Reply linking by household.** A reply is linked when the number belongs to living members of exactly one household in that country. The person is that member if only one has it, otherwise the head. A number in two or more households goes to "Replies to assign".
8. **Assigning links only that reply.** The number's earlier unlinked replies are listed, each with a checkbox. They're unticked for a shared number and pre-ticked for an unknown number, so another household's messages never land on the wrong profile by default.
9. **Permissions:** the thread and its media use the permission that reads the household profile in 4b. Replies, assigning and message types use 4b's messaging-settings permission (Country Manager of the country or System Admin). Every new route goes in the route-permission test.
10. **SMS cost counts segments** for free-text replies: GSM-7 160/153, UCS-2 (Arabic) 70/67. The reply box shows the count on SMS.

## Decisions (left out, to keep it simple)

| Left out | Why | If wrong |
|---|---|---|
| A new retry engine (deadlines, uncapped backoff, `uncertain` state) | 4b already retries, holds for quiet hours, never resends an unclear result, and falls back to SMS | Raise `MAX_ATTEMPTS`; add a deadline column |
| A new `call_needed` item kind | 4b's `message_problem` item already does this job (call 6) | Rename it in the UI only |
| Creating and submitting templates from the app | The Twilio console does it; the Templates page links to "Edit in Twilio" | Add a submit button |
| A public document-upload page | Not in the mockup; the message tells the family what to bring | Build the page; add `link` |
| Distribution "campaigns" | The reminder is the campaign | Separate campaign screen |
| Assigning unknown numbers by Country Manager | A number nobody knows has no country; only System Admin can see it (4b RLS) | Add a country picker |
| A paid rates plan | The free plan allows a daily fetch | Upgrade after the user approves the cost |

## Review Focus

1. **A denial undone before it's sent** never reaches the family. **Deny, undo, deny again** sends exactly one message (call 2). Task 3 tests.
2. **A distribution moved and moved back** leaves exactly one live set of reminders (call 2). Task 5 test.
3. **A household that collected already or was removed from the list** isn't reminded (call 5). Task 5 test.
4. **A reply from a number shared by two households** isn't attached to either, and assigning it doesn't move the other household's replies (calls 7 and 8). Tasks 6 and 9 tests.
5. **A free-text reply after 24 hours** is refused with a reason that says templates only. Task 7 test.

---

### Task 1: Purposes, reminder timings, per-type settings API

**Files:**
- Create: `db/migrations/0070_messaging_4c.sql`, `db/messaging-4c.test.ts`, `packages/shared/src/messaging/keys.ts`
- Modify: `packages/shared/src/schemas/messaging.ts`, `apps/api/src/modules/messaging/outbox.service.ts`, the controller serving `/api/messaging/*`, `apps/web/src/features/messaging-settings/Mappings.tsx`, `TestMessage.tsx`, `apps/worker/src/jobs/send-household-message.ts` (`type_disabled`)
- Test: `packages/shared/src/schemas/messaging.test.ts`, `packages/shared/src/messaging/keys.test.ts`, `apps/api/src/modules/messaging/type-settings.e2e.test.ts`

**Interfaces:**
- `REMINDER_TIMINGS = ['immediate','d7','d3','d2','d1'] as const`, `REMINDER_REPEATS = ['none','day','late'] as const`
- `purposeTimings(p): readonly string[]` (the mockup's options), `purposeDefaultEnabled(p): boolean` (call 1)
- `MessageTypeSettingSchema = { purpose, enabled, timing, repeat? }`: `timing` must be in `purposeTimings`; `repeat` is allowed only for `distribution_reminder`.
- Key builders: `decisionKey`, `decisionPrefix`, `reminderKey`, `reminderPrefix`, `documentKey`, `documentPrefix` (call 2).
- `OutboxService.cancelUnsent(tx, prefix, reason: 'decision_undone'|'distribution_changed'|'document_resolved'): Promise<number>` affects only rows still `queued`. 4b's claim (`queued` → `processing` in one update) means a cancel and a send can't both win.
- `GET /api/messaging/types?countryId=` returns `Array<MessageTypeSetting & { templateMapped: boolean }>`. `PUT /api/messaging/types` is audited `messaging_type_changed`.
- Migration 0070:
  - `timing` check gains `d7, d3, d2, d1`;
  - `repeat text not null default 'none'`;
  - `distributions.schedule_version int not null default 1`.
- Errors: `timing_not_allowed` (422, `allowed`), `template_not_mapped` (422, `purpose`), `repeat_not_allowed` (422).
- `SuppressReason` gains `decision_undone`, `distribution_changed`, `document_resolved`, `type_disabled`, `reminder_not_needed`, `reminder_expired` (en and ar labels).
- Removes `PHASE_4B_PURPOSES` (use `MESSAGE_PURPOSES`).

- [ ] **Step 1:** Tests:
  - `purposeTimings` is `['next_morning','immediate']` for `not_approved`, `REMINDER_TIMINGS` for `distribution_reminder`, and `['immediate','one_hour']` for `application_received`.
  - The schema rejects `repeat` on `waiting_list`.
  - GET on a fresh country returns 7 rows; the four 4c purposes are off; `templateMapped` reflects the mappings.
  - PUT `d7` on `waiting_list` → 422 `timing_not_allowed`.
  - PUT enabled with no mapping → 422 `template_not_mapped`.
  - A view-only PUT → 403.
  - Each prefix matches its keys and no other.
  - **Race:** a cancel after the worker's claim returns 0, and the row is sent. A claim after the cancel finds nothing.
  - The worker suppresses `type_disabled` for a purpose switched off after queuing.
  - The db test checks the new columns; an existing outbox row survives the migration.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Defaults live in code (no seed rows). `OutboxService.schedule` reads the same defaults.
- [ ] **Step 4:** Run the tests and `pnpm -r typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(messaging): all message types, reminder timings, per-type settings, versioned keys`.

### Task 2: "Message types" panel on the Messages page

**Files:** Create `apps/web/src/features/messages/MessageTypes.tsx`; modify `MessagesPage.tsx`, en and ar files; test `message-types.test.tsx` and the Messages visual spec.

- [ ] **Step 1:** Tests:
  - 7 types with their mockup names and triggers.
  - Invitation shows "manual" and no select.
  - The reminder shows the timing select (5 options) and the "Also" select: "no other reminder", "again on the morning of the distribution", "again on the day, and every 3 days during late collection".
  - A change calls PUT once.
  - An unmapped purpose has its switch disabled, with "No approved template is mapped. Map one under Templates."
  - "Applies to new schedules" appears under the timing select.
  - The page makes at most 2 API calls on load; if this would be a third, fold `types` into the existing settings response.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Build to the mockup's rules list (`Communications.dc.html`). The country comes from the page's picker.
- [ ] **Step 4:** Run the tests and the visual check. Expected: PASS; update snapshots.
- [ ] **Step 5:** Commit `feat(web): message types panel`.

### Task 3: Waiting list and Not approved messages

**Files:** Modify `apps/api/src/modules/families/review.service.ts` (decide and undo); create `packages/shared/src/messaging/next-morning.ts`; test `decision-messaging.e2e.test.ts`, `next-morning.test.ts`.

**Interfaces:** `nextMorning(decidedAt: Date, timeZone: string): Date` (call 3).

- [ ] **Step 1:** Tests:
  - `nextMorning` in Cairo: 08:40 → next day 09:00; 23:00 → next day 09:00; 02:00 → same day 09:00; correct on a daylight-saving change day.
  - Deny (enabled) → one `not_approved` row for the head, with key `decision:<id>:1:not_approved` and `not_before = nextMorning`.
  - Waiting list → one row at the configured timing.
  - Purpose off → no row, and the decision succeeds.
  - Deny then undo → the row is `suppressed` `decision_undone`.
  - **Deny, undo, deny** → only the `…:3:not_approved` row is live, and exactly one message is sent.
  - Undo after sending → the undo still works.
  - No living head → no row; the decision succeeds; a `message_problem` item opens if the purpose is on.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** In `decide`, queue for the head (the same query as `DigitalIdService.holders`). In `undo`, call `cancelUnsent(tx, decisionPrefix(id), 'decision_undone')`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(messaging): waiting list and not approved messages; undo cancels unsent ones`.

### Task 4: Additional document message

**Files:** Modify `apps/api/src/modules/families/documents.service.ts` (`afterMarkedMissing`, and the path that fills a missing slot); test `documents-messaging.e2e.test.ts`.

- [ ] **Step 1:** Tests:
  - Marking a general document missing queues one row with key `doc:<documentId>:1:additional_document`.
  - A second document the same day: the test states 4b's 24-hour behaviour, which stays.
  - The document is provided before the message goes out → suppressed `document_resolved`.
  - A medical document queues nothing.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Queue only for `area = 'general'`, with no document name. On fill, call `cancelUnsent(tx, documentPrefix(id), 'document_resolved')`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(messaging): additional document needed message`.

### Task 5: Distribution reminders

**Files:** Create `apps/api/src/modules/distributions/reminders.ts`; modify `distributions.service.ts` (scheduled, date change, cancel, allocation rerun), `recipients.service.ts` (add or remove while scheduled), `apps/worker/src/jobs/send-household-message.ts` (call 5), `apps/worker/src/messaging/render.ts`; test `reminders.test.ts`, `reminders.e2e.test.ts`, worker cases.

**Interfaces:**
- `reminderDates(d: { date; lateUntil }, timing, repeat, today): string[]`: dates at 09:00 local (call 4).
- `queueReminders(tx, outbox, distributionId, recipientIds?)`.
- Every invalidating change increments `schedule_version`, calls `cancelUnsent(tx, reminderPrefix(id), 'distribution_changed')`, then queues again if the distribution is still scheduled.
- New allowlist variables for `distribution_reminder` only: `date` (localized, Latin digits), `place` (location name), and `link` (the holder's digital ID, when one exists).

- [ ] **Step 1:** Pure tests:
  - date 2099-12-20: `d2`/`none` → `['2099-12-18']`; `d2`/`day` → `['2099-12-18','2099-12-20']`.
  - `d1`/`late` with `lateUntil` 2099-12-29 → `['2099-12-19','2099-12-20','2099-12-23','2099-12-26','2099-12-29']`.
  - `d7` with today 2099-12-17 → `['2099-12-17']`; `d7`/`day` with today 2099-12-20 → `['2099-12-20']`.
  - A past distribution → `[]`.

  e2e and worker tests:
  - Scheduling queues one row per waiting recipient per date.
  - Moving the date gives v2 rows only; **moving it back** gives v3 rows only, with no collision.
  - Cancelling the distribution and an allocation rerun each leave the right single set.
  - A recipient added later gets its reminders; one removed has them cancelled.
  - A collected recipient, a removed recipient, a distribution no longer scheduled, or an old version → `reminder_not_needed`.
  - Still unsent at 21:00 on its date → `reminder_expired`.
  - A failed `d2` reminder opens `message_problem`; a failure on the distribution day doesn't.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The person messaged is the head of the recipient's household, or the person the recipient row names.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(messaging): distribution reminders`.

### Task 6: Replies linked to households, Needs review, Communications thread

**Files:** Create `db/migrations/0071_replies.sql`; modify `hooks.service.ts` (`applyInbound`), `app.store_inbound_message` (new version in 0071), `review-items.ts`, `apps/web/src/features/review/MessagingItems.tsx`, `apps/web/src/features/beneficiaries/MessagingBlock.tsx`; test `replies.e2e.test.ts` and web tests.

**Interfaces:**
- `inbound_messages` gains `household_id` and `person_id`. Review kind `reply` is added: one open item per household.
- `GET /api/households/:id/thread?countryId=&cursor=` returns outbound and inbound merged, newest first, with cursor `(at, id)`.

- [ ] **Step 1:** Tests:
  - A one-person number → linked, `reply` item opened; a second reply → the same item.
  - Two members of the same household share the number → linked, person = head.
  - A number in two households → not linked.
  - STOP is handled as in 4b, with no `reply` item.
  - The thread is in order across a page boundary.
  - Another country's user gets no access (RLS).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. MessagingBlock becomes the thread, with replies as incoming bubbles. Needs review gets a "New reply" card.
- [ ] **Step 4:** Run, including the visual specs. Expected: PASS; update snapshots.
- [ ] **Step 5:** Commit `feat(messaging): family replies on the household thread and in Needs review`.

### Task 7: Staff replies (free text within 24 hours)

**Files:** Modify `outbox.service.ts` (`queueReply`), a households/messaging route, `packages/messaging` port (`send` takes `{ contentSid, contentVariables } | { body }`), `twilio-fetch.ts`, `twilio-fake.ts`, `send-household-message.ts`, `MessagingBlock.tsx`; test `reply-send.e2e.test.ts`, worker and port cases, web test.

**Interfaces:**
- `POST /api/households/:id/replies` `{ countryId, inboundId, body (1..1000) }` → `{ outboxId, quietHoursWarning, segments }`.
  - It goes to the number and channel of that reply.
  - `inboundId` must belong to that household (404 otherwise).
  - The row has `template = 'free_text'` and is exempt from the 24-hour same-template rule.
  - Audited `reply_sent` with the outbox id and length, not the body.
- Errors (en and ar):
  - `reply_window_closed`: "The family's last message on this number was more than 24 hours ago. Only an approved template can be sent now."
  - `number_opted_out`: "This number replied STOP. It can't be messaged until it sends START."

- [ ] **Step 1:** Tests:
  - Within 24 h → the worker sends `Body` with no ContentSid.
  - At 24 h + 1 min → 422 `reply_window_closed`.
  - A reply queued at 23 h 59 min but first attempted after 24 h → `failed` `reply_window_closed`, shown on the thread.
  - A STOP'd number → 422.
  - 21:00–07:00 → `quietHoursWarning: true`, sent at once.
  - 700 Arabic characters on SMS → `segments: 11`, and the budget reserves 11.
  - The staging allowlist still refuses other numbers.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The reply box sits under the latest incoming bubble while the window is open, showing the hours left and the segments on SMS. Outside the window it shows the refusal text. In quiet hours a warning line shows above Send.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(messaging): staff free-text replies inside the 24-hour window`.

### Task 8: Reply media copied to S3, deleted from Twilio

**Files:** Create `db/migrations/0072_inbound_media.sql`, `db/inbound-media.test.ts`, `apps/worker/src/jobs/inbound-media.ts`; modify `hooks.service.ts` (queue the job in the same transaction when `NumMedia > 0`), the port (`fetchMedia`, `deleteMedia`), the thread endpoint, and `GET /api/inbound-media/:id/url`; test `inbound-media.test.ts` and an API case.

**Interfaces:**
- `inbound_media (id, inbound_id, n, country_id null, s3_key null, content_type, size_bytes, refused text null, unique (inbound_id, n))`, with RLS like `inbound_messages`.
- S3 key `inbound/<inboundId>/<n>` in the documents bucket, with no country in the path.
- Allowed types: jpeg, png, pdf, ogg, mpeg audio, up to 10 MB. Anything else is recorded as refused and still deleted from Twilio.

- [ ] **Step 1:** Tests:
  - An image → written to S3, then deleted from Twilio once.
  - A failed S3 write → no delete; the job retries.
  - A retry after the write → no second row, and the delete happens.
  - A refused type → not kept, deleted, and the thread shows "Attachment not kept (type not allowed)".
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The S3 write always comes before the Twilio delete.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(messaging): reply media kept in S3, removed from Twilio`.

### Task 9: Assign shared and unknown numbers

**Files:** Modify `messages.service.ts` (+ controller) and `MessagesPage.tsx` ("Replies to assign"); test `assign.e2e.test.ts` and a web test.

**Interfaces:**
- `PUT /api/messaging/inbound/:id/household` `{ countryId, householdId, personId, alsoInboundIds?: string[] }`.
  - It links that reply plus only the named earlier replies (call 8), sets the country on them and their media, opens the `reply` item, and is audited `inbound_assigned`.
  - Errors: 422 `person_not_in_household`, 422 `household_country_mismatch`.

- [ ] **Step 1:** Tests:
  - Shared number → only that reply is linked.
  - With `alsoInboundIds` → those are linked too.
  - View-only → 403.
  - A System Admin assigns an unknown-number reply with an image to Gaza → a Gaza Case Worker can see both.
  - A household from the wrong country → 422.
  - Web: earlier replies are unticked for a shared number and pre-ticked for an unknown one.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. A small table (number, time, text) with a household dropdown that reuses the Beneficiaries search.
- [ ] **Step 4:** Run. Expected: PASS; update snapshots. The page still makes at most 2 API calls on load.
- [ ] **Step 5:** Commit `feat(messaging): assign replies from shared and unknown numbers`.

### Task 10: Daily rates feed (proposed rates)

**Files:** Create `apps/worker/src/jobs/rates-feed.ts`, `db/migrations/0073_rates_feed.sql`, `db/rates-feed.test.ts`; modify `apps/worker/src/boss.ts` (`30 6 * * *` UTC), `infra/scripts/render-env.sh` (optional `OXR_APP_ID` from `/bms/oxr-app-id`), `packages/shared` (`feedMetalUsdPerGram`); test `rates-feed.test.ts`, `metal.test.ts`.

**Interfaces:**
- `feedMetalUsdPerGram(x) = (1 / x) / 31.1034768` (spec §7).
- FX: `usd_per_unit = 1 / rates[cur]` for EGP, ILS and JOD.
- `app.propose_feed_rate(p_date, p_currency, p_usd)` is security definer and granted to the worker. It inserts only when no row of any source exists for that date and currency, so running twice adds nothing.
- No key → logs `rates_feed.off` and stops. A failed fetch → logs `rates_feed.failed`. A missing symbol → skipped and logged.

- [ ] **Step 0:** Check Open Exchange Rates' current free plan for XAU/XAG and `symbols`, and record the result. If metals aren't included, propose FX only (no paid plan without approval).
- [ ] **Step 1:** Tests:
  - The fake response `{ EGP: 50, ILS: 3.6, JOD: 0.709, XAU: 0.0005, XAG: 0.04 }` → 5 proposed rows; EGP = 0.02, and XAU is correct to 10 decimals.
  - An existing manual EGP row → EGP is skipped.
  - Running twice → still 5 rows.
  - No key → no fetch.
  - The existing day-confirm still blocks a gold-to-silver ratio outside 30–150.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The date is the response timestamp's UTC date. The key never appears in logs.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(rates): daily feed proposes FX and metal rates for Finance to confirm`.

### Task 11: Dashboard row "Call needed – messages off"

4a is on `main`. This is the row 4a left to this phase.

**Files:** Create `db/migrations/0074_report_message_problems.sql`; modify `db/reporting.test.ts`, `packages/shared/src/schemas/reporting.ts` (`attention.messageProblems`), `apps/web/src/features/dashboard/Attention.tsx`, en and ar files, the dashboard visual spec.

- [ ] **Step 1:** Tests:
  - `app.report_figures` counts households with an open `message_problem` item.
  - `combineFigures` sums it.
  - The panel shows "Call needed – messages off" with the count, linking to `/review?kind=message_problem`, and hides it at 0.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with `create or replace function` (copy 0044's body and extend it).
- [ ] **Step 4:** Run, with the visual check. Expected: PASS; update snapshots.
- [ ] **Step 5:** Commit `feat(dashboard): call needed row`.

### Task 12: Staging check

- [ ] Full suites: API, worker, web unit, visual, infra, typecheck, lint, i18n.
- [ ] Deploy to staging (fake mode) **with the user's approval**, then check:
  - The four new types are off after deploy, and can't be switched on without a mapped template.
  - Deny + undo → nothing sent. Deny + undo + deny → one row queued for 09:00 tomorrow.
  - A distribution 3 days out with `d2` + `day` → 2 rows per recipient; move the date and back → still 2 live rows.
  - The fake set to fail permanently → a "Call needed" count on the dashboard and an item in Needs review.
  - A fake inbound reply → thread and Needs review; the reply box sends.
- [ ] The rates feed stays off until a free Open Exchange Rates key is saved to `/bms/oxr-app-id`.
- [ ] Live checks go to the user's 2 numbers only, with the user's go-ahead, once the WhatsApp templates for these purposes are approved and mapped.
