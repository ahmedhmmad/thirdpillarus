# Optional two-step sign-in and "System Admin — all countries" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** an admin can make someone a System Admin in every country in one step (as the first admin was made), and two-step sign-in (TOTP) becomes optional for every role and off until each person turns it on.

**Architecture:** the Cognito pool moves from MFA REQUIRED to OPTIONAL (TOTP only), and the web client gets the `aws.cognito.signin.user.admin` scope so the browser can enroll an authenticator against Cognito with the person's own access token. The API reports MFA status and lets an admin reset it (lost phone) through the IdentityProvider port. System Admin in all countries is one audited API call that inserts `system_admin` for every row of `countries`.

**Tech Stack:** AWS CDK (infra), NestJS + Kysely (api), `@aws-sdk/client-cognito-identity-provider` (api and web), React 18 + react-i18next (web), `qrcode` (web, already added in d09892e).

**Spec:** user decision of 2026-12-14 — "the ability to create a system admin similar to the current created admin user … also make MFA optional and disabled by default until user enable it"; scope "Optional for every role". This supersedes the design doc's "TOTP required" line (docs/plans/2026-12-07-third-pillar-bms-design.md); Task 5 records that.

## Global Constraints

- Every refusal says why and what or who is needed. The API returns `{ error: <code>, message: <English sentence> }` plus any params, and the web shows en/ar text keyed by the code, in the user's chosen language. Never show a raw code or a stack.
- Every screen follows the existing mockup styling (use the existing `Field`, `Badge`, button, card and `.us-*` styles, and the page shell used by other screens). RTL must work.
- The Cognito access token stays in memory only: never localStorage or sessionStorage, never sent to our API, never logged.
- No secret, TOTP secret or token appears in logs, audit context or error messages.
- Existing users who already enrolled TOTP keep it: no task may switch anyone's MFA off except the person themself or an admin reset.
- The System Admin floor (`MIN_SYSTEM_ADMINS`) and its message stay as they are.
- Tests: `npx vitest run <path>`. API e2e tests use Testcontainers on Podman: source `F:/tp3a/.superpowers/sdd/2026-12-13-bms-phase-3a-money/test-env.sh` first. Package manager: `npx -y pnpm@9`.
- No deploy, push or PR. Commits only, on branch `feat/optional-mfa-admin`.

## Review Focus

- A person whose sign-in is Google or Microsoft (federated) opens the two-step page: they should be told two-step sign-in is managed by their Google/Microsoft account, not offered setup that Cognito would refuse.
- The page is opened after a reload (no access token in memory): it must offer "sign in again to continue" and return to the page, not fail.
- A wrong or expired 6-digit code: a clear "that code is not right, check the time on your phone and try again" message; the setup stays open.
- Admin resets MFA for a user with no Cognito identity, or for themself: clear refusal or a clear outcome, never a 500.
- "System Admin — all countries" for a user who already holds system_admin in some countries: grants only the missing ones, one audit row per new grant, answers how many were added.

---

### Task 1: Infra — MFA optional, admin scope, reset permission

**Files:**
- Modify: `infra/lib/identity-stack.ts` (pool `mfa` at line 37; client OAuth scopes near lines 69, 85, 97; API role actions at line 56)
- Modify: `infra/test/stacks.test.ts:238-241`

- [ ] **Step 1: Update the test** `'Cognito MfaConfiguration ON with TOTP only'` → `'Cognito MFA is OPTIONAL with TOTP only'` asserting `MfaConfiguration: 'OPTIONAL'`, `EnabledMfas: ['SOFTWARE_TOKEN_MFA']`. Add: the WebClient `AllowedOAuthScopes` contains `'aws.cognito.signin.user.admin'` alongside `openid`, `email`, `profile`; the API role policy allows `cognito-idp:AdminSetUserMFAPreference` on the pool ARN only.
- [ ] **Step 2: Run** `cd infra && npx vitest run test/stacks.test.ts` → the new assertions FAIL.
- [ ] **Step 3: Change** `mfa: cognito.Mfa.OPTIONAL` (keep `mfaSecondFactor: { otp: true, sms: false }`); add `cognito.OAuthScope.COGNITO_ADMIN` to every scope list of the web client; add `'cognito-idp:AdminSetUserMFAPreference'` to the API role's actions. Update the line-14 comment.
- [ ] **Step 4: Run** the infra tests → PASS (whole infra suite).
- [ ] **Step 5: Commit** `feat(infra): make TOTP optional and allow self-service enrollment`.

