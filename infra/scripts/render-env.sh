#!/usr/bin/env bash
# Run on the host by the deploy pipeline (Task 15). Renders /opt/bms/{api,worker,caddy}.env, /opt/bms/.env and TLS files
# from SSM. Every address is configuration: /bms/app-base-url, /bms/origin-protocol, /bms/origin-domain, /bms/email-from.
set -euo pipefail
REGION="${AWS_REGION:-us-east-1}"
OUT="${BMS_DIR:-/opt/bms}"
get() { aws ssm get-parameter --region "$REGION" --with-decryption --name "$1" --query Parameter.Value --output text; }
# Optional parameter: empty output when it does not exist.
opt() { aws ssm get-parameter --region "$REGION" --with-decryption --name "$1" --query Parameter.Value --output text 2>/dev/null || true; }
umask 077

# Origin mode. http is the staging-only exception (CDK refuses it for prod); https is the default and the target.
ORIGIN_PROTOCOL="$(opt /bms/origin-protocol)"
ORIGIN_PROTOCOL="${ORIGIN_PROTOCOL:-https}"
ORIGIN_DOMAIN="$(opt /bms/origin-domain)"
case "$ORIGIN_PROTOCOL" in
  http)  ORIGIN_PORT=80;  SITE=":80"; TLS=tls_none ;;
  https) ORIGIN_PORT=443; TLS=tls_files
         [ -n "$ORIGIN_DOMAIN" ] || { echo "/bms/origin-domain is required when /bms/origin-protocol=https" >&2; exit 2; }
         SITE="https://${ORIGIN_DOMAIN}" ;;
  *) echo "/bms/origin-protocol must be http or https (got: $ORIGIN_PROTOCOL)" >&2; exit 2 ;;
esac

DB_HOST="$(get /bms/db/host)"
APP_BASE_URL="$(get /bms/app-base-url)"
case "$APP_BASE_URL" in https://*) ;; *) echo "/bms/app-base-url must be an https:// URL (viewers are always HTTPS)" >&2; exit 2 ;; esac
enc() { python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }
# One env file per container: a secret is only present in the container that needs it.
{
  echo "DATABASE_URL=postgres://bms_api:$(enc "$(get /bms/db/api-password)")@${DB_HOST}:5432/bms?sslmode=require"
  echo "ID_HMAC_KEY=$(get /bms/id-hmac-key)"
  echo "COGNITO_USER_POOL_ID=$(get /bms/cognito/user-pool-id)"
  echo "COGNITO_CLIENT_ID=$(get /bms/cognito/client-id)"
  echo "APP_BASE_URL=$APP_BASE_URL"
  # Optional cookie settings (default: host-only cookies named bms_session / bms_csrf; always Secure).
  v="$(opt /bms/cookie-domain)"; [ -z "$v" ] || echo "COOKIE_DOMAIN=$v"
  echo "AWS_REGION=$REGION"
} > "$OUT/api.env"
{
  echo "DATABASE_URL=postgres://bms_worker:$(enc "$(get /bms/db/worker-password)")@${DB_HOST}:5432/bms?sslmode=require"
  echo "BOSS_DATABASE_URL=postgres://bms_boss:$(enc "$(get /bms/db/boss-password)")@${DB_HOST}:5432/bms?sslmode=require"
  echo "APP_BASE_URL=$APP_BASE_URL"
  # SES sandbox while staging: only verified recipient addresses receive mail.
  echo "SES_FROM=$(get /bms/email-from)"
  echo "AUDIT_BUCKET=$(get /bms/audit-bucket)"
  echo "AWS_REGION=$REGION"
} > "$OUT/worker.env"
{
  echo "ORIGIN_PROTOCOL=$ORIGIN_PROTOCOL"
  echo "ORIGIN_DOMAIN=$ORIGIN_DOMAIN"
  echo "CADDY_SITE_ADDRESS=$SITE"
  echo "CADDY_TLS=$TLS"
} > "$OUT/caddy.env"
# Compose project env file: interpolates the single published port.
echo "ORIGIN_PORT=$ORIGIN_PORT" > "$OUT/.env"
mkdir -p "$OUT/tls"
if [ "$ORIGIN_PROTOCOL" = https ]; then
  get /bms/origin-tls/cert > "$OUT/tls/cert.pem"
  get /bms/origin-tls/key > "$OUT/tls/key.pem"
else
  # http mode needs no certificate; drop any stale one so a mode switch is explicit.
  rm -f "$OUT/tls/cert.pem" "$OUT/tls/key.pem"
fi
