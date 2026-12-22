# Brief: Phase 3c follow-ups (for a second coding agent)

**Branch:** `feat/3c-followups`, created from `main` at 93f1821, where Phase 3c is merged and deployed to staging.
**Read first:** `AGENTS.md` (repository rules), then:
- `apps/field/README.md`;
- `docs/plans/2026-12-15-phase-3c-rulings.md` (why the app works as it does);
- §6 of the spec `docs/plans/2026-12-07-third-pillar-bms-design.md` (field app and offline scanning).

**Who else is working:** another agent is building Phase 4b on `feat/phase-4b-reach`, mostly in `apps/api`, `apps/worker`, `apps/web`, `db/migrations` and `infra/lib`. Stay inside the files each task names. If you must touch a shared file, say so in the PR.

**Deliverable:** one PR to `main` with Tasks 1–3 as separate commits (Task 4 only if you can run it). Do not merge it.

---

## Task 1 — Remember each downloaded package's country

**Problem (parked in the 3c final review):**
- A staff member with access to two countries can switch country on the distributions screen.
- `ChangesPuller` (`apps/field/lib/sync/changes_puller.dart`, `start()` and `pullAll()`) pulls changes for **every** activated package, but sends the **current** country in `x-country-id`.
- So after a switch, packages from the other country get refused by the server and stop receiving changes (revocations, wipes, removed recipients) until the person switches back. The 24-hour "out of date" banner then shows on them.
- That delays revocations and wipes for that country on that phone.

**Change:**
1. Add a nullable `countryId` text column to `Distributions` in `apps/field/lib/data/tables.dart`.
   - Raise `schemaVersion` in `lib/data/db.dart` from 7 to 8.
   - Add an `if (from < 8)` step that adds the column. Follow the existing `onUpgrade` steps.
   - Update the migration test (`test/data/migration_test.dart`) so v7 → v8 keeps existing rows.
2. `Downloader` (`lib/sync/downloader.dart`) already knows the `countryId` it downloads for (line ~79). Store it on the row it writes.
3. `ChangesPuller.pull()` uses `row.countryId` for `x-country-id`.
   - Only a legacy row with `countryId` null falls back to the current country, which is today's behaviour.
   - `beforePull` keeps receiving the current country.
4. Check every other place that sends `x-country-id` for a **package's** data rather than for the current screen:
   - `lib/sync/file_uploader.dart:156` already uses the row's country;
   - `lib/scan/scan_service.dart:107`, `lib/handover/confirm.dart:226`.

   A scan or handover always happens inside one package. If those use the session's country, make them use the package's country, and say so in the PR.

**Tests (write them first):**
- After a switch from country A to B, a pull for a package downloaded under A sends `x-country-id: A`.
- A legacy row with no country uses the current country.
- A wipe received for country A's package while B is current still wipes that package.
- The upgrade from v7 keeps rows and leaves `countryId` null.

## Task 2 — `QueueSender._forced` can stay set

**Where:** `apps/field/lib/sync/queue_sender.dart`, `flush()` (line ~125) and `_run()` (line ~133).

**Problem:**
- `flush(force: true)`, called while a send is running, sets `_forced = true` and `_dirty = true`.
- If the running loop then ends on a network error, the `do … while` stops without consuming `_forced`. It stays `true`, so the **next ordinary** flush is sent forced: it tries to send even when the phone believes it is offline.
- The effect is small (one extra attempt while offline), but the flag should not leak.

**Change:** a forced request applies to the round that follows it and is cleared when `_run()` ends. The simplest form is to reset `_forced` in the `whenComplete` that clears `_current`. Keep the documented meaning of `force` in the method comment.

**Tests:**
- A forced flush asked for during a send that ends on a network error does not make the next unforced flush forced.
- A forced flush asked for during a send that succeeds still runs one more forced round, as today.

## Task 3 — Let `FIELD_ONLINE_TIMEOUT_MS` be set on the server

**Problem:**
- The API reads `FIELD_ONLINE_TIMEOUT_MS` (`apps/api/src/config.ts:41`, tested in `config.test.ts`).
- The deploy script `infra/scripts/render-env.sh` never writes it, so the server always uses the default.

**Change:**
- In `render-env.sh`, read an **optional** SSM parameter `/bms/field-online-timeout-ms`. Use the existing `opt` helper; see how `/bms/field-app-min-version` is handled.
- If it is set, check it is a positive whole number, otherwise exit with a clear message as the script does for other values. Write it into `api.env`.
- If it is not set, write nothing, so the default stays.
- Add a line for it in `docs/runbooks/first-deploy.md` where the other optional field parameters are listed.
- Infra script tests, if the existing ones cover `render-env.sh` (`infra/test`): add cases for set, unset and invalid.

**Do not** create the SSM parameter; that is the owner's job.

## Task 4 — Device run (only if you have an Android device or emulator; otherwise skip and say so)

**What it is:** the 3c app has never run on a real device. If one is available to you:
1. Build with the staging settings in `apps/field/README.md` ("Run against staging"). The owner gives you the four `--dart-define` values; never commit them.
2. Run `flutter test integration_test` on the device.
3. By hand, check and report:
   - the camera scan;
   - the app lock;
   - screenshots blocked (FLAG_SECURE);
   - airplane mode during a handover, then reconnect;
   - the database key change after sign-out and sign-in.

**Report only.** Put findings in the PR as a checklist. Don't fix device-only bugs in this PR unless they are one-line and obvious.

## Out of scope (do not do)

- **The Country Manager queue sign-in:** a Country Manager cannot send another staff member's queue from that phone. The owner hasn't decided on it yet.
- Anything in `apps/api`, `apps/worker` or `apps/web` beyond what Task 3 names.
- Release signing, store listing, iOS.
- Phase 3d features.

## Checks before opening the PR

- From `apps/field`, with `PUB_CACHE` and `GRADLE_USER_HOME` set off drive C:, run:
  1. `flutter pub get`
  2. `dart run build_runner build`
  3. `dart format --set-exit-if-changed .`
  4. `flutter analyze`
  5. `flutter test`

  All must be clean.
- From the root: `npx -y pnpm@9 run typecheck` and `npx -y pnpm@9 run lint`.
- For Task 3, the infra tests: `npx vitest run infra`.
- No screen changes are expected. If a golden image changes, explain why in the PR.
