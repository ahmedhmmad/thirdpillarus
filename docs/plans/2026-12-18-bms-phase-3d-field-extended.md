# BMS Phase 3d: Field App Extended Features Plan

**Branch:** `feat/phase-3d-field`, based on `origin/main`. Phase 3c must be merged before a release PR; the current follow-ups PR is separate.

**Goal:** Extend the offline-first field app with hub-assisted duplicate prevention, local supervisor overrides, offline assistance and held-trust journals, encrypted family documents, and iOS support. Keep collection events auditable and idempotent across retries, app restarts, country changes, and network loss.

**Scope:** The seven features listed in the 2026-12-18 field app completion brief. Queue-only sign-in is excluded pending owner approval. The two-card-holder flow depends on Phase 4b and must be rebased onto its merged contract before implementation. No additional paid services or AWS access.

**Rules:** TDD per repository policy. Each feature needs app and server tests. Shared schema, scan and migration changes need an explicit PR rationale. Existing migrations are immutable; use the next free number at or above `0090` after checking `origin/main`. Keep Arabic and English strings paired. Test data only. Do not deploy or access AWS.

## Implementation order

1. **Hub protocol and duplicate prevention.** First write protocol and integration tests for certificate issuance, distribution-scoped staff tokens, joining, hub loss, replay, and duplicate scans from separate phones. Define the signed messages and replay/idempotency rules before implementation. Add the API contracts and tables in a new migration; implement the hub service and app transport. Require the second scan to return the recorded collector and time. Test clock skew, expired certificates, wrong-distribution tokens, reconnects, and interrupted handovers.
2. **Supervisor PIN and country controls.** Specify PIN provisioning, salted hash storage, attempt limits, lockout, and offline verification. Test wrong PIN, lockout, app restart, country policy refresh, and override audit records. Add bilingual refusal text and country settings.
3. **Offline assistance logging.** Reuse Phase 3a assistance categories and validation. Write schema/service/app tests for offline creation, idempotent sync, conflict handling, and neutral UI wording.
4. **Held-trust handovers.** Read the ledger rules in the design spec first. Write accounting and sync tests demonstrating journals remain held until an authorized decision, including duplicate retries and rejection. Implement server ledger transitions before enabling app queueing; never post held journals as ordinary collections.
5. **Family images and documents.** Test encrypted local storage, image resizing, metadata removal, interrupted upload, retries, and the existing collection-files path. Keep files in private app storage and avoid gallery export.
6. **Two household card holders.** Wait for Phase 4b to merge. Rebase on `main`, then consume its head/spouse card-holder contract without changing its semantics. Add vectors and tests proving either card resolves to the same household entitlement while preserving the scanned card holder as collector.
7. **iOS support.** Configure bilingual camera/photo and Face ID permission text, the `us.thirdpillar.field` redirect, SQLCipher, keychain accessibility, and app-switcher privacy. Validate on iOS 15+ simulator and a real device when available. Add iOS CI only after the owner decides whether a macOS runner cost is acceptable.

## Verification and completion

- For each feature: failing test first, focused server and app suites, then relevant shared/i18n and full checks.
- Database suites run one at a time with `--maxWorkers=2`, only when the owner confirms Podman is free.
- Device coverage: three-phone hub, network loss during sync, app kill during handover, SQLCipher rekey, camera scan, and privacy screen behavior. Record devices and results in `docs/plans/2026-12-18-field-device-test-results.md`.
- Run Flutter golden tests for both languages and review changed images by eye. Run the full CI commands before each PR.
- Keep the open Country Manager queue-only sign-in ruling documented until the owner decides.
- Submit one Phase 3d PR to `main`; do not merge it.

## Owner decisions and dependencies

- Confirm queue-only sign-in before adding it; it is outside this plan's implementation.
- Phase 4b must merge before two-card-holder support is implemented.
- Decide whether a macOS CI runner is acceptable before adding iOS CI.
- Arabic app display name, iOS team ID, distribution channel, privacy-policy URL, and support contact are store-release inputs and are not guessed here.
