# Third Pillar BMS: Implementation Roadmap

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md` (approved 2026-12-08). Section numbers (§) refer to it.

This roadmap fixes the module boundaries, the workstreams, and the order of the phases. Each phase gets its own detailed plan, written when the phase before it is merged, so that plan builds on real code. The order after 3c (changed by the user on 2026-12-17) is 4b, 4c, 3d, then 5; 4a was done before 3c:

| Phase | Plan | Status |
|---|---|---|
| 1. Foundation | `2026-12-08-bms-phase-1-foundation.md` | Merged; on staging |
| 2. Families | `2026-12-11-bms-phase-2-families.md` | Merged (PR #7, #9); on staging 2026-12-12; decisions in `2026-12-12-phase-2-rulings.md` |
| 3a. Money | `2026-12-13-bms-phase-3a-money.md` | Merged |
| 3b. Distributions | `2026-12-15-bms-phase-3b-distributions.md` | Merged (PR #25); on staging 2026-12-15; decisions in `2026-12-15-phase-3b-rulings.md` |
| 3c. Field app (core) | `2026-12-15-bms-phase-3c-field-app.md` (on branch `feat/phase-3c-field-app`) | Built on the branch 2026-12-17, PR #32 open, **not merged**. Deployed to staging from the PR branch on 2026-12-17 (edge and identity stacks, then deploy run 49948926648 with migrations 0046 to 0050; from now on those migrations must not be edited in place). Outstanding: the Android emulator or device run (`flutter test integration_test`, camera, SQLCipher rekey, FLAG_SECURE, real network loss) has not been done; `/bms/field-signing-key` exists on staging (production still needs its own); Arabic native-speaker review pending; the Country Manager cannot send another staff member's queue from that phone (needs a decision: queue-only sign-in recommended); staging smoke `scripts/staging-smoke-3c.ts` written, not run. Decisions: `2026-12-15-phase-3c-rulings.md`; operator steps: `docs/runbooks/first-deploy.md` |
| 4a. Dashboard and PDF exports | `2026-12-15-bms-phase-4a-dashboard-exports.md` (revision 2) | Merged 2026-12-16 (PR #26) and deployed to staging; PDF exports need the worker's Chromium seccomp profile (see the 4a runbook). Phase 3c's migrations have been renumbered to 0046 to 0050 (done on the branch); Phase 5 note: historical household status ("status as of date D") can be rebuilt from the audit log, which records every `households.status` change, but it is a row log with no index on status, so it needs a scan or a new index or derived table |
| 4b. Reach: messaging, digital ID, public apply, invitations | `2026-12-17-bms-phase-4b-reach.md` (design `2026-12-17-phase-4b-design.md`, revision 3) | Built on branch `feat/phase-4b-reach` (18 tasks), **not merged, not deployed**. Messaging, the public form and the digital ID are implemented and tested against a fake Twilio and a fake Turnstile; live Twilio, production activation, the production legacy consent migration, WAF, DNS and the native Arabic review wait for external steps. Delivery report: `2026-12-17-phase-4b-delivery.md` |
| 4c. Messaging to families, replies, rates feed | not yet written | After 4b. Phase 4b already built the messaging engine, Messages page, STOP/START and the invitation, application-received and approval messages; 4c adds the remaining message types (waiting list, not approved, additional document, distribution reminder), a replies workflow and the rates feed |
| 3d. Field app (extended) | not yet written | After 4c (moved after 4b and 4c on 2026-12-17; it needs 3c merged and nothing waits on it). Local network (hub) mode with its per-distribution certificate and distribution-scoped staff tokens (offline scanning across phones), the supervisor PIN, the "Hub required" and "Supervisor PIN" country settings, logging assistance offline, held-trust handovers offline (held journals: the ledger holds the journal until a decision), taking family photos and documents in the app, and building and testing on iOS |
| Sign-in address `auth.thirdpillar.us` | PR #29 (no separate plan; settings in `docs/runbooks/first-deploy.md`) | Done on staging 2026-12-16: Cognito custom domain next to the old prefix address (which still works), certificate issued, Cloudflare CNAME `auth` (DNS only), web build switched; the user signed in through it. Production: with its first deploy, pass `-c authDomain=auth.thirdpillar.us -c authCertificateArn=<prod certificate>` (a new us-east-1 certificate in the prod account), repoint the `auth` CNAME to prod's `AuthDomainCloudFrontTarget`, and set prod's `VITE_COGNITO_DOMAIN`. The parent `thirdpillar.us` A record (Wix) must stay. No monthly cost. |
| 5. Extras | `bms-phase-5-extras.md` | Written when Phase 4 and 3d are merged |

The plans don't depend on team size and set no dates. One team works through the tasks in order. Several teams take one workstream each and meet only at the contracts below.

## Repository layout (pnpm workspaces)

```
apps/api        NestJS API, one folder per module (src/modules/<module>)
apps/worker     pg-boss consumers, cron, PDF, images
apps/web        React + Vite staff app, one folder per feature (src/features/<module>)
apps/field      Flutter app (from Phase 3)
packages/shared Money, Zod schemas, permission names, translation keys
db/migrations   numbered SQL files, run by the migration role
infra           AWS CDK app
```

## Module boundaries

Modules talk to each other only through:
- the exported service interface in `apps/api/src/modules/<m>/<m>.service.ts`,
- the Zod schemas in `packages/shared`,
- the OpenAPI spec generated from the API.

A module never queries another module's tables. The one exception is **money**: every money write goes through `MoneyService` (§5, Transactions).

| Module | Owns tables | Phase |
|---|---|---|
| platform (db, audit, rls, http) | `audit_log`, `idempotency_keys`, session functions | 1 |
| identity | `users`, `user_country_roles`, `user_permission_overrides` | 1 |
| reference | `countries`, `currencies`, `programs`, `program_countries` | 1 |
| rates | `rates` | 1 |
| notify | `outbox_messages`, `message_templates`, `inbound_messages`, `phone_numbers` | 1 (staff email), 4 |
| families | `households`, `persons`, `person_relations`, `household_links`, `person_contacts`, `case_notes`, `documents`, `import_*`, `intake_submissions`, `invitations`, `form_versions` | 2 |
| zakat | `zakat_settings_versions`, `zakat_assessments`, `zakat_eligibility_determinations`, `assessment_reviews`, `wakalah_*` | 2 |
| money | `assistance_events`, `event_resolutions`, `ledger_*`, `partners`, `distribution_funding` | 3 |
| distributions | `locations`, `distributions`, `distribution_*`, `collection_events`, `scan_log`, `signed_sheets`, `devices`, `digital_ids` | 3 |
| reporting | the counts and daily summary tables, exports | 4 |

## Workstreams (one per team when working in parallel)

| Workstream | Owns |
|---|---|
| W1 Platform | `infra`, CI/CD, `db/migrations` framework, RLS, audit, database roles |
| W2 API | `apps/api` modules and `apps/worker` |
| W3 Web | `apps/web`, i18n, RTL, fonts |
| W4 Field | `apps/field` (from Phase 3) |
| Shared | `packages/shared`, owned jointly. A change needs review from every workstream that uses it |

**Contracts that unblock parallel work:** at the start of each phase, W2 publishes the phase's Zod schemas and OpenAPI stubs first, as that phase plan's first task. Then W3 and W4 build against the stubs.

## Cross-phase rules (every plan)
- Tests run against a real PostgreSQL 16 (Testcontainers). No database mocks in money, RLS or audit tests.
- Every new business table gets: `country_id` (if it holds beneficiary data), an RLS policy, the audit trigger, and a migration test.
- Every endpoint declares its permission. A test checks that no route lacks a declaration.
- Every user-facing string goes through a translation key, in both Arabic and English.
- Every phase plan names, for each new or changed screen, its mockup page in `Third Pillar – Beneficiary Management System-project/dc/`, styles it only with the tokens and classes from `apps/web/src/styles/` (see `docs/plans/2026-12-12-bms-ui-styling.md`), and adds a visual spec with `forEachLook` (en and ar, 1440 px and 360 px, overflow, clipping, contrast and focus checks). A screen with no mockup page uses the shared look.
