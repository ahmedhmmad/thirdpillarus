#!/usr/bin/env bash
# Take a snapshot of the staging database before trying something, to go back to with staging-restore.sh. Staging only.
# usage: AWS_PROFILE=bms-staging AWS_REGION=eu-central-1 infra/scripts/staging-snapshot.sh
# Changes nothing in the system: staging keeps running. The snapshot stays (and costs a little storage) until somebody deletes it.
set -euo pipefail
export MSYS_NO_PATHCONV=1 AWS_PAGER=""
. "$(dirname "$0")/staging-lib.sh"
status="$(aws rds describe-db-instances --region "$REGION" --db-instance-identifier "$DB_ID" --query 'DBInstances[0].DBInstanceStatus' --output text)"
[ "$status" = available ] || { echo "the staging database is $status, not available: run staging-start.sh first, then try again" >&2; exit 1; }
SNAP="bms-staging-test-$(date -u +%Y%m%d-%H%M%S)"
echo "taking snapshot $SNAP of $DB_ID (a few minutes)"
aws rds create-db-snapshot --region "$REGION" --db-instance-identifier "$DB_ID" --db-snapshot-identifier "$SNAP" >/dev/null
aws rds wait db-snapshot-available --region "$REGION" --db-snapshot-identifier "$SNAP"
echo "snapshot ready: $SNAP"
echo "go back to it:  infra/scripts/staging-restore.sh $SNAP"
echo "delete it:      aws rds delete-db-snapshot --region $REGION --db-snapshot-identifier $SNAP"
