# Prompt for the second agent: finish the field app and prepare the store releases

Copy everything below the line into the other agent. It assumes the agent works in this repository with `AGENTS.md` at the root.

---

You are finishing the **Third Pillar BMS field app** (`apps/field`, Flutter package `bms_field`, app id `us.thirdpillar.field`). Staff use it at aid distributions to sign in, download a distribution, scan family cards (QR), confirm the handover with a signature or photo, and work fully offline, syncing later. The core (Phase 3c) is built and merged. You will finish the follow-ups, build the extended features (Phase 3d), apply the new design from Figma, make iOS work, and prepare Android and iOS release builds ready for the stores.

## Isolation rules (binding: another agent works on this same PC)
- **Your folder is `F:\tp-field` only.** It is a full clone of the repo, on branch `feat/3c-followups`. Never read or write:
  - `F:\ThirdpillarUS` (the owner's folder; it holds untracked files git cannot restore);
  - `F:\tp4b` (Phase 4b, the other agent);
  - `F:\tp3c-fu` (removed; see below).

  Cloud alternative: clone `https://github.com/ahmedhmmad/thirdpillarus` and check out `feat/3c-followups`.
- **Git:** push only branches you created (`feat/3c-followups` and the ones named below). Never push to `main` or `feat/phase-4b-reach`. Never force-push a branch you did not create. Never merge a PR.
- **Podman is shared with the other agent's tests** (one 2 GiB VM):
  - never restart, stop, reset or reconfigure the Podman machine;
  - never remove containers or images you did not start;
  - run DB/API tests only when the owner says the machine is free. If a DB test can't connect, first check `TESTCONTAINERS_HOST_OVERRIDE` (see below); if that doesn't fix it, stop and ask. Don't fix Podman yourself.
- **Flutter:** never change the Flutter SDK version or run `flutter upgrade`. Keep the caches on D:, as below.
- **No AWS:** you have no AWS access and must not use any AWS profile or the AWS CLI. Ask the owner for any staging check.
- **No secrets:** never read or copy any credentials file outside your folder (`.aws`, `.ssh`, `.config/gh`, keystores).

## If you are resuming (folder moved on 2026-12-18)
- `F:\tp3c-fu` no longer exists. Continue in **`F:\tp-field`**.
- Your uncommitted 3c follow-up work from `F:\tp3c-fu` was moved here unchanged. It is 17 modified files:
  - country id per package: `db.dart`, `tables.dart`, `downloader.dart`, `changes_puller.dart`, `distribution_info.dart`, `family_screen.dart`, `scan_screen.dart`;
  - `QueueSender._forced`: `queue_sender.dart`;
  - their tests, and `infra/test/render-env.test.ts`.
- Before continuing:
  1. `git status` and `git diff`: review your moved work.
  2. Run the field tests: `export PUB_CACHE=D:/flutter-cache/pub GRADLE_USER_HOME=D:/flutter-cache/gradle; D:/flutter/bin/flutter test` in `apps/field`.
  3. Commit the follow-ups in small commits, then continue with the brief.
- A spare copy of that work is at `F:\tp3c-fu-wip-backup.patch`. If your files are missing, `git apply F:\tp3c-fu-wip-backup.patch` in `F:\tp-field` restores them. Do not delete that file; the owner will.

## Where you are (state on 2026-12-18)
- **GitHub state:**
  - `main` = `93f1821`: Phases 1–3c merged; the 3c field app is in `apps/field`.
  - `feat/3c-followups` (pushed) = `main` plus `AGENTS.md`, the follow-ups brief and these two prompts. Start from here.
  - Phase 4b is on `feat/phase-4b-reach` (pushed as a backup, still being built; not merged). Read only; never push to it.
- **Staging:** 3c is deployed. The field config endpoint is `https://app.thirdpillar.us/api/field/config` (it needs sign-in), and `/bms/field-app-min-version` = `0.0.0`. You have no AWS access and need none; ask the owner for any staging check.
- **Tests on this machine:**
  - DB/API tests need Podman (see the isolation rules). Podman runs in WSL, so containers are **not** reachable on localhost: a PostgreSQL "connection refused" means this setting is missing, not that Podman is broken. In every shell that runs DB/API tests, set it first:
    - Git Bash: `export TESTCONTAINERS_HOST_OVERRIDE=172.24.112.80`
    - PowerShell: `$env:TESTCONTAINERS_HOST_OVERRIDE = "172.24.112.80"`
    - Run vitest with `--maxWorkers=2`.
    - If connections are still refused, read the current address (read-only, allowed): `podman machine ssh -- ip -4 addr show eth0`, and use that IP. Only if that also fails, stop and ask the owner.
  - Use `npx -y pnpm@9` for the JS side.
- **Before each PR:** pull `main` (`git fetch && git rebase origin/main`), push your branch, then open the PR. Never merge it.

## Read first, in this order
1. `AGENTS.md`: the working rules. They bind you, especially no merging, no editing applied migrations, and shared contract files need a PR note.
2. `docs/plans/2026-12-17-phase-3c-followups-brief.md`: four small tasks. **Do these first.**
3. `docs/plans/2026-12-15-bms-phase-3c-field-app.md` and `docs/plans/2026-12-15-phase-3c-rulings.md`: how the app works today and why.
4. `docs/plans/2026-12-08-bms-implementation-roadmap.md`: the 3d row lists the extended scope.
5. `docs/plans/2026-12-07-third-pillar-bms-design.md`: the product spec. Read the field app, offline and distribution sections.
6. The Figma file for the app, once the design is done. The design brief is `docs/plans/2026-12-18-field-app-figma-prompt.md`.

## Parallel work: avoid collisions
Another agent is building Phase 4b (messaging, public pages, digital IDs) on branch `feat/phase-4b-reach` at the same time.
- Work on your own branches from `main`: `feat/3c-followups` (already exists, with AGENTS.md and the brief), then `feat/phase-3d-field`, then `feat/field-design`, then `feat/field-release`. One PR each. **Never merge**; the owner merges.
- **Database migrations:** if 3d needs server tables, number your migrations from **`0090`** upward (`0090_…`, `0091_…`). Phase 4b keeps below 0090. Never edit an existing migration.
- **Shared contract files** need a PR note and must stay backward compatible: `packages/shared/src/scan.ts`, `scan-vectors.json`, `packages/shared/src/schemas/*`, and `apps/field/lib/scan/classify.dart`.
  - Phase 4b adds a new token kind `digital` that scans like `family` and carries a card holder (head or spouse). If you touch the classifier, rebase on `main` after 4b merges and keep its vectors passing.
- Do not touch `apps/api/src/modules/messaging`, `public`, `invitations`, or the web `features/public` folder.

## Work in this order (each step = its own commits, tests green before moving on)

### A. The 3c follow-ups
Do the brief's tasks 1–3: country id per package, the `QueueSender._forced` leak, and `FIELD_ONLINE_TIMEOUT_MS`. Task 4 (the device run) is folded into step E below.

### B. Phase 3d: extended field features (server + app)
Write a short plan first, in the house style, at `docs/plans/<date>-bms-phase-3d-field-extended.md`. Each feature needs tests on both server and app. Stop and ask the owner before building anything not listed here. The scope, from the roadmap:
1. **Local network (hub) mode.** One phone acts as a hub for a distribution and others scan through it offline across phones. It uses a per-distribution certificate and distribution-scoped staff tokens.
   - The goal: one household cannot collect twice even when no phone has internet.
   - A second scan of an already-collected household must show "Already collected", with who and when.
2. **Supervisor PIN** for overrides on the phone, plus the country settings "Hub required" and "Supervisor PIN".
3. **Logging assistance offline.** This reuses the Phase 3a assistance rules.
4. **Held-trust handovers offline.** A held journal stays held in the ledger until someone decides on it; read the ledger rules in the spec.
5. **Taking family photos and documents in the app.** They are encrypted at rest and uploaded through the existing collection-files path.
6. **Two card holders per household** (head and spouse cards, from Phase 4b). Scanning either card is the same household entitlement, and the collector recorded is the card holder.
7. **The open 3c decision:** a Country Manager cannot send another staff member's queue from their phone. Implement the recommended "queue-only sign-in" only if the owner confirms it; otherwise list it as open.

### C. Apply the Figma design
- Match every screen to the Figma frames in English (LTR) and Arabic (RTL). Use the design tokens already in `apps/field/lib/theme.dart`. Change them only if Figma changes them, and keep them in sync with the web tokens.
- Update the golden tests:
  - Windows goldens live in `test/goldens/`; Linux goldens are in `test/goldens/linux/` and are drawn by CI.
  - Read `test/flutter_test_config.dart` first.
  - Check every changed golden by eye before committing it.
- Keep accessibility:
  - 48 dp touch targets;
  - text scaling to 200% without clipping;
  - TalkBack and VoiceOver labels on every control;
  - contrast AA.

### D. iOS
- Make the app build and run on iOS 15+:
  - camera and photo permission strings (en and ar);
  - Face ID string for `local_auth`;
  - `flutter_appauth` redirect scheme;
  - SQLCipher on iOS;
  - secure storage with keychain accessibility "after first unlock, this device only";
  - screenshot protection equivalent to Android FLAG_SECURE (blur on app switcher).
- Add iOS to CI only if a macOS runner is acceptable. That is a cost question for the owner; otherwise document the manual build steps.

### E. Device and integration testing
- Run `flutter test integration_test` on an Android emulator **and** a real Android phone. Do the same on the iOS simulator and an iPhone if you have one.
- Cover: camera scanning, the SQLCipher rekey, FLAG_SECURE, real network loss mid-sync, hub mode with 3 phones, and app kill during a handover.
- Write the results to `docs/plans/<date>-field-device-test-results.md`, with what passed, what failed and on which device.

### F. Store release preparation (do NOT publish)
Prepare everything so the owner can upload. **You must not upload to Google Play or App Store Connect, create store accounts, or buy anything.**
- **Versioning:** set `version:` in `pubspec.yaml` to the first release (e.g. `1.0.0+1`) and document the bump rule.
- **App identity:**
  - name "Third Pillar Field" (en) and its Arabic name, from the owner or the Figma file;
  - adaptive Android icon and iOS icon set, generated from the Figma icon frame (for example with `flutter_launcher_icons` as a dev dependency);
  - splash screen.
- **Android:**
  - release signing reads an upload keystore from `key.properties`, which is **git-ignored**. Never commit a keystore or a password;
  - write the steps to create the keystore in a runbook;
  - `minSdk`/`targetSdk` per current Play requirements;
  - R8/ProGuard rules tested in a release build;
  - build an **AAB** with `flutter build appbundle --release`;
  - check the Play Data safety answers against what the app really collects.
- **iOS:**
  - bundle id `us.thirdpillar.field`, unless the owner says otherwise;
  - signing set to the owner's team, a placeholder until they give it;
  - `PrivacyInfo.xcprivacy` privacy manifest;
  - export compliance: the app uses encryption, so document the answer;
  - build an **IPA** or archive with `flutter build ipa --release`, which needs macOS. If you have no Mac, prepare everything and document the steps.
- **Store listing drafts** in `docs/store/`, in en and ar:
  - short and full description, using neutral wording only (staff tool, no aid or amount claims);
  - screenshots per required size, taken from the app with **fake data only**;
  - a privacy policy text for the owner's lawyer to review;
  - support URL and email placeholders;
  - content rating answers.
- **Distribution choice.** This is an internal staff app, so write a short note for the owner comparing:
  - a public listing;
  - Google Play private/managed app or closed testing track;
  - Apple Business Manager custom app, or TestFlight for staff.
  Recommend one; the owner decides.
- **Runbook** `docs/runbooks/field-app-release.md`: build, sign, upload, staged rollout, how to force an update through `/bms/field-app-min-version`, and how to roll back.

## Rules that are easy to break
- **Never commit secrets:** no keystores, passwords, signing certificates, `key.properties`, `.p8`/`.p12` files, or real tokens.
- **No real family data** anywhere: tests, screenshots or store images.
- Every refusal the user sees says **why** and **who or what is needed**, in English and Arabic. Every string goes in both `app_en.arb` and `app_ar.arb`.
- Offline first: nothing the user does may be lost when the network drops or the app is killed.
- No new paid service or recurring cost without the owner's approval. That includes a macOS CI runner, Firebase, and crash-reporting SaaS.
- Flutter on this machine: `export PUB_CACHE=D:/flutter-cache/pub GRADLE_USER_HOME=D:/flutter-cache/gradle`, then `D:/flutter/bin/flutter`. Keep build caches on D:.

## What to hand back at the end
1. The PR list with what each contains.
2. Test results: unit, golden, integration and device, with the devices used.
3. The release artifacts' local paths (AAB, IPA if built), with SHA-256 checksums. Do not upload them.
4. The open decisions for the owner: distribution channel, Arabic app name, iOS team id, privacy policy URL, the queue-only sign-in decision, and macOS CI.
5. What is still missing before submission, as a checklist.
