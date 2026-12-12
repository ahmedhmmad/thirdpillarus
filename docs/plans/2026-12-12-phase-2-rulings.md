# Phase 2: decisions made during implementation

Each line says what was decided, why, and what it costs if wrong. Review and overturn any you disagree with.

**Plan:** `2026-12-11-bms-phase-2-families.md`. Merged in PR #7 and PR #9. Deployed to staging on 2026-12-12 (sha 1b721f4).

## Structure and order
- **Intake build order.** T7 creates households, persons, relations, links, contacts and notes. T9, T10 and T13 then wire in assessments, wakalah rows and review items, each with its own test. Why: dependency order. Cost: three small touches to intake.service.
- **Shared family-unit logic.** `splitFamilyUnits` and `pickHead` live in `packages/shared/src/family-units.ts`. Why: the web needs the same logic. Cost: none.
- **Person names** are one full string per language (`name_ar`, `name_en`). Why: matches the plan's data model. Cost: a split later if first, father and family names are needed as separate fields.
- **Migrations 0015–0025 were edited in place until this first staging deploy**, including those already merged in #7. Why: no environment had applied them. Cost: a local database that ran #7's version needs a reset. **From this deploy on, Phase 2 migrations are append-only.**

## Permissions
- **Any-of and all-of permission checks** (`platform/permission.ts`):
  - Zakat settings are readable by holders of zakat_settings, zakat_assessment or zakat_review.
  - Assessments are readable with zakat_assessment or zakat_review.
  - Imports need beneficiaries AND approve_applications.
  - Why: the spec's Sharia Reviewer reads assessments. Cost: a small guard change.
- **New permission `records_edit`** for every role holding `records` except View Only. Writes to household records require it. Why: the spec says View Only is read-only. Cost: one permission mapping.
- **Document types** are readable with `records` OR `document_types`. Why: staff need them to upload. Cost: none.
- **Approvers can read programs.** `GET /api/programs` is open to holders of `approve_applications`, limited to active programs in their own countries and read-only. Why: without it, a Country Manager can't choose a program when approving. Cost: approvers see program names.
- **Users can be created directly, not only by invitation** (user decision, 2026-12-12):
  - An admin sets a temporary password, and Cognito forces a new password and TOTP at first sign-in.
  - A one-time script creates the first System Admin (`docs/runbooks/first-admin.md`).
  - A System Admin can grant System Admin in the create form, with a fixed audit reason.
- **The API host gets Cognito permissions:** `AdminCreateUser`, `AdminGetUser` and `AdminDeleteUser` on the user pool only. The grant is made from the identity stack, so a fresh environment's first deploy has no ordering problem. Why: without it, invites and creates fail in every deployed environment, a gap left from Phase 1. Cost: none.

## ID numbers and medical data
- **Plaintext ID numbers are never stored, logged or kept for idempotency.**
  - Decrypting an ID is not idempotent, so every call is audited; a retry writes a second audit row.
  - Draft IDs are sealed in the database:
    - an omitted ID keeps the stored one;
    - an empty string clears it;
    - a value that can't be sealed is rejected with 422.
  - Import IDs are sealed in the API at upload, so the worker never sees plaintext.
- **ID duplicates** are matched by `id_hmac` across all of the user's countries (RF5).
- **The temporary password is excluded from the idempotency request hash.** Cost: a retry with the same key that changes only the password returns the first result, and the new password is not applied.
- **Medical data never shows without the `medical` permission:**
  - The intake Medical section is written to `medical_needs` and stripped from the stored submission.
  - `audit_read` hides medical rows unless the user holds `medical`.
  - Unsubmitted drafts keep medical answers only when the author holds `medical`.
  - Any future reader of drafts must strip them.

## Zakat
- **A child follows only the guardian's wealth decision.** A guardian who is non-Muslim or Banu Hashim gives the child a needs-review result (`guardian_wealth_unknown`). A child who is not Muslim, or whose answer is unsure, is ineligible whatever the guardian's result. Cost: a small change in assessChild.
- **A child's missing wealth counts as zero.** Cost: some children shown eligible that a reviewer would otherwise have checked.
- **The price source is strict:** "local" with no local rate gives `no_rate` (needs review), never a silent fallback to the global rate (RF2). Cost: more needs-review results until local rates are entered.
- **The daily recheck never extends validity.** Expired results go to review, and a changed outcome keeps the old expiry date. Cost: a rates move doesn't reset the reassessment clock.
- **A reviewer's "eligible" verdict needs settings in force,** and then lasts 12 months. A zakat review locks the person, then the review item. It reads the household without a lock, to avoid deadlocks with the recheck and with reviews of children.

## Review queue and import
- **Undo** is allowed only on your own decisions made today (UTC). Its change check covers only the household status, the reference code and enrollments.
- **Import duplicate checks** match on name plus date of birth, using exact normalized names with no partial-name matching (RF1). The check also compares against the other-language name column, which can add warnings but never merges records silently.
- **Marking a document missing** turns a pending upload into a missing slot.

## Infrastructure
- **CORS on the existing files bucket:** PUT and GET from `https://*.cloudfront.net` until `appDomain` is set. Only a property of the existing bucket changed; no new resources.
- **SSM parameters** `/bms/id-number-key-id` and `/bms/files-bucket` are created by the data stack from the existing KMS key and bucket, so no manual seeding is needed.
