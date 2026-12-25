#!/usr/bin/env bash
# Writes production's settings that are not secret to Parameter Store, from the stack outputs and the operator's file, instead of
# copying them by hand. Run after the stacks are deployed; safe to run again (it brings the values back to what the stacks say).
# Secrets are not touched: seed-params.sh creates those. Exception to know: after a database restore, /bms/db/host points to the
# restored instance on purpose. It is therefore written only when it does not exist.
set -euo pipefail
. "$(dirname "$0")/prod-lib.sh"
require_prod_account
need() { [ -n "$2" ] || { echo "Missing: $1. Nothing was written." >&2; exit 1; }; }
APP="$(setting appDomain)"; ORIGIN="$(setting originDomain)"; SES="$(setting sesDomain)"; FROM="$(setting emailFrom)"
POOL="$(out identity VITECOGNITOUSERPOOLID)"; CLIENT="$(out identity VITECOGNITOCLIENTID)"
AUDIT="$(out data AuditBucketName)"; DB="$(out data DbInstanceId)"
need "appDomain in $PROD_FILE" "$APP"; need "originDomain in $PROD_FILE" "$ORIGIN"; need "sesDomain in $PROD_FILE" "$SES"
need "outputs of bms-prod-identity (deploy it first)" "$POOL"; need "outputs of bms-prod-identity (deploy it first)" "$CLIENT"
need "outputs of bms-prod-data (deploy it first)" "$AUDIT"; need "outputs of bms-prod-data (deploy it first)" "$DB"
HOST="$(aws rds describe-db-instances --db-instance-identifier "$DB" --query 'DBInstances[0].Endpoint.Address' --output text)"
need "the database address" "$HOST"
put() { aws ssm put-parameter --type String --overwrite --name "$1" --value "$2" >/dev/null; echo "set  $1"; }
if aws ssm get-parameter --name /bms/db/host --query Parameter.Name --output text >/dev/null 2>&1; then
  echo "kept /bms/db/host (it already exists)"
else
  put /bms/db/host "$HOST"
fi
put /bms/cognito/user-pool-id "$POOL"
put /bms/cognito/client-id "$CLIENT"
put /bms/audit-bucket "$AUDIT"
put /bms/app-base-url "https://$APP"
put /bms/origin-protocol https
put /bms/origin-domain "$ORIGIN"
put /bms/email-from "${FROM:-no-reply@$SES}"
echo "Not set here: /bms/field-signing-key, /bms/origin-tls/* (production-launch.md). /bms/twilio-mode stays unset: no message is sent."
