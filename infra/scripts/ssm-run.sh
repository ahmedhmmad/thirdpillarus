#!/usr/bin/env bash
# Pipeline/operator side: ships infra/compose + infra/scripts to the host and runs deploy.sh there via SSM Run Command.
# usage: ssm-run.sh <instance-id> <migrate|release|tls-reload>   env: REGISTRY ENV_NAME TAG (tls-reload ignores TAG)
# TLS_RELOAD_DOCUMENT (tls-reload only, optional): run this fixed SSM document instead of a shell script. It uses the scripts the last
# release left on the host. Prod's certificate role may run nothing else.
set -euo pipefail
INSTANCE="${1:?instance id}"; SUB="${2:?subcommand}"
: "${REGISTRY:?}" "${ENV_NAME:?}" "${TAG:?}"
[[ "$TAG" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid TAG" >&2; exit 2; }
[[ "$ENV_NAME" =~ ^(prod|staging)$ ]] || { echo "invalid ENV_NAME" >&2; exit 2; }
[[ "$REGISTRY" =~ ^[A-Za-z0-9./:_-]+$ ]] || { echo "invalid REGISTRY" >&2; exit 2; }
[[ "$SUB" =~ ^(migrate|release|tls-reload)$ ]] || { echo "invalid subcommand" >&2; exit 2; }
: "${AWS_REGION:?set AWS_REGION to the region of the environment, for example eu-central-1}"
REGION="$AWS_REGION"
[[ "$REGION" =~ ^[a-z0-9-]+$ ]] || { echo "invalid AWS_REGION" >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
if [ "$SUB" = tls-reload ] && [ -n "${TLS_RELOAD_DOCUMENT:-}" ]; then
[[ "$TLS_RELOAD_DOCUMENT" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid TLS_RELOAD_DOCUMENT" >&2; exit 2; }
DOCUMENT="$TLS_RELOAD_DOCUMENT"; PARAMS='{}'
else
DOCUMENT=AWS-RunShellScript
BUNDLE="$(cd "$ROOT" && tar -czf - --transform 's|^infra/compose/||;s|^infra/scripts/|scripts/|' \
  infra/compose/docker-compose.yml infra/compose/Caddyfile infra/compose/chromium-seccomp.json \
  infra/scripts/deploy.sh infra/scripts/render-env.sh | base64 -w0)"
SCRIPT="set -euo pipefail
mkdir -p /opt/bms && cd /opt/bms
echo '${BUNDLE}' | base64 -d | tar -xzf - -C /opt/bms
chmod 0755 scripts/*.sh
REGISTRY='${REGISTRY}' ENV_NAME='${ENV_NAME}' AWS_REGION='${REGION}' TAG='${TAG}' ./scripts/deploy.sh ${SUB}"
PARAMS="$(SCRIPT="$SCRIPT" node -e 'console.log(JSON.stringify({commands:[process.env.SCRIPT],executionTimeout:["900"]}))')"
fi
CMD_ID="$(aws ssm send-command --region "$REGION" --instance-ids "$INSTANCE" --document-name "$DOCUMENT" \
  --comment "bms deploy ${SUB} ${TAG}" --parameters "$PARAMS" --query Command.CommandId --output text)"
echo "SSM command $CMD_ID"
# Poll until the invocation reaches a terminal status (the CLI waiter gives up after ~100 s).
STATUS=Pending
for _ in $(seq 1 200); do
  STATUS="$(aws ssm get-command-invocation --region "$REGION" --command-id "$CMD_ID" --instance-id "$INSTANCE" \
    --query Status --output text 2>/dev/null || echo Pending)"
  case "$STATUS" in Success|Failed|Cancelled|TimedOut|Cancelling) break ;; esac
  sleep 5
done
aws ssm get-command-invocation --region "$REGION" --command-id "$CMD_ID" --instance-id "$INSTANCE" \
  --query '[StandardOutputContent,StandardErrorContent]' --output text || true
[ "$STATUS" = "Success" ] || { echo "SSM command ended with status $STATUS" >&2; exit 1; }
