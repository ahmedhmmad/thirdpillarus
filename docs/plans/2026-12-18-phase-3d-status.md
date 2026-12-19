# Phase 3d status and sequencing

Phase 3d is in progress. See `2026-12-18-bms-phase-3d-field-extended.md` for the implementation plan.

## Roadmap dependency

The December 18 completion brief on `feat/3c-followups` permits Phase 3d work in parallel with Phase 4b. Reserve migrations starting at 0090. Integrate the head and spouse card contract after Phase 4b lands and rerun both classifiers against the shared vectors.

## Present groundwork

- iOS project configuration, platform registration, Keychain options, permission strings, callback scheme, and app-switcher privacy cover are present on this branch.
- A fake-platform registration test and device test results note are included.
- No iOS/Xcode build or physical iOS device test was run; this Windows host has no Xcode environment.
- The package response can carry a separately signed, distribution-scoped staff credential. The phone checks its signature and expiry. A loopback test exercises pinned TLS, local roster checks, transactional queue writes, conflicting retries and duplicate reporting. It uses a temporary test certificate.
- Production certificate provisioning, hub controls, scanner routing, retention on the scanning phone and end-to-end recovery remain pending. The receiver is not enabled in the app. The API relay requires an assigned lead with access to the originating device and a still-valid credential. Delayed uploads after expiry need the original phone.
- All 111 field API tests passed across 12 files with the WSL host override and serial test files, including the package and relay tests. The Flutter suite passed 474 tests with two skips. Physical multi-phone verification remains pending.
- Supervisor PIN, offline assistance logging, held-trust offline journals, and in-app family photos/documents remain pending.
- Two card holders are excluded until Phase 4b is merged, per the completion brief dependency.
- Queue-only sign-in is excluded pending the owner decision recorded in `2026-12-15-phase-3c-rulings.md`.

## Required next steps

1. Verify staff assignment, expiry, duplicate handling and recovery against the API and two phones.
2. Continue the feature sequence in the Phase 3d plan.
3. Obtain any open owner decisions, including the queue-only sign-in ruling and macOS CI cost approval.
4. Implement and test Phase 3d in its own branch, then validate iOS builds and critical device journeys on macOS/iOS hardware.

This status note does not authorize a merge, deployment, cloud access, or release.