### Task 2: API — MFA status and admin reset

**Files:**
- Modify: `apps/api/src/modules/identity/identity.ports.ts`, `cognito.identity-provider.ts` (+ its test), the test fake provider wherever `IdentityProvider` is faked
- Create: `apps/api/src/modules/auth/mfa.controller.ts` (or add to `me.controller.ts`), register in the auth module
- Modify: `apps/api/src/modules/identity/users.controller.ts`, `users.service.ts`
- Test: `apps/api/src/modules/identity/users.e2e.test.ts` (or a new `mfa.e2e.test.ts`)

**Interfaces — Produces:**
- `IdentityProvider.getMfa(email: string): Promise<{ applicable: boolean; enabled: boolean }>` — `applicable: false` when there is no native Cognito user for the email (federated sign-in or none); `enabled` is true when `UserMFASettingList` contains `SOFTWARE_TOKEN_MFA`.
- `IdentityProvider.resetMfa(email: string): Promise<void>` — `AdminSetUserMFAPreference` with `SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false }`.
- `GET /api/me/mfa` (Authenticated) → `{ applicable: boolean; enabled: boolean }`.
- `POST /api/users/:id/mfa-reset` (`@Permission('users','global')`, body `{ reason }` via `reasonSchema`) → `{ ok: true }`; audited with `app.audit_business('mfa_reset', reason, {userId})`. Refusals: 404 `user_not_found`; 409 `mfa_not_applicable` ("This user signs in with Google or Microsoft, so two-step sign-in is managed by that account.").
- Both routes appear in the OpenAPI document; regenerate (`NODE_ENV=test npx -y pnpm@9 --filter @bms/api openapi`, then web `gen:api`).

- [ ] **Step 1: Write failing tests**: unit tests for the Cognito provider (mocked client: enabled/disabled/UserNotFoundException→applicable false; reset sends the exact preference body); e2e: `GET /api/me/mfa` returns the fake's status; reset by an admin is audited and calls the fake; reset by a non-admin is 403; reset of an unknown id is 404 `user_not_found`; reset when not applicable is 409 `mfa_not_applicable`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS, plus the identity and auth e2e suites.
- [ ] **Step 5: Commit** `feat(api): report two-step status and let an admin reset it`.

### Task 3: System Admin in all countries (API + shared)

**Files:**
- Modify: `packages/shared/src/schemas/users.ts`, `apps/api/src/modules/identity/users.service.ts`, `users.controller.ts`
- Test: `apps/api/src/modules/identity/users.create.e2e.test.ts`, `users.e2e.test.ts`

**Interfaces — Produces:**
- `GrantSystemAdminSchema = z.object({ reason: reasonSchema })`.
- `POST /api/users/:id/system-admin` (`@Permission('users','global')`) → `{ ok: true; added: number }`: inserts `system_admin` for every row of `countries` the user lacks (`on conflict do nothing`), one `app.audit_business('role_change', reason, {action:'grant', userId, countryId, role:'system_admin', via:'all-countries'})` per inserted row. 404 `user_not_found` for an unknown or deactivated user.
- `CreateUserSchema` gains `systemAdmin: z.boolean().default(false)`; `roles` becomes `.min(0)` but the schema refuses (refine) when `roles` is empty and `systemAdmin` is false, message `"Choose at least one role, or make the person a System Admin."`. With `systemAdmin: true`, create grants system_admin in every country inside the same transaction as the other grants, audited the same way.

- [ ] **Step 1: Failing tests**: create with `systemAdmin: true` and no roles → user holds system_admin in every seeded country and `/api/me` for them has `isSystemAdmin: true`; create with neither → 400 with that message; grant endpoint on a user holding system_admin in one of N countries → `added: N-1` and N-1 audit rows; non-admin caller → 403; unknown id → 404.
- [ ] **Step 2–4:** run (FAIL), implement, run (PASS) plus shared tests and the identity e2e suites.
- [ ] **Step 5: Commit** `feat(users): make a System Admin in every country in one step`.

