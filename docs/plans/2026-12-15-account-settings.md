# Account Settings page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** one "Settings" page (Profile and Security tabs) replaces the "Two-step sign-in" sidebar item; people can edit their own name and language, manage two-step sign-in and change their password.

**Architecture:** a new `PATCH /api/me` updates only the caller's own `name_en`, `name_ar`, `locale` (audited by the existing row trigger). The web gets `/settings` (tabs via `?tab=profile|security`); Security hosts the existing two-step component and a Change password form that calls Cognito `ChangePassword` from the browser with the in-memory access token, obtained through the existing "Sign in again to continue" flow (generalised from the two-step path to the Security tab).

**Tech Stack:** NestJS + Kysely, React 18 + react-i18next, Cognito JSON API via fetch (`features/account/cognitoMfa.ts` pattern).

**Spec:** user decision 2026-12-15 (conversation): Settings page with Profile (name en/ar editable, email read-only, language saved to account, roles/countries read-only) and Security (two-step sign-in moved here, change password). No mockup exists for this screen: style it like the existing admin pages.

## Global Constraints
- Every refusal says why and what/who is needed, en/ar keyed by code; never a raw code.
- The access token stays in memory only; it is requested (admin scope) only through the re-sign-in flow whose returnTo is the Security tab (or the old two-step path), and is cleared when leaving the Security tab and after a successful change.
- Existing styles/tokens/components only (`PageHeader`, `Field`, cards, buttons, `.us-*`/account styles); RTL; en and ar keys in sync.
- `PATCH /api/me` can change only the caller's own row and only `nameEn`, `nameAr`, `locale`; email cannot be changed.
- `/account/two-step` keeps working: it redirects to `/settings?tab=security`.
- Tests: `npx vitest run <path>`; API e2e with Testcontainers on Podman (env below); pnpm via `npx -y pnpm@9`. Commits on `feat/account-settings` only; no push/deploy.

## Review Focus
- Wrong current password → "Your current password is not right" (Cognito `NotAuthorizedException` on ChangePassword means wrong password, not an expired token — distinguish by the token being fresh, see `isFreshAccessToken`).
- New password fails the pool policy (`InvalidPasswordException`) → say the rule: at least 12 characters with upper, lower, digit and symbol.
- Too many attempts (`LimitExceededException`) → "Too many attempts; wait a few minutes".
- Language change applies immediately to the UI and to `localStorage` (`bms.lang`), and is saved to the account.
- A person signed in through Google/Microsoft (MFA `applicable: false`) sees password change explained as managed by that account.

---

### Task 1: API — update own profile
**Files:** `apps/api/src/modules/auth/me.controller.ts` (+ shared schema `UpdateMeSchema` in `packages/shared/src/schemas/users.ts`), e2e test.
- `UpdateMeSchema = z.object({ nameEn: trimmed 1..200 optional, nameAr: trimmed 1..200 nullable optional, locale: enum ar|en optional }).refine(at least one field)`.
- `PATCH /api/me` (`@Authenticated()`) → the same `MeResponse` as GET. Updates `users` where id = ctx.userId. Unknown user → 404 `user_not_found`.
- Tests: updates own name/locale and GET reflects it; an audit row exists; empty body → 422; fields like `email`/`id` are ignored or refused (strict schema → 422); another user's row is unchanged.
- Regenerate OpenAPI and web `gen:api`. Commit `feat(api): update your own name and language`.

### Task 2: Web — Settings page
**Files:** create `apps/web/src/features/account/Settings.tsx`, `ProfileTab.tsx`, `SecurityTab.tsx`, `ChangePassword.tsx`, `settings.css` (or extend `account.css`); modify `routes.tsx`, `Shell.tsx` (sidebar: remove Two-step item, add "Settings" near Sign out), `signin.ts` (the admin-scope re-sign-in recognises `/settings?tab=security` as well as the old path), `TwoStep.tsx` (render as a section inside SecurityTab, no own page header), `cognitoMfa.ts` (add `changePassword(prev, next)`), en/ar.
- Profile tab: name en/ar fields + Save (PATCH /api/me, success message); email read-only with the hint "Only an administrator can change your sign-in email"; language select saved to the account and applied at once; roles per country as read-only badges.
- Security tab: Two-step sign-in section (existing behaviour); Change password section (current, new, confirm; client checks: confirm matches, policy hint shown; the "Sign in again to continue" step when no fresh token).
- `/account/two-step` → `<Navigate to="/settings?tab=security" replace />`.
- Tests (vitest + Playwright, with visual baselines en/ar desktop/mobile for both tabs): sidebar shows Settings and not Two-step; profile save sends only the changed fields and updates the UI language; password mismatch blocked client-side; each Cognito error maps to its en/ar text; token never written to storage; old path redirects.
- Regenerate affected visual baselines (sidebar change) and list them. Commit `feat(web): Settings page with profile and security`.
