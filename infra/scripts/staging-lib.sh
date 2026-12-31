#!/usr/bin/env bash
# Shared by staging-stop.sh / staging-start.sh. Staging only: resources come from bms-staging-* stack outputs.
set -euo pipefail
: "${AWS_REGION:?set AWS_REGION to the region of the environment, for example eu-central-1}"
REGION="$AWS_REGION"
if [ "${ENV_NAME:-staging}" != staging ]; then echo "refusing: these scripts only operate on staging (ENV_NAME=${ENV_NAME})" >&2; exit 2; fi
out() { # $1 stack, $2 output key
  local v
  v="$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$1" \
    --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue" --output text)"
  [ -n "$v" ] && [ "$v" != None ] || { echo "output $2 not found on $1" >&2; exit 1; }
  printf '%s' "$v"
}
INSTANCE_ID="$(out bms-staging-compute HostInstanceId)"
DB_ID="$(out bms-staging-data DbInstanceId)"
[[ "$INSTANCE_ID" =~ ^i-[0-9a-f]+$ ]] || { echo "unexpected instance id: $INSTANCE_ID" >&2; exit 1; }
[[ "$DB_ID" =~ ^[A-Za-z0-9-]+$ ]] || { echo "unexpected db id: $DB_ID" >&2; exit 1; }
# Belt and braces: the instance must carry the staging patch-group tag.
TAG="$(aws ec2 describe-instances --region "$REGION" --instance-ids "$INSTANCE_ID" \
  --query "Reservations[0].Instances[0].Tags[?Key=='bms:patch-group'].Value | [0]" --output text)"
[ "$TAG" = staging ] || { echo "refusing: $INSTANCE_ID is not tagged bms:patch-group=staging (got $TAG)" >&2; exit 2; }