### Task 4: Web — Users screen and the two-step page

**Files:**
- Modify: `apps/web/src/features/users/Users.tsx` (create form ~lines 61-170; user detail ~lines 210-290), `apps/web/src/features/auth/signin.ts`, the router, the user menu/shell, en/ar locale files
- Create: `apps/web/src/features/account/TwoStep.tsx` (lazy-loaded route `/account/two-step`), `apps/web/src/features/auth/cognitoToken.ts` (module-level in-memory holder: `setAccessToken`, `getAccessToken(): string | null`, cleared on sign-out), tests beside them

**Behaviour:**
- `signin.ts`: request scope `'openid email profile aws.cognito.signin.user.admin'`; `resume()` also stores `access_token` via `setAccessToken` (memory only). It may take a `returnTo` path so the two-step page can send the person through sign-in and back.
- Users create form: a checkbox "System Admin — all countries" (`users.systemAdminAll`) with a hint "Full access in every country, like the first admin." When checked, the per-country grant picker is hidden and the request sends `systemAdmin: true`. User detail: a button "Make System Admin in all countries" (needs the reason field already on that panel) and "Reset two-step sign-in" (confirm dialog; shows the API's refusal text by code).
- `/account/two-step` (link in the user menu, label "Two-step sign-in"): shows status from `GET /api/me/mfa`.
  - Not applicable: explanation that Google/Microsoft manages it.
  - Off: "Turn on" → if no access token in memory, a "Sign in again to continue" button (redirect with `returnTo`); else `AssociateSoftwareToken` → QR of `otpauth://totp/Third%20Pillar:<email>?secret=<secret>&issuer=Third%20Pillar` (rendered with `qrcode` `toDataURL`) plus the secret text for manual entry → 6-digit code field → `VerifySoftwareToken` (FriendlyDeviceName "Authenticator") → `SetUserMFAPreference` enabled+preferred → status On.
  - On: "Turn off" with a confirm → `SetUserMFAPreference` disabled → status Off.
  - Cognito errors map to i18n keys: `CodeMismatchException`/`EnableSoftwareTokenMFAException` → `twoStep.err.badCode`; `NotAuthorizedException` (expired token) → `twoStep.err.signInAgain` with the sign-in button; anything else → `twoStep.err.generic`.
- All new strings in en and ar.

- [ ] **Step 1: Failing tests** (vitest + Testing Library, Cognito client mocked): the create form sends `systemAdmin: true` and no roles when the box is checked; the two-step page shows each state (not applicable, off, on, no token); a bad code shows the badCode text and keeps the form; the access token is never written to storage (spy on `Storage.prototype.setItem`).
- [ ] **Step 2–4:** run (FAIL), implement, run (PASS) plus the whole web suite and `tsc`.
- [ ] **Step 5: Commit** `feat(web): System Admin for all countries and optional two-step sign-in`.

### Task 5: Docs and comments

**Files:** `docs/runbooks/first-admin.md` (lines 16, 104), `docs/runbooks/first-deploy.md` (any TOTP-required step), `apps/api/src/modules/identity/{first-admin.ts:29, cognito.identity-provider.ts:18, identity.ports.ts:7, users.service.ts:84}`, `apps/api/scripts/create-first-admin.ts`, design doc `docs/plans/2026-12-07-third-pillar-bms-design.md` (add a dated decision note next to the TOTP line; do not rewrite history), and a new runbook section "Make another System Admin" (in `first-admin.md`) describing the Users-screen checkbox and the reset action.

- [ ] **Step 1:** update every "forces/requires TOTP" statement to "TOTP is optional; each person turns it on under Two-step sign-in". `grep -rn "TOTP" docs apps infra` afterwards shows no remaining claim that it is required (drill logs are history: leave them).
- [ ] **Step 2: Commit** `docs: two-step sign-in is optional; how to add a System Admin`.
