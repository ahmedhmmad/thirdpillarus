#!/usr/bin/env bash
# One-time, operator-run (CloudFormation cannot create SecureString parameters). Creates empty-safe random values.
set -euo pipefail
REGION="${AWS_REGION:-us-east-1}"
put() { aws ssm put-parameter --region "$REGION" --type SecureString --name "$1" --value "$2" --no-overwrite; }
rnd() { openssl rand -hex 32; }
put /bms/origin-secret "$(rnd)"      # rotated every 30 days by the edge stack Lambda; the API accepts current + previous version
put /bms/id-hmac-key "$(rnd)"
put /bms/db/api-password "$(rnd)"
put /bms/db/worker-password "$(rnd)"
put /bms/db/migrator-password "$(rnd)"
put /bms/db/boss-password "$(rnd)"
# Also set by hand/pipeline (all addresses are configuration, read by render-env.sh):
#   /bms/db/host, /bms/cognito/*, /bms/audit-bucket
#   /bms/app-base-url     https://<CloudFront domain or app domain>
#   /bms/email-from       sender on the verified SES domain, e.g. no-reply@<sesDomain>
#   /bms/origin-protocol  http (staging before a domain; must match CDK -c originProtocol) | https (default)
#   /bms/origin-domain    required for https; optional for http
#   /bms/origin-tls/{cert,key}  https mode only
#   /bms/cookie-domain    optional; omit for host-only cookies (recommended)
