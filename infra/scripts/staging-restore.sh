#!/usr/bin/env bash
# Put the staging database back to a snapshot of staging-snapshot.sh, or to a moment of the last day. Staging only.
# EVERYTHING anybody saved in staging after that point leaves the system. The replaced database is kept, under another name.
# usage: AWS_PROFILE=bms-staging AWS_REGION=eu-central-1 infra/scripts/staging-restore.sh                       lists what can be restored
#                                                        infra/scripts/staging-restore.sh bms-staging-test-...   a snapshot
#                                                        infra/scripts/staging-restore.sh --at 2027-01-02T10:00:00Z   a moment (UTC)
# How: restore into a new instance while staging runs; stop the host; swap the two names, so the database keeps its address and
# neither Parameter Store nor CloudFormation changes; start the host; run the migrations the restored data does not have yet.
set -euo pipefail
export MSYS_NO_PATHCONV=1 AWS_PAGER=""
MODE=list; POINT=""
case "${1:-}" in
  '') ;;
  --at) MODE=moment; POINT="${2:-}"
    [[ "$POINT" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || { echo "--at needs a UTC time such as 2027-01-02T10:00:00Z" >&2; exit 2; } ;;
  *) MODE=snapshot; POINT="$1"
    [[ "$POINT" =~ ^bms-staging-test-[0-9]{8}-[0-9]{6}$ ]] || { echo "$POINT is not a snapshot of staging-snapshot.sh; run this script without arguments to list them" >&2; exit 2; } ;;
esac
HERE="$(dirname "$0")"
. "$HERE/staging-lib.sh"

db() { aws rds describe-db-instances --region "$REGION" --db-instance-identifier "$1" --query "DBInstances[0].$2" --output text; }
# Waits until instance $1 exists under that name and is available. `aws rds wait` gives up at once on a name that does not exist yet.
wait_db() {
  local i s=""
  for ((i = 0; i < ${DB_TRIES:-240}; i++)); do
    s="$(db "$1" DBInstanceStatus 2>/dev/null || true)"
    [ "$s" != available ] || return 0
    sleep 15
  done
  echo "$1 is not available (last status: ${s:-not found})" >&2
  return 1
}
rename() { aws rds modify-db-instance --region "$REGION" --db-instance-identifier "$1" --new-db-instance-identifier "$2" --apply-immediately >/dev/null && wait_db "$2"; }

if [ "$MODE" = list ]; then
  echo "snapshots:"
  aws rds describe-db-snapshots --region "$REGION" --snapshot-type manual \
    --query "sort_by(DBSnapshots[?starts_with(DBSnapshotIdentifier,'bms-staging-test-')],&SnapshotCreateTime)[].[DBSnapshotIdentifier,Status]" --output text
  echo "moments (--at), up to: $(db "$DB_ID" LatestRestorableTime), about one day back"
  exit 0
fi

[ "$(db "$DB_ID" DBInstanceStatus)" = available ] || { echo "the staging database is not available: run staging-start.sh first, then try again" >&2; exit 1; }
if [ "$MODE" = snapshot ]; then
  got="$(aws rds describe-db-snapshots --region "$REGION" --db-snapshot-identifier "$POINT" --query 'DBSnapshots[0].[Status,DBInstanceIdentifier]' --output text | tr '\t' ' ')"
  [ "$got" = "available $DB_ID" ] || { echo "refusing: $POINT is not a ready snapshot of $DB_ID (got: $got)" >&2; exit 2; }
fi

STAMP="$(date -u +%m%d%H%M%S)"
NEW="${DB_ID}-new-${STAMP}"; OLD="${DB_ID}-old-${STAMP}"
[ "${#NEW}" -le 63 ] || { echo "the name $NEW is longer than the 63 characters RDS allows" >&2; exit 1; }

echo "This puts staging back to: $POINT"
echo "Everything saved in staging after that, by anybody, leaves the system. Do not deploy to staging until this ends."
if [ "${CONFIRM:-}" != restore ]; then
  read -r -p "Type restore to go on: " answer || answer=""
  [ "$answer" = restore ] || { echo "nothing was changed" >&2; exit 2; }
fi

# The same settings as the running instance: a restore does not copy them by itself.
read -ra SGS <<<"$(db "$DB_ID" 'VpcSecurityGroups[].VpcSecurityGroupId' | tr '\t' ' ')"
read -ra LOGS <<<"$(db "$DB_ID" 'EnabledCloudwatchLogsExports' | tr '\t' ' ')"
RETENTION="$(db "$DB_ID" BackupRetentionPeriod)"
TAGS="$(aws rds describe-db-instances --region "$REGION" --db-instance-identifier "$DB_ID" --query "DBInstances[0].TagList[?!starts_with(Key,'aws:')]" --output json)"
SAME=(--db-instance-class "$(db "$DB_ID" DBInstanceClass)" --db-subnet-group-name "$(db "$DB_ID" DBSubnetGroup.DBSubnetGroupName)"
  --vpc-security-group-ids "${SGS[@]}" --db-parameter-group-name "$(db "$DB_ID" 'DBParameterGroups[0].DBParameterGroupName')"
  --no-multi-az --no-publicly-accessible --no-deletion-protection --auto-minor-version-upgrade)
if [ "${#LOGS[@]}" -gt 0 ] && [ "${LOGS[0]}" != None ]; then SAME+=(--enable-cloudwatch-logs-exports "${LOGS[@]}"); fi
if [ "$(tr -d '[:space:]' <<<"$TAGS")" != '[]' ]; then SAME+=(--tags "$TAGS"); fi

echo "1/4 restoring into $NEW (15 to 30 minutes; staging still runs)"
if [ "$MODE" = snapshot ]; then
  aws rds restore-db-instance-from-db-snapshot --region "$REGION" --db-snapshot-identifier "$POINT" --db-instance-identifier "$NEW" "${SAME[@]}" >/dev/null
else
  aws rds restore-db-instance-to-point-in-time --region "$REGION" --source-db-instance-identifier "$DB_ID" --target-db-instance-identifier "$NEW" \
    --restore-time "$POINT" "${SAME[@]}" >/dev/null
fi
wait_db "$NEW" || { echo "staging was not changed. Look at $NEW in the RDS console, and delete it if it is not needed." >&2; exit 1; }

# From here the host is down: whatever goes wrong, say what state things are in and how to come back.
echo "2/4 stopping the host"
trap 'echo "FAILED. The host may be stopped: run infra/scripts/staging-start.sh. If $OLD exists and $DB_ID does not, first rename it back: aws rds modify-db-instance --region $REGION --db-instance-identifier $OLD --new-db-instance-identifier $DB_ID --apply-immediately" >&2' ERR
aws ec2 stop-instances --region "$REGION" --instance-ids "$INSTANCE_ID" >/dev/null
aws ec2 wait instance-stopped --region "$REGION" --instance-ids "$INSTANCE_ID"

echo "3/4 swapping the databases"
rename "$DB_ID" "$OLD"
if ! rename "$NEW" "$DB_ID"; then
  # Give the name back only if nobody has it: the rename may have been accepted and only be slow.
  if db "$DB_ID" DBInstanceStatus >/dev/null 2>&1; then
    echo "$NEW was renamed to $DB_ID but is not ready yet" >&2
  else
    echo "could not rename $NEW; putting the previous database back" >&2
    rename "$OLD" "$DB_ID"
  fi
  false
fi
aws rds modify-db-instance --region "$REGION" --db-instance-identifier "$DB_ID" --backup-retention-period "$RETENTION" --apply-immediately >/dev/null

echo "4/4 starting the host and running the migrations"
aws ec2 start-instances --region "$REGION" --instance-ids "$INSTANCE_ID" >/dev/null
aws ec2 wait instance-status-ok --region "$REGION" --instance-ids "$INSTANCE_ID"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
[[ "$ACCOUNT" =~ ^[0-9]{12}$ ]] || { echo "unexpected account id" >&2; false; }
# The release on the host, with the host's own copy of deploy.sh: a deploy after the restore point added migrations the restored data lacks.
SCRIPT="set -eu
cd /opt/bms
REGISTRY='${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/bms/staging' ENV_NAME=staging AWS_REGION='${REGION}' TAG=\"\$(cat current-tag)\" ./scripts/deploy.sh migrate"
PARAMS="$(SCRIPT="$SCRIPT" node -e 'console.log(JSON.stringify({commands:[process.env.SCRIPT],executionTimeout:["900"]}))')"
CMD=""
for ((i = 0; i < 24; i++)); do # the SSM agent needs a moment after a start
  CMD="$(aws ssm send-command --region "$REGION" --instance-ids "$INSTANCE_ID" --document-name AWS-RunShellScript --parameters "$PARAMS" --query Command.CommandId --output text 2>/dev/null || true)"
  [ -z "$CMD" ] || break
  sleep 5
done
[ -n "$CMD" ] || { echo "the host does not answer SSM" >&2; false; }
STATUS=Pending
for ((i = 0; i < 200; i++)); do
  STATUS="$(aws ssm get-command-invocation --region "$REGION" --command-id "$CMD" --instance-id "$INSTANCE_ID" --query Status --output text 2>/dev/null || echo Pending)"
  case "$STATUS" in Success | Failed | Cancelled | TimedOut) break ;; esac
  sleep 5
done
if [ "$STATUS" != Success ]; then
  aws ssm get-command-invocation --region "$REGION" --command-id "$CMD" --instance-id "$INSTANCE_ID" --query '[StandardOutputContent,StandardErrorContent]' --output text >&2 || true
  echo "the migrations ended with $STATUS" >&2
  false
fi
bash "$HERE/staging-start.sh"
trap - ERR
echo "done: staging is back to $POINT"
echo "The replaced database is kept as $OLD and is billed until you delete it. Once staging looks right:"
echo "  aws rds delete-db-instance --region $REGION --db-instance-identifier $OLD --skip-final-snapshot"
