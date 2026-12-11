#!/usr/bin/env bash
# Start staging: RDS first (wait until available), then the EC2 host, then wait for the API /health via SSM.
set -euo pipefail
. "$(dirname "$0")/staging-lib.sh"
HEALTH_TRIES="${HEALTH_TRIES:-40}"
db_status() { aws rds describe-db-instances --region "$REGION" --db-instance-identifier "$DB_ID" --query 'DBInstances[0].DBInstanceStatus' --output text; }
status="$(db_status)"
if [ "$status" = stopping ]; then
  # start-db-instance fails while stopping: wait until stopped first (the CLI has no db-instance-stopped waiter).
  echo "RDS $DB_ID is stopping; waiting for stopped"
  for ((i = 0; i < 120; i++)); do status="$(db_status)"; [ "$status" = stopping ] || break; sleep 10; done
  [ "$status" = stopped ] || { echo "RDS $DB_ID did not reach stopped (status: $status)" >&2; exit 1; }
fi
if [ "$status" = stopped ]; then
  echo "starting RDS $DB_ID"
  aws rds start-db-instance --region "$REGION" --db-instance-identifier "$DB_ID" >/dev/null
fi
aws rds wait db-instance-available --region "$REGION" --db-instance-identifier "$DB_ID"
echo "starting EC2 $INSTANCE_ID"
aws ec2 start-instances --region "$REGION" --instance-ids "$INSTANCE_ID" >/dev/null
aws ec2 wait instance-status-ok --region "$REGION" --instance-ids "$INSTANCE_ID"
# /health is instance-local (not routed by CloudFront): probe it inside the api container through SSM.
PROBE='docker exec "$(docker ps -qf name=api | head -n1)" node -e "fetch(\"http://127.0.0.1:3000/health\").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"'
PARAMS="$(PROBE="$PROBE" node -e 'console.log(JSON.stringify({commands:[process.env.PROBE]}))')"
for ((i = 0; i < HEALTH_TRIES; i++)); do
  cmd="$(aws ssm send-command --region "$REGION" --instance-ids "$INSTANCE_ID" --document-name AWS-RunShellScript \
    --parameters "$PARAMS" --query Command.CommandId --output text 2>/dev/null || true)"
  if [ -n "$cmd" ]; then
    sleep 5
    st="$(aws ssm get-command-invocation --region "$REGION" --command-id "$cmd" --instance-id "$INSTANCE_ID" --query Status --output text 2>/dev/null || true)"
    if [ "$st" = Success ]; then echo "staging healthy"; exit 0; fi
  else
    sleep 5
  fi
done
echo "API did not report healthy; check the host (SSM Session Manager)" >&2
exit 1
