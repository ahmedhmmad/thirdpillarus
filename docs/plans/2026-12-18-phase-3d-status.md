# Phase 3d status and sequencing

This branch contains preliminary iOS platform groundwork only. It is not the Phase 3d feature implementation.

## Roadmap dependency

The implementation roadmap orders the work after Phase 3c as Phase 4b, Phase 4c, Phase 3d, then Phase 5. Phase 3d depends on merged Phase 3c and is scheduled after Phase 4c. At the time this status was written, Phase 4b had a remote branch, but Phase 4c had no plan or implementation branch in the checkout. Do not start the feature implementation until its prerequisites are merged and the 3d plan is written against the resulting code.

## Present groundwork

- iOS project configuration, platform registration, Keychain options, permission strings, callback scheme, and app-switcher privacy cover are present on this branch.
- A fake-platform registration test and device test results note are included.
- No iOS/Xcode build or physical iOS device test was run; this Windows host has no Xcode environment.
- Hub mode, distribution-scoped staff tokens, supervisor PIN, offline assistance logging, held-trust offline journals, and in-app family photos/documents are not implemented here.
- Two card holders are excluded until Phase 4b is merged, per the completion brief dependency.
- Queue-only sign-in is excluded pending the owner decision recorded in `2026-12-15-phase-3c-rulings.md`.

## Required next steps

1. Complete and merge Phase 4b and Phase 4c in roadmap order.
2. Write the Phase 3d implementation plan against the merged contracts and schema.
3. Obtain any open owner decisions, including the queue-only sign-in ruling and macOS CI cost approval.
4. Implement and test Phase 3d in its own branch, then validate iOS builds and critical device journeys on macOS/iOS hardware.

This status note does not authorize a merge, deployment, cloud access, or release.
