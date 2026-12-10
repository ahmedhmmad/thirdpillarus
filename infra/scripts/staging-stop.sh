#!/usr/bin/env bash
# Stop staging to save cost: EC2 host first (no writers), then RDS. Staging only.
# RDS restarts itself after 7 days; the compute stack's daily RdsRestop Lambda stops it again while the host is stopped.
set -euo pipefail
. "$(dirname "$0")/staging-lib.sh"
echo "stopping EC2 $INSTANCE_ID"
aws ec2 stop-instances --region "$REGION" --instance-ids "$INSTANCE_ID" >/dev/null
aws ec2 wait instance-stopped --region "$REGION" --instance-ids "$INSTANCE_ID"
status="$(aws rds describe-db-instances --region "$REGION" --db-instance-identifier "$DB_ID" --query 'DBInstances[0].DBInstanceStatus' --output text)"
if [ "$status" = available ]; then
  echo "stopping RDS $DB_ID"
  aws rds stop-db-instance --region "$REGION" --db-instance-identifier "$DB_ID" >/dev/null
else
  echo "RDS $DB_ID is $status; not stopping"
fi
echo "staging stopped"
