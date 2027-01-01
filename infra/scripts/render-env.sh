#!/usr/bin/env bash
# Run on the host by the deploy pipeline (Task 15). Renders /opt/bms/{api,worker,caddy}.env, /opt/bms/.env and TLS files
# from SSM. Every address is configuration: /bms/app-base-url, /bms/origin-protocol, /bms/origin-domain, /bms/email-from.
# Every value is read into a variable before any file is written, so a failed read stops the script (set -e).
set -euo pipefail
: "${AWS_REGION:?set AWS_REGION to the region of the environment, for example eu-central-1}"
REGION="$AWS_REGION"
OUT="${BMS_DIR:-/opt/bms}"
get() { aws ssm get-parameter --region "$REGION" --with-decryption --name "$1" --query Parameter.Value --output text; }
# Optional parameter: empty ONLY when SSM says ParameterNotFound; any other error (AccessDenied, throttling, network) fails.
opt() {
  local out err rc=0
  err="$(mktemp)"
  out="$(aws ssm get-parameter --region "$REGION" --with-decryption --name "$1" --query Parameter.Value --output text 2>"$err")" || rc=$?
  if [ "$rc" -ne 0 ]; then
    if grep -q ParameterNotFound "$err"; then rm -f "$err"; return 0; fi
    cat "$err" >&2; rm -f "$err"
    echo "failed to read $1" >&2
    return "$rc"
  fi
  rm -f "$err"
  printf '%s\n' "$out"
}
# Hostname check (also rejects newlines and anything that could inject env lines).
HOST_RE='^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$'
hostname_ok() { [[ "$2" != *$'\n'* && "$2" =~ $HOST_RE ]] || { echo "$1 is not a valid hostname" >&2; exit 2; }; }
single_line() { [[ "$2" != *$'\n'* ]] || { echo "$1 must be a single line" >&2; exit 2; }; }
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
if [ "${ENV_NAME:-}" = prod ] && [ "$ORIGIN_PROTOCOL" != https ]; then
  echo "/bms/origin-protocol must be https in production: the operator corrects it in Parameter Store" >&2; exit 2
fi
[ -z "$ORIGIN_DOMAIN" ] || hostname_ok /bms/origin-domain "$ORIGIN_DOMAIN"
COOKIE_DOMAIN="$(opt /bms/cookie-domain)"
[ -z "$COOKIE_DOMAIN" ] || hostname_ok /bms/cookie-domain "$COOKIE_DOMAIN"

DB_HOST="$(get /bms/db/host)"
APP_BASE_URL="$(get /bms/app-base-url)"
case "$APP_BASE_URL" in https://*) ;; *) echo "/bms/app-base-url must be an https:// URL (viewers are always HTTPS)" >&2; exit 2 ;; esac
# Full TLS verification against the RDS CA baked into the images (infra/certs, infra/docker/Dockerfile).
DB_TLS="sslmode=verify-full&sslrootcert=/etc/bms/rds-ca.pem"
enc() { python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }
API_PW="$(get /bms/db/api-password)";       API_PW_ENC="$(enc "$API_PW")"
WORKER_PW="$(get /bms/db/worker-password)"; WORKER_PW_ENC="$(enc "$WORKER_PW")"
BOSS_PW="$(get /bms/db/boss-password)";     BOSS_PW_ENC="$(enc "$BOSS_PW")"
ID_HMAC_KEY="$(get /bms/id-hmac-key)"
ID_NUMBER_KEY_ID="$(get /bms/id-number-key-id)"
POOL_ID="$(get /bms/cognito/user-pool-id)"
CLIENT_ID="$(get /bms/cognito/client-id)"
# SES sandbox while staging: only verified recipient addresses receive mail.
SES_FROM="$(get /bms/email-from)"
# Optional: the address family emails come from and are answered to (a shared inbox staff read). Unset: SES_FROM.
SES_FAMILY_FROM="$(opt /bms/email-family-from)"
AUDIT_BUCKET="$(get /bms/audit-bucket)"
FILES_BUCKET="$(get /bms/files-bucket)"
# Field app. Optional here: the API itself refuses to start in production without FIELD_SIGNING_KEY (operator creates it with
# scripts/field-signing-key.ts); the minimum version defaults to 0.0.0 in the API.
FIELD_CLIENT_ID="$(opt /bms/cognito/field-client-id)"
FIELD_SIGNING_KEY="$(opt /bms/field-signing-key)"
FIELD_APP_MIN_VERSION="$(opt /bms/field-app-min-version)"
FIELD_ONLINE_TIMEOUT_MS="$(opt /bms/field-online-timeout-ms)"
if [[ -n "$FIELD_ONLINE_TIMEOUT_MS" && ! "$FIELD_ONLINE_TIMEOUT_MS" =~ ^0*[1-9][0-9]*$ ]]; then
  echo "/bms/field-online-timeout-ms must be a positive whole number of milliseconds" >&2
  exit 2
