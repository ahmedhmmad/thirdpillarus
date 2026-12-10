# BMS infrastructure (CDK)

Stacks (per env `prod|staging`, us-east-1; DR vault in us-west-2): network, data, compute, edge, identity, backup (+backup-dr), monitoring.
Synth without AWS access: `pnpm --filter infra exec cdk synth -c env=prod` (dummy account 000000000000). Context keys: see `bin/bms.ts`.

## First deploy order (Task 15)
1. Deploy stacks. Create the SecureString params with `scripts/seed-params.sh` (CloudFormation cannot create SecureStrings). Set `/bms/db/host`, `/bms/cognito/*` (from identity outputs), `/bms/app-base-url`, `/bms/origin-domain`.
2. Run `scripts/db-bootstrap.sql` once from the deploy pipeline/operator role (the EC2 host cannot read the master secret) as the RDS master (secret `bms_master`) after migrations created the NOLOGIN roles. Creates login users bms_api, bms_worker, bms_migrator and bms_boss (pg-boss: CREATE on the database).
3. The edge stack's OriginSecretSync custom resource runs on every edge deploy: it sets CloudFront's `x-origin-secret` from the current SSM value (creating the first real value if absent), so no manual invoke is needed and a stack update never resets a rotated header. The header is not declared in the template. The scheduled Lambda (every 30 days) first repairs any CloudFront/SSM mismatch, and only rotates when they agree, so CloudFront always holds the current or previous value the API accepts.
4. Point the origin domain A record at the host Elastic IP. CloudFront -> origin is HTTPS only; ACM certs cannot attach to EC2, so Caddy terminates TLS with a public certificate for the origin domain issued by the operator (DNS-01) and stored in `/bms/origin-tls/{cert,key}` (renew before 90 days; `render-env.sh` writes it to the host).
5. Deploy: `scripts/render-env.sh` then `docker compose up -d` (see `compose/docker-compose.yml`). The SPA is synced to the web bucket: `index.html` is no-cache via CloudFront; `/assets/*` is immutable for a year. SPA fallback is a viewer-request function on the S3 behavior only, so API 404s are not rewritten.

Optional: `-c enableGuardDuty=true`, `-c enableMalwareProtection=true` (files bucket, Phase 2). Backup Vault Lock turns compliance-immutable after 3 days.
