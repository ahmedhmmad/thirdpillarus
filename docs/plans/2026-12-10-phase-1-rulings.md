# Phase 1 — decisions made during implementation

Each line: what was decided — why — what it costs if wrong. Review and overturn any you disagree with.

- containers via Podman, not Docker — user uses Podman — env for all tests: DOCKER_HOST=npipe:////./pipe/podman-machine-default, TESTCONTAINERS_RYUK_DISABLED=true. Cost if wrong: test harness config tweak.
- pnpm via `npx -y pnpm@9` (add "packageManager": "pnpm@9.15.9") — corepack cache broken, avoid global installs.
- accept T1 substitutions (no eslint-plugin-css-logical on npm → no-restricted-syntax + stylelint-use-logical; vitest projects; TS ~5.6) — tools don't exist/break — low cost.
- currencies keeps `code char(3)` as PK without UUID id; schema_migrations exempt — plan mandates code PK; lookup tables keyed by ISO code — cost: add id column later.
- editing 0001_roles.sql (grant create on database to app_owner) allowed — no deployed DB exists yet — cost: none until first deploy; after first deploy migrations are immutable.
- audit export pg-boss job `audit.export-daily` (cron 15 0 * * *) + real S3 ObjectStore → Task 11; Object Lock COMPLIANCE bucket → Task 14 (already in plan) — plan split — cost: none.
- no system_read policies; non-session roles reach country tables only via SECURITY DEFINER functions — spec §3 — cost: later tasks add definer functions.
- idempotency = claim row + handler + response in ONE tx; withTx reuses the request tx on @Idempotent routes — spec §5 retries — cost: handlers must use withTx.
- FX-only rate days may confirm; metal confirmation requires both XAU and XAG — spec rule is about metals — cost: one validation change.
- finance role = rates, ledger_record_spend, ledger_payout_revoke, dashboard only in Phase 1 — spec §3 names no record access — cost: Phase 3 adds read access for statements.
- system_admin ctx.countryIds = all countries (including locked) — spec §3 'Global: all countries'; §9 only System Admins open records while locked — cost: admin sees every country's rows (intended).
- /health stays outside /api (internal localhost check, never via CloudFront); all API routes under /api — cost: none.
- >=2 active system admins enforced on revoke/deactivate; lock refused with <2 — spec §9 — cost: admin offboarding needs a replacement first.
- no system ctx for outbox; InviteMailer takes the business tx, RateAlerts takes caller ctx — spec §7 same-tx rule — cost: port signature change.
- failed-job alerting via pg-boss cron jobs.failed-watch (5 min) logging alert=job_failed; T14 adds CloudWatch metric filter + alarm on it.
- alert dedupe table in app schema via migration, app_worker only; all alerts = JSON line {"alert":kind}; T14 metric filter on $.alert exists.
- Fontsource WOFF2 accepted as subset source (no pyftsubset here) with GSUB feature test; Oswald shipped — spec "mockup Latin fonts" — cost: ~font weight in bundle (not critical path).
- add GET /api/me (locale, name, roles) in T13 so dir/lang follow users.locale.
- Arabic font feature check accepts liga OR rlig (lam-alef is rlig in Plex Arabic) — correct OpenType usage — cost: none.
- TextInput does not convert digits (free text such as names/notes keeps what was typed); ID/phone/amount fields use NumberInput — cost: none.
- ≤2 API calls/screen counts screen-specific calls; /api/me and /api/countries are session-level reference loads (once) — spec §8 reference data once per session — cost: none.
- CloudFront origin header set by custom resource from SSM current (not CFN literal); rotation pushes SSM current to CF before rotating; host role loses RDS master secret; compose binary checksum-pinned — spec §2/§9 least privilege — cost: extra custom resource.
- T15 split — write pipeline/scripts/runbooks now (no AWS calls); steps 1-2 (staging deploy, restore drill) need user approval + AWS account → stop and ask.
- single rollback path in deploy.sh; deploy roles per env in CDK with environment-scoped OIDC + scoped SSM/ECR/S3/CF; CfnOutputs added — spec least privilege — cost: CDK additions.
- absolute session lifetime 12 h — spec §9 silent on value — cost: staff re-sign-in twice a day at most.
- migrations append-only from the final fix wave on.
- no default-privileges revoke for pgboss — old boss.ts never ran in a deployed env — cost: one revoke statement if some env did run it.
- worker has no statement_timeout (exports may be long); api 5 min — cost: a runaway worker query is not auto-killed.

## Temporary exception to design §2 (user-approved 2026-12-10)
- Staging only, until the organization's domain exists. Viewers use CloudFront's default *.cloudfront.net address over HTTPS. CloudFront reaches the EC2 origin over HTTP:80, using its public AWS DNS name.
- What stays the same: the security group allows inbound only from the CloudFront origin-facing prefix list; the secret origin header is still required; SES stays in sandbox (verified test addresses only); only test accounts and test data are used.
- Production can never use it: CDK refuses prod with an HTTP origin.
- Exit: docs/runbooks/switch-to-domain.md, which rotates the origin secret twice right after the switch.
- Accepted risk: the origin secret and API traffic between CloudFront and EC2 travel unencrypted on the AWS network while the exception lasts.