fi
# Key of the public pages' rate counters (SecureString; openssl rand -base64 32). Optional here: the API refuses to start in production without it.
PUBLIC_RATE_KEY="$(opt /bms/public-rate-key)"
# alias/bms-<env>-messaging, written by the compute stack. Optional: without it the API still boots (and the worker skips the daily sync) and saving Twilio settings says the secret store is unavailable.
MESSAGING_KEY_ALIAS="$(opt /bms/messaging-key-alias)"
# Family messages go through real Twilio only when /bms/twilio-mode is exactly "live"; unset or "fake" sends nothing (the worker's default).
TWILIO_MODE="$(opt /bms/twilio-mode)"
case "$TWILIO_MODE" in ''|fake|live) ;; *) echo "/bms/twilio-mode must be live or fake (got: $TWILIO_MODE)" >&2; exit 2 ;; esac
# Staging: comma-separated E.164 numbers, the only ones any message may go to (the worker refuses to start on a malformed entry).
ALLOWED_RECIPIENTS="$(opt /bms/messaging-allowed-recipients)"
[[ -z "$ALLOWED_RECIPIENTS" || "$ALLOWED_RECIPIENTS" =~ ^[+0-9,\ ]+$ ]] || { echo "/bms/messaging-allowed-recipients must be E.164 numbers separated by commas" >&2; exit 2; }
# Production going live to every family: "yes", on top of twilio-mode=live (the worker refuses live without this or the list above).
ALL_RECIPIENTS="$(opt /bms/messaging-all-recipients)"
case "$ALL_RECIPIENTS" in
  '') ;;
  yes) [ "${ENV_NAME:-}" = prod ] || { echo "/bms/messaging-all-recipients is for production only (ENV_NAME=prod): the operator deletes it here" >&2; exit 2; } ;;
  *) echo "/bms/messaging-all-recipients must be yes, or not exist" >&2; exit 2 ;;
esac
# Open Exchange Rates app id (SecureString) for the worker's daily rates feed and the API's "Get today's prices" button. Optional: without it the feed logs rates_feed.off and the button says it is not set up.
OXR_APP_ID="$(opt /bms/oxr-app-id)"
[[ -z "$OXR_APP_ID" || "$OXR_APP_ID" =~ ^[A-Za-z0-9]+$ ]] || { echo "/bms/oxr-app-id must be letters and digits only" >&2; exit 2; }
for v in OXR_APP_ID TWILIO_MODE ALL_RECIPIENTS ALLOWED_RECIPIENTS DB_HOST APP_BASE_URL ID_HMAC_KEY ID_NUMBER_KEY_ID POOL_ID CLIENT_ID SES_FROM SES_FAMILY_FROM AUDIT_BUCKET FILES_BUCKET FIELD_CLIENT_ID FIELD_SIGNING_KEY FIELD_APP_MIN_VERSION FIELD_ONLINE_TIMEOUT_MS PUBLIC_RATE_KEY MESSAGING_KEY_ALIAS; do single_line "$v" "${!v}"; done
if [ "$ORIGIN_PROTOCOL" = https ]; then
  TLS_CERT="$(get /bms/origin-tls/cert)"
  TLS_KEY="$(get /bms/origin-tls/key)"
