#!/usr/bin/env bash
# Run on the host by the deploy pipeline (Task 15). Renders /opt/bms/.env and TLS files from SSM.
set -euo pipefail
REGION="${AWS_REGION:-us-east-1}"
get() { aws ssm get-parameter --region "$REGION" --with-decryption --name "$1" --query Parameter.Value --output text; }
umask 077
DB_HOST="$(get /bms/db/host)"
enc() { python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }
{
  echo "DATABASE_URL=postgres://bms_api:$(enc "$(get /bms/db/api-password)")@${DB_HOST}:5432/bms?sslmode=require"
  echo "WORKER_DATABASE_URL=postgres://bms_worker:$(enc "$(get /bms/db/worker-password)")@${DB_HOST}:5432/bms?sslmode=require"
  echo "BOSS_DATABASE_URL=postgres://bms_boss:$(enc "$(get /bms/db/boss-password)")@${DB_HOST}:5432/bms?sslmode=require"
  echo "ID_HMAC_KEY=$(get /bms/id-hmac-key)"
  echo "COGNITO_USER_POOL_ID=$(get /bms/cognito/user-pool-id)"
  echo "COGNITO_CLIENT_ID=$(get /bms/cognito/client-id)"
  echo "APP_BASE_URL=$(get /bms/app-base-url)"
  echo "ORIGIN_DOMAIN=$(get /bms/origin-domain)"
  echo "AWS_REGION=$REGION"
} > /opt/bms/.env
mkdir -p /opt/bms/tls
get /bms/origin-tls/cert > /opt/bms/tls/cert.pem
get /bms/origin-tls/key > /opt/bms/tls/key.pem
