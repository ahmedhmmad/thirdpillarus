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
# Also set by hand/pipeline: /bms/db/host, /bms/cognito/*, /bms/app-base-url, /bms/origin-domain, /bms/origin-tls/{cert,key}
