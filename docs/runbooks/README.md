# Runbooks

| Runbook | Use it when |
|---|---|
| `production-launch.md` | **Going live**: the ordered list from an empty account to the first office, with who, cost, check and undo |
| `field-app-release.md` | Signing and building the phone app; the test app and the production app on one phone |
| `first-deploy.md` | Setting up a new environment (includes the Phase 4b prerequisite: SSM `/bms/public-rate-key`; Turnstile keys are in `messaging-live-test.md`) |
| `first-admin.md` | Creating the first System Admin of an environment |
| `access.md` | Getting short-lived AWS credentials |
| `backup-account.md` | The second account that holds backup copies |
| `switch-to-domain.md` | Moving staging from the no-domain mode to the real domain |
| `move-staging-to-europe.md` | Rebuilding staging in Frankfurt (owner, 2026-12-31); not run yet |
| `staging-undo.md` | Going back to how staging was before a trial |
| `incident.md` | Something is wrong in production (one page) |
| `phase-4a-dashboard-exports.md` | Dashboard and PDF exports (worker Chromium profile) |
| `waf.md` | Optional AWS WAF (built, off) and the Phase 4b alarms and log metric contract |
| `legacy-consent-migration.md` | The one-time legacy messaging consent migration: dry run, review, authorize, run, undo. Production needs the user's written authorization |
| `messaging-live-test.md` | The controlled live Twilio test and the kill switch order. A procedure only; it has never been run |
| `drill-log/` | Records of restore and deploy drills |

Phase 4b status and what still waits on a person: `docs/plans/2026-12-17-phase-4b-delivery.md`.
