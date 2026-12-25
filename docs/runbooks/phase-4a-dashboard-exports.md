# Phase 4a runbook: dashboard and PDF exports

Status: merged (PR #26, `bc04f25`) and deployed to staging on 2026-12-16. Production: not deployed.

**Staging result, 2026-12-16.** The first in-image check on the staging host (Amazon Linux 2023, arm64, Docker Engine) failed:
- Chromium printed "No usable sandbox".
- Inside the container, `unshare -U` gives "Operation not permitted", while the host kernel allows user namespaces (`user.max_user_namespaces = 7058`).
- So the block is Docker's default seccomp profile, as step 2 below predicted.

The fix is `infra/compose/chromium-seccomp.json`, attached to the worker only:
- It is Docker's default profile (moby/profiles `seccomp/default.json`) plus one rule that allows `clone` and `unshare`. Docker allows those only with CAP_SYS_ADMIN, which the worker does not have.
- Nothing else is opened: no `mount`, `setns`, `pivot_root` or `ptrace`. The infra test asserts this.
- It was tested on the host against the deployed image, in throwaway containers:
  - Docker default: `"ok":false`, sandboxing failed.
  - The profile: `"ok":true`, uid 1000, 0 Chromium processes left, 2.9 s.
- Peak memory on arm64 was **505 MiB**, higher than the 333–355 MiB measured on amd64. It is still under the 768m limit and the 614 MiB upgrade trigger.

To refresh the profile from a newer Docker default, take moby's file and re-add the single `clone` and `unshare` rule.
Every AWS step below needs the user: the user signs in (`aws sso login`) and approves each deploy.

What ships: migrations `0044_reporting.sql` and `0045_export_threshold.sql`; the API's `/api/dashboard*` and `/api/reports/exports*`; the
worker's `reporting.refresh`, `reporting.pdf` and `reporting.sweep` jobs with Chromium in the worker image; the web `/` dashboard and the PDF
dialogs; the `exports/` lifecycle rule on the files bucket.

## Before deploying

1. The user runs `aws sso login`, then `cdk diff` for the staging stacks. Expected: only the files-bucket lifecycle rule
   (`exports-expiry`: prefix `exports/`, expire after 7 days, noncurrent versions after 1 day). Anything else is a surprise: stop and ask.
2. `cdk deploy` only after the user approves the diff.
3. **Worker image and memory (measured on amd64, 30-program Arabic PDF).**
   - The worker image is about 1.05 GB, up about 700 MB (Debian `chromium` plus fonts). The API image is unchanged.
   - Peak memory for one 30-program Arabic PDF was 333 to 355 MiB. The worker container has `mem_limit: 768m`, `shm_size: 256m` and `init: true`
     (reaps Chromium children). PDF jobs run one at a time (`PDF_CONCURRENCY: "1"`).
   - `deploy.sh` now prunes old host images after a healthy release, keeping the current and previous tags (never `prune -a`; best effort). The 700 MB
     growth therefore does not accumulate on the small host. A failed release prunes nothing, so the rollback target stays.
4. **Upgrade trigger (plan section 2).** If `docker stats` shows the worker above 80% of its limit (about 614 MiB) during an export, or the kernel
   OOM-kills the worker or Chromium, move the host from t4g.small to t4g.medium (about +$12 a month). Do not raise `mem_limit` further on the small host.
   Moving the instance is a cost change: it needs the user's approval.
5. **arm64 check.** The image is built for `linux/arm64` but the developer machine cannot run arm64 containers, so the Chromium and PDF checks
   ran on `linux/amd64` only. Follow "arm64 check" in `docs/runbooks/first-deploy.md` (section "Phase 4a (PDF exports) operator notes") on the staging
   host, with the user's approval, before the first real export. Do not trigger a real export until it prints `"ok":true`.

   **Decision tree if the check fails on the sandbox.** The staging host runs Docker Engine, whose default seccomp profile may block Chromium's
   user-namespace sandbox even though the same image passed under Podman locally.
   1. Run the in-image check on the host first (the two commands in "arm64 check"). If it prints `"ok":true`, stop here.
   2. If it fails with a sandbox or namespace error (for example "No usable sandbox", "clone ... Operation not permitted"), expect a seccomp problem.
      The Chromium seccomp profile is now in place (`infra/compose/chromium-seccomp.json`; `ssm-run.sh` ships it to `/opt/bms`, and the `worker` service
      has `security_opt: ["seccomp=/opt/bms/chromium-seccomp.json"]`). If the check still fails, confirm the file exists on the host and that
      `docker inspect` shows the profile on the worker, then redeploy and run the check again. Never use `seccomp=unconfined`.
   3. `--no-sandbox` only with the user's explicit approval, recorded as a decision in the rulings file. It is a code change (the launch flags) and a weaker
      isolation for rendering data we froze ourselves; say so when asking.
   4. No real export until the check prints `"ok":true`. Until then the export button may stay, but a request ends `pdf_failed`.
6. Migrations 0044 and 0045 are additive and backward-compatible: the previous API and worker keep running during the deploy.
   (Phase 3c's migrations are renumbered 0046 to 0048 after this merges; see the 3c ledger.)

## After deploying

1. Run the smoke script from a machine that can reach staging:
   `BMS_SESSION_FILE=<file with your staging cookies> npx tsx scripts/staging-smoke-4a.ts`
   It refuses any host but `staging.thirdpillar.us` (`production-launch.md`, part 2), prints no cookie value, requests a `month` PDF in English, polls up to 3 minutes, fetches the download
   link and checks the file starts with `%PDF-`. Sign in as a user who holds `export` (a Country Manager).
2. During that export, on the host: `docker stats --no-stream` for the worker. Peak should stay well under 768m (expect about 350 MiB).
3. Check the refresh: `select last_started_at, last_finished_at, last_error, dirty_at from report_refresh_state;`
   The last finish must be within 15 minutes and `last_error` empty. (A refresh is queued on every distribution close and every pending-rate sweep
   that resolves events, and the figures are recomputed from the database each time.)

## Operations

### Logs
Lines are one JSON object per line, on the container log group `/bms/<env>/containers`. They use the `event` key and never `alert`, so the `reporting.refresh`, `reporting.pdf`
and `reporting.sweep` lines themselves never page (the existing alarm filters on `$.alert`). One exception is indirect: a refresh job that fails all its
retries is caught by the existing `jobs.failed-watch` job, which logs `alert: job_failed` with `queue: reporting.refresh` and does page. On-call then reads the
`reporting.refresh` line and "When the dashboard shows the stale banner" below, fixes the cause, and forces a refresh with `select app.report_mark_dirty();`. They carry ids, codes and timings only, never names, figures or rendered HTML.
- `{"event":"reporting.refresh","countries","ms","ok"}` plus `"warn":"slow"` above 10 s.
- `{"event":"reporting.pdf","exportId","kind","attempt","ms","sizeBytes","outcome","error"}`; outcome is `done`, `refused`, `released`, `stale`, `skipped` or `failed`.
- `{"event":"reporting.sweep","requeued","resent","failed","purged","pruned","errors"}` every 5 minutes.
- `{"event":"deploy_image_cleanup","kept","removed"}` from `deploy.sh`.

Logs Insights example: `fields @timestamp, @message | filter @message like /"event":"reporting.pdf"/ | sort @timestamp desc | limit 50`.

Optional alarms (each is a NEW AWS resource and needs the user's approval; none exists today): a metric filter on `"event":"reporting.pdf"` with
`"outcome":"failed"`, and one on `"event":"reporting.refresh"` with `"ok":false`.

### When the dashboard shows the "stale" banner
The refresh has not finished recently or last failed. Check `report_refresh_state` (above). If `last_error` is set, read the `reporting.refresh` log line and
the worker log for that country; fix the cause. A refresh is queued whenever something marks the figures dirty; to force one, run
`select app.report_mark_dirty();` as the owner and wait for the next job, or restart the worker (the sweeper and boot also queue one). The banner clears on the
next successful refresh. Users can keep reading the last snapshot meanwhile; exports taken from it say when the data is as of.

### An export stays "queued"
1. Is the worker up and subscribed? `docker compose ps worker`, and its log for `reporting.pdf`. The API answers 503 `pdf_unavailable` if it cannot create the queue
   (the worker creates it on start; restart the worker, then retry).
2. The sweeper (every 5 minutes) re-sends a queued export that has no job or whose job finished, and fails one queued for over 60 minutes with `pdf_failed`.
   A `running` export with no heartbeat for 3 minutes is released and retried (up to 3 attempts). Look at the `reporting.sweep` line.
3. The user can request again (a new Idempotency-Key); the old row ends `failed`. Three queued or running exports per user is the limit (429 `export_limit`).

### The sweeper fails jobs
`failed` in `reporting.sweep` means exports that ran out of attempts or stayed queued too long; the user sees `pdf_failed`. Check the worker memory
(`docker stats`, kernel OOM in `dmesg`) and the Chromium line in the `reporting.pdf` log (no Chromium output is logged by design). If `errors` is above 0 the
sweeper hit a database or pg-boss error on a row: read the worker error log. Repeated OOM is the trigger in step 4 above.

### Download links
A download link is a presigned URL valid for 60 seconds, issued only after lock and permission checks at that moment. A link already issued can still be used for up
to 60 seconds after a country is locked or a permission removed. This window is accepted (plan call 11). Option if it must close: stream the file through the API instead.
Files expire 7 days after they finish (bucket lifecycle on `exports/`), after which the download is 410 `export_expired`; the sweeper also empties the frozen
`report_data` of expired exports.

### Changing permissions
A change to `packages/shared/src/permissions.ts` needs a migration that updates `app.role_permissions` and `app.locked_permissions`; the drift test in `db/` fails otherwise.

## Rollback

1. Redeploy the previous image tags for the api, worker and web. The web's `/` falls back to the old Home.
2. Migration 0044 (and 0045) are additive. Their tables and functions stay and are harmless; no down migration is run.
3. The lifecycle rule stays; it only touches `exports/`.
4. Pending `reporting.*` jobs are left to expire (14 days); the previous worker does not subscribe to those queues.
5. Restore `mem_limit` and `shm_size` to their old values only if the memory is needed back.
