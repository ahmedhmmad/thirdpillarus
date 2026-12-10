# Incident runbook (one page)

Declare an incident when: suspected data exposure, a compromised account or key, a staff-safety concern for a beneficiary, or prolonged outage. Write down times as you go.

## Who to call (fill in before go-live)
| Role | Name | Phone | Backup |
|---|---|---|---|
| Incident lead (engineering) | `<TBD>` | `<TBD>` | `<TBD>` |
| Data protection / security officer | `<TBD>` | `<TBD>` | `<TBD>` |
| Executive director | `<TBD>` | `<TBD>` | `<TBD>` |
| Country director (per country) | `<TBD>` | `<TBD>` | `<TBD>` |
| Legal counsel | `<TBD>` | `<TBD>` | `<TBD>` |
| AWS support | Support case, severity per plan | | |

## First 15 minutes
1. Incident lead takes charge; open a private channel; note UTC start time.
2. Preserve evidence: do not delete logs. CloudWatch `/bms/<env>/containers`, CloudTrail, audit log (immutable copies in the Object-Lock audit bucket).
3. Contain first (below), investigate second.

## Country lockdown (one country's data or users)
1. In Cognito, disable the affected country's users (or all users with that country attribute): `aws cognito-idp admin-disable-user --user-pool-id <pool> --username <u>`; then `admin-user-global-sign-out` to revoke sessions.
2. Remove or reduce the country's permissions via the System Admin UI (role grants), or revoke by deleting the country scope rows. Row-level security keeps other countries unaffected.
3. If the whole service must stop: scale the API down on the host (`docker compose stop api worker` via SSM), or disable the CloudFront distribution. CloudFront will then serve nothing; announce to staff.
4. Record who was disabled and when; re-enable only after the lead signs off.

## Key and secret rotation
- **Origin secret** (CloudFront to API header): invoke the rotation Lambda from the edge stack (`aws lambda invoke --function-name <edge rotation fn> out.json`). It first repairs any CloudFront/SSM mismatch, and rotates only when they agree; the API accepts current and previous. Expect a brief window of 403 on `/api` while the distribution updates (same on any edge deploy).
- **ID-number HMAC key** (`/bms/id-hmac-key`): do NOT rotate casually. The key makes the stored ID-number lookup hashes; changing it breaks every lookup until all rows are re-hashed. Treat a leak as a planned migration: generate a new key, run a re-hash job, then switch. Until then, rely on the KMS-encrypted ID numbers staying private. Involve the data protection officer.
- **DB role passwords** (`/bms/db/*-password`): put the new value in SSM, run `db-bootstrap.sql` (idempotent, resets passwords) as the RDS master, then `render-env.sh` and `docker compose up -d --force-recreate` on the host.
- **Cognito / IdP client secrets**: rotate in the provider and Secrets Manager, redeploy identity stack.
- **Deploy role**: if the CI role is suspected, remove the GitHub OIDC trust condition first.

## Regulator and affected-person notification
Placeholder, to be completed with counsel before go-live: which regulator(s) per country, the deadline (for example 72 hours from awareness where GDPR-style law applies), who decides, the template text, and how affected beneficiaries are told safely (in some contexts contact itself is a risk). Nothing is sent without the executive director and counsel approving. Notification owner: `<TBD per counsel>`. Regulator contacts: `<TBD per counsel>`.

## After
Restore service (see `infra/scripts/restore-drill.md` if data restore is needed), write a blameless post-incident review within 5 working days, and file fixes as tasks.

## Known residual: audit export window
The nightly audit export reads rows by id high-water mark. A transaction that allocated audit ids before 00:15 and committed after it would be missed. db-bootstrap.sql caps idle-in-transaction time at 10 minutes (bms_api, bms_worker) and statements at 5 minutes (bms_api only, so large worker exports are not cut off). These limits stop stalled or idle transactions; they do not bound a transaction that stays busy. App transactions (withTx) are short request scopes, so the residual is theoretical. PostgreSQL 17 transaction_timeout would give a hard cap. Settings apply to new sessions only: restart services after running bootstrap. If the export verification ever reports a chain gap, re-export that day.
