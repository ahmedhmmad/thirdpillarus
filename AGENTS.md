# AGENTS.md — rules for coding agents in this repository

This is the Third Pillar Beneficiary Management System (BMS). It records families, zakat assessments and aid distributions for a nonprofit working in Gaza, the West Bank and Egypt. Several agents (Claude Code, ChatGPT/Codex) work on it in parallel. Each works on its own branch, and the owner approves every merge.

## Layout

| Path | What |
|---|---|
| `apps/api` | NestJS + Kysely API, Postgres 16 with row-level security |
| `apps/worker` | pg-boss background jobs |
| `apps/web` | React + Vite staff web app (Arabic and English, RTL) |
| `apps/field` | Flutter staff phone app (Android), package `bms_field`; see `apps/field/README.md` |
| `packages/shared` | zod schemas, permissions, i18n strings, scan test vectors: the contract between all apps |
| `db/migrations` | SQL migrations, numbered |
| `infra` | AWS CDK (TypeScript) and host scripts |
| `docs/plans` | design (spec), phase plans, rulings, roadmap |

**Start with:**
- `docs/plans/2026-12-07-third-pillar-bms-design.md` (the spec);
- `docs/plans/2026-12-08-bms-implementation-roadmap.md`.

## Working rules

1. **One branch per piece of work,** created from `main`. Never commit to `main`.
2. **Never merge, force-push to `main`, or delete branches.** Open a pull request; the owner merges.
3. **Stay inside the files your brief names.** Shared contract files need a note in your PR saying why:
   - `packages/shared`;
   - `db/migrations`;
   - the OpenAPI output;
   - `infra`.

   Another agent may be changing them at the same time.
4. **Never edit a migration that is already on `main`.** Migrations up to the latest on `main` are applied on staging. Add a new numbered migration instead.
5. **Small commits with clear messages.** Keep tests green before each commit.
6. **TDD:** write the failing test first, then the code.
7. **Don't add dependencies** without saying why in the PR.

## Commands

**TypeScript:** run from the repository root, with pnpm 9 (`npx -y pnpm@9 …`).
- `npx -y pnpm@9 install`
- `npx -y pnpm@9 run typecheck`, `npx -y pnpm@9 run lint`, `npx -y pnpm@9 run check:i18n`
- `npx vitest run <path>`

**Database tests:**
- They use Testcontainers. On the maintainer's Windows machine the container engine is **Podman, not Docker**.
- Run DB suites one at a time, with `--maxWorkers=2`: the database VM has 2 GiB.
- Never touch other Podman containers (for example `sufraa_*` or supabase images).

**Flutter** (`apps/field`), Flutter 3.47:
- Always set `PUB_CACHE` and `GRADLE_USER_HOME` to a drive with space first. On the maintainer's machine: `D:/flutter-cache/pub` and `D:/flutter-cache/gradle`. Drive C: is nearly full, so put nothing there.
- After changing a shared string: `npx -y pnpm@9 field:arb` from the root, then commit the ARB files.
- Steps:
  1. `flutter pub get`
  2. `dart run build_runner build` (drift output is not committed)
  3. `dart format --set-exit-if-changed .`
  4. `flutter analyze`
  5. `flutter test`
- **Golden images:**
  - Windows images are in `test/goldens/`; Linux (CI) images are in `test/goldens/linux/` (see `test/flutter_test_config.dart`).
  - If you change a screen, update the images for your platform with `flutter test --update-goldens`. Take the Linux images from the `field-linux-goldens` artifact of the failing CI run.
  - Never commit `failures/` folders.

**CI** (`.github/workflows/ci.yml`) runs typecheck, lint, i18n keys, tests, web e2e, web size and the field job. A PR must be green.

## Product rules (these are requirements, not style)

- **Clear error messages:** every refusal says **why**, and **who or what is needed**, in the user's language (Arabic or English).
- **Neutral wording:** nothing a family receives or shows may reveal to an onlooker that they receive aid.
- **Languages:**
  - every user-facing string exists in both `en.json` and `ar.json` (`packages/shared/src/i18n`);
  - Arabic screens are RTL;
  - numbers use Latin digits.
- **The UI must match the mockup** in `Third Pillar – Beneficiary Management System-project/dc/*.dc.html` (pictures of the same screens are in `png/`).
- **Money:** amounts in minor units, no edits; corrections are reversals (spec §5).
- **The phone app is offline-first:**
  - the local database is encrypted (SQLCipher);
  - a handover is never lost silently;
  - anything that cannot be sent stays visible on the queue screen.

## Security rules

- **Never print, log, commit or paste a secret:** keys, tokens, passwords, session cookies, `.env` files.
- **No access to cloud accounts:** no AWS, Cloudflare, Twilio or staging sessions. Deploying, DNS and secrets belong to the owner.
- **Test data only;** never real beneficiary data.
- **Don't weaken a security check to make a test pass.** Report it instead.
- **Personal data stays private:** never put names, emails or personal details of the owner or of beneficiaries into requests to outside services.

## When you finish

Open a PR to `main` with:
- what changed and why;
- the test commands you ran and their results;
- anything you could not do;
- any decision you made that the brief did not settle.
