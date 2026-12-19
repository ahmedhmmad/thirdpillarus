# Phase 3d status and sequencing

Phase 3d is in progress. See `2026-12-18-bms-phase-3d-field-extended.md` for the implementation plan.

## Roadmap dependency

The December 18 completion brief on `feat/3c-followups` permits Phase 3d work in parallel with Phase 4b. Reserve migrations starting at 0090. Integrate the head and spouse card contract after Phase 4b lands and rerun both classifiers against the shared vectors.

## Present groundwork

- iOS project configuration, platform registration, Keychain options, permission strings, callback scheme, and app-switcher privacy cover are present on this branch.
- A fake-platform registration test and device test results note are included.
- No iOS/Xcode build or physical iOS device test was run; this Windows host has no Xcode environment.
- The package response can carry a separately signed, distribution-scoped staff credential. The phone checks its signature and expiry. A loopback test exercises pinned TLS, local roster checks, transactional queue writes, conflicting retries and duplicate reporting. It uses a temporary test certificate.
- An assigned Android lead can register a per-distribution certificate fingerprint and start or stop hosting. OkHttp TLS generates the certificate on the host. The key stays in platform secure storage. Migration 0090 stores only the public pin and assignment. The shared package schema adds optional hub metadata to the first signed chunk. The relay requires the registered device and a valid scanner credential.
- For a device test, enable the Android hotspot, register the hub online and download fresh scanner packages after registration. Join the hotspot on the scanners. The Android scanner tries the Wi-Fi gateway on port 38443 when the API gives no answer. It retains a copy of an acknowledged handover under the original UUID. A duplicate reports the original staff member and time.
- Test backup takeover, receipt recovery across process death, delayed uploads, iOS discovery and three-phone operation before deployment. Takeover is blocked until supervisor approval is implemented. The host currently requires the Android hotspot to be enabled manually.
- All 114 field API tests passed across 12 files with the WSL host override and serial test files. The Phase 3d Flutter suite passed 480 tests with two skips.
- Supervisor PIN, offline assistance logging, held-trust offline journals, and in-app family photos/documents remain pending.
- Two card holders are excluded until Phase 4b is merged, per the completion brief dependency.
- The owner approved restricted queue-only sign-in on December 19. Implementation and access-control tests are pending.

## Required next steps

1. Verify staff assignment, expiry, duplicate handling and recovery against the API and two phones.
2. Continue the feature sequence in the Phase 3d plan.
3. Obtain owner approval before incurring macOS CI costs.
4. Implement and test Phase 3d in its own branch, then validate iOS builds and critical device journeys on macOS/iOS hardware.

This status note does not authorize a merge, deployment, cloud access, or release.
