#!/usr/bin/env bash
# Pipeline/operator side: ships infra/compose + infra/scripts to the host and runs deploy.sh there via SSM Run Command.
# usage: ssm-run.sh <instance-id> <deploy-subcommand>   env: REGISTRY ENV_NAME [TAG]
set -euo pipefail
INSTANCE="${1:?instance id}"; SUB="${2:?subcommand}"
: "${REGISTRY:?}" "${ENV_NAME:?}"
REGION="${AWS_REGION:-us-east-1}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BUNDLE="$(cd "$ROOT" && tar -czf - --transform 's|^infra/compose/||;s|^infra/scripts/|scripts/|' \
  infra/compose/docker-compose.yml infra/compose/Caddyfile infra/scripts/deploy.sh infra/scripts/render-env.sh | base64 -w0)"
SCRIPT="set -euo pipefail
mkdir -p /opt/bms && cd /opt/bms
echo '${BUNDLE}' | base64 -d | tar -xzf - -C /opt/bms
chmod 0755 scripts/*.sh
REGISTRY='${REGISTRY}' ENV_NAME='${ENV_NAME}' TAG='${TAG:-}' ./scripts/deploy.sh ${SUB}"
PARAMS="$(python3 -c 'import json,sys;print(json.dumps({"commands":[sys.argv[1]],"executionTimeout":["900"]}))' "$SCRIPT")"
CMD_ID="$(aws ssm send-command --region "$REGION" --instance-ids "$INSTANCE" --document-name AWS-RunShellScript \
  --comment "bms deploy ${SUB} ${TAG:-}" --parameters "$PARAMS" --query Command.CommandId --output text)"
echo "SSM command $CMD_ID"
aws ssm wait command-executed --region "$REGION" --command-id "$CMD_ID" --instance-id "$INSTANCE" || true
STATUS="$(aws ssm get-command-invocation --region "$REGION" --command-id "$CMD_ID" --instance-id "$INSTANCE" --query Status --output text)"
aws ssm get-command-invocation --region "$REGION" --command-id "$CMD_ID" --instance-id "$INSTANCE" \
  --query '[StandardOutputContent,StandardErrorContent]' --output text
[ "$STATUS" = "Success" ] || { echo "SSM command ended with status $STATUS" >&2; exit 1; }