fi

# One env file per container: a secret is only present in the container that needs it.
{
  echo "DATABASE_URL=postgres://bms_api:${API_PW_ENC}@${DB_HOST}:5432/bms?${DB_TLS}"
  echo "ID_HMAC_KEY=$ID_HMAC_KEY"
  echo "ID_NUMBER_KEY_ID=$ID_NUMBER_KEY_ID"
  [ -z "$MESSAGING_KEY_ALIAS" ] || echo "MESSAGING_KEY_ALIAS=$MESSAGING_KEY_ALIAS"
  echo "FILES_BUCKET=$FILES_BUCKET"
  [ -z "$FIELD_SIGNING_KEY" ] || echo "FIELD_SIGNING_KEY=$FIELD_SIGNING_KEY"
  [ -z "$FIELD_APP_MIN_VERSION" ] || echo "FIELD_APP_MIN_VERSION=$FIELD_APP_MIN_VERSION"
  [ -z "$FIELD_ONLINE_TIMEOUT_MS" ] || echo "FIELD_ONLINE_TIMEOUT_MS=$FIELD_ONLINE_TIMEOUT_MS"
  [ -z "$PUBLIC_RATE_KEY" ] || echo "PUBLIC_RATE_KEY=$PUBLIC_RATE_KEY"
  [ -z "$OXR_APP_ID" ] || echo "OXR_APP_ID=$OXR_APP_ID"
  echo "COGNITO_USER_POOL_ID=$POOL_ID"
  echo "COGNITO_CLIENT_ID=$CLIENT_ID"
  [ -z "$FIELD_CLIENT_ID" ] || echo "COGNITO_FIELD_CLIENT_ID=$FIELD_CLIENT_ID"
  echo "APP_BASE_URL=$APP_BASE_URL"
  # Optional cookie Domain (default: host-only cookies; always Secure).
  [ -z "$COOKIE_DOMAIN" ] || echo "COOKIE_DOMAIN=$COOKIE_DOMAIN"
  echo "AWS_REGION=$REGION"
} > "$OUT/api.env"
{
  echo "DATABASE_URL=postgres://bms_worker:${WORKER_PW_ENC}@${DB_HOST}:5432/bms?${DB_TLS}"
  echo "BOSS_DATABASE_URL=postgres://bms_boss:${BOSS_PW_ENC}@${DB_HOST}:5432/bms?${DB_TLS}"
  # The worker unseals the token behind a message's link when it sends (never the HMAC key: it does not seal or match ID numbers).
  echo "ID_NUMBER_KEY_ID=$ID_NUMBER_KEY_ID"
  [ -z "$MESSAGING_KEY_ALIAS" ] || echo "MESSAGING_KEY_ALIAS=$MESSAGING_KEY_ALIAS"
  echo "APP_BASE_URL=$APP_BASE_URL"
  echo "SES_FROM=$SES_FROM"
  [ -z "$SES_FAMILY_FROM" ] || echo "SES_FAMILY_FROM=$SES_FAMILY_FROM"
  [ -z "$TWILIO_MODE" ] || echo "TWILIO_MODE=$TWILIO_MODE"
  [ -z "$ALLOWED_RECIPIENTS" ] || echo "MESSAGING_ALLOWED_RECIPIENTS=$ALLOWED_RECIPIENTS"
  [ -z "$ALL_RECIPIENTS" ] || echo "MESSAGING_ALL_RECIPIENTS=$ALL_RECIPIENTS"
  [ -z "$OXR_APP_ID" ] || echo "OXR_APP_ID=$OXR_APP_ID"
  echo "AUDIT_BUCKET=$AUDIT_BUCKET"
  echo "FILES_BUCKET=$FILES_BUCKET"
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
  printf '%s\n' "$TLS_CERT" > "$OUT/tls/cert.pem"
  printf '%s\n' "$TLS_KEY" > "$OUT/tls/key.pem"
else
  # http mode needs no certificate; drop any stale one so a mode switch is explicit.
  rm -f "$OUT/tls/cert.pem" "$OUT/tls/key.pem"
fi
