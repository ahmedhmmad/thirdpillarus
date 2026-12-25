# Third Pillar BMS: Implementation Roadmap

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md` (approved 2026-12-08). Section numbers (§) refer to it.

This roadmap fixes the module boundaries, the workstreams, and the order of the phases. Each phase gets its own detailed plan, written when the phase before it is merged, so that plan builds on real code. The order after 3c (changed by the user on 2026-12-17) is 4b, 4c, 3d, then 5; 4a was done before 3c:

| Phase | Plan | Status |
|---|---|---|
| 1. Foundation | `2026-12-08-bms-phase-1-foundation.md` | Merged; on staging |
| 2. Families | `2026-12-11-bms-phase-2-families.md` | Merged (PR #7, #9); on staging 2026-12-12; decisions in `2026-12-12-phase-2-rulings.md` |
| 3a. Money | `2026-12-13-bms-phase-3a-money.md` | Merged |
| 3b. Distributions | `2026-12-15-bms-phase-3b-distributions.md` | Merged (PR #25); on staging 2026-12-15; decisions in `2026-12-15-phase-3b-rulings.md` |
| 3c. Field app (core) | `2026-12-15-bms-phase-3c-field-app.md` | Merged (PR #32, #34); on staging. Not done: tests on real phones, the signing key for production (`/bms/field-signing-key`), and `scripts/staging-smoke-3c.ts` has not been run. Decisions: `2026-12-15-phase-3c-rulings.md`; operator steps: `docs/runbooks/first-deploy.md` |
| 4a. Dashboard and PDF exports | `2026-12-15-bms-phase-4a-dashboard-exports.md` (revision 2) | Merged 2026-12-16 (PR #26) and deployed to staging; PDF exports need the worker's Chromium seccomp profile (see the 4a runbook). Phase 3c's migrations have been renumbered to 0046 to 0050 (done on the branch); Phase 5 note: historical household status ("status as of date D") can be rebuilt from the audit log, which records every `households.status` change, but it is a row log with no index on status, so it needs a scan or a new index or derived table |
| 4b. Reach: messaging, digital ID, public apply, invitations | `2026-12-17-bms-phase-4b-reach.md` (design `2026-12-17-phase-4b-design.md`, revision 3) | Merged (PR #36); on staging. Live Twilio, production activation, the production legacy consent migration, WAF and DNS wait for the owner. Delivery report: `2026-12-17-phase-4b-delivery.md` |
| 4c. Messaging to families, replies, rates feed | `2026-12-20-bms-phase-4c-messaging.md` | Merged (PR #42); on staging |
| 3d. Field app (extended) | `2026-12-18-bms-phase-3d-field-extended.md`, completion rules and contract `2026-12-22-phase-3d-completion.md` | Merged 2026-12-23 (PR #39); on staging. Hub mode, supervisor PIN, takeover, relays, offline assistance, held trust offline, photos and documents, queue-only sign-in. Not done: tests on real phones, iOS (needs a Mac), and family intake on the phone (its own row below). History: `2026-12-18-phase-3d-status.md`, written before the merge |
| Sign-in address `auth.thirdpillar.us` | PR #29 (no separate plan; settings in `docs/runbooks/first-deploy.md`) | Done on staging 2026-12-16: Cognito custom domain next to the old prefix address (which still works), certificate issued, Cloudflare CNAME `auth` (DNS only), web build switched; the user signed in through it. Production: with its first deploy, pass `-c authDomain=auth.thirdpillar.us -c authCertificateArn=<prod certificate>` (a new us-east-1 certificate in the prod account), repoint the `auth` CNAME to prod's `AuthDomainCloudFrontTarget`, and set prod's `VITE_COGNITO_DOMAIN`. The parent `thirdpillar.us` A record (Wix) must stay. No monthly cost. |
| 5a. Document types, intake form settings, programs by member | `2026-12-20-bms-phase-5a-admin-forms-programs.md` | Merged (PR #43); on staging |
| 5b. Tags, program rules, program fit, outside aid, same home | `2026-12-21-bms-phase-5b-tags-rules-fit-aid-homes.md` | Merged (PR #44); on staging |
| 5. Programs, schedules, review kinds, permissions per person | `2026-12-22-bms-programs-and-review-kinds.md` | Merged (PR #46 to #50); on staging |
| Fixes and access rules after Phase 5 | PR #51 to #57 (no separate plans; the owner's decisions are in the spec, §3 and §9) | Merged 2026-12-23 and 2026-12-24. #51: refusals name the System Admin for country settings. #52: the Country Manager's title in Arabic. #53: one person locks and unlocks a country. #54: seven defects found while writing the user guide. #55: families assigned to a case worker. #56: accounts reactivated, and Country Managers register their own office's staff when a System Admin allows it. #57: a country lock pauses family messages and clears phones; tighter phone, rate and account rights |
| Data deletion and misuse alerts | `2026-12-25-bms-data-deletion-and-misuse-alerts.md` | Plan in progress: waits for the owner's decisions; nothing built. **Its Task A1 must be live before real data is entered** |
| Family intake on the phone, with signature | not in `docs/plans` yet (branch `feat/field-intake`) | In progress |
| Wakalah wording: edit and approve | no separate plan (branch `feat/wakalah-wording`) | In progress |
| Production preparation | branch `feat/production-ready`; operator steps in `docs/runbooks/first-deploy.md` | In progress; production is not running yet |
| 5c. Remaining extras | not yet written | |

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
