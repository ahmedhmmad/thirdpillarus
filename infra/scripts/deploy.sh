#!/usr/bin/env bash
# Runs ON THE HOST (via SSM Run Command, see ssm-run.sh), from /opt/bms. Subcommands: migrate | release | rollback.
# Required env: REGISTRY (ECR repo prefix, e.g. <acct>.dkr.ecr.us-east-1.amazonaws.com/bms/prod), ENV_NAME (prod|staging).
# migrate/release also need TAG (the image tag to deploy).
set -euo pipefail
cd /opt/bms
export AWS_REGION="${AWS_REGION:-us-east-1}"
: "${REGISTRY:?}" "${ENV_NAME:?}"
export REGISTRY LOG_GROUP="/bms/${ENV_NAME}/containers"
cmd="${1:?usage: deploy.sh migrate|release|rollback}"

ecr_login() {
  aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "${REGISTRY%%/*}"
}

health() { # instance-local /health (not routed by CloudFront/Caddy): probe from inside the api container
  docker compose exec -T api node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
}

wait_healthy() {
  for _ in $(seq 1 24); do
    if health >/dev/null 2>&1; then return 0; fi
    sleep 5
  done
  return 1
}

up() { # $1 = tag
  export TAG="$1"
  docker compose pull
  docker compose up -d --remove-orphans
}

case "$cmd" in
  migrate)
    : "${TAG:?}"
    ecr_login
    docker pull "$REGISTRY/api:$TAG"
    pw="$(aws ssm get-parameter --region "$AWS_REGION" --with-decryption --name /bms/db/migrator-password --query Parameter.Value --output text)"
    host="$(aws ssm get-parameter --region "$AWS_REGION" --name /bms/db/host --query Parameter.Value --output text)"
    enc="$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$pw")"
    # Runs as bms_migrator. The old release keeps serving during this, so every migration must be backward-compatible.
    docker run --rm -e DATABASE_URL="postgres://bms_migrator:${enc}@${host}:5432/bms?sslmode=require" \
      --entrypoint node_modules/.bin/tsx "$REGISTRY/api:$TAG" db/run-migrate.ts
    ;;
  release)
    : "${TAG:?}"
    ecr_login
    ./scripts/render-env.sh
    prev="$(cat current-tag 2>/dev/null || true)"
    if up "$TAG" && wait_healthy; then
      [ -n "$prev" ] && [ "$prev" != "$TAG" ] && echo "$prev" > previous-tag
      echo "$TAG" > current-tag
      echo "released $TAG (previous: ${prev:-none})"
    else
      echo "release of $TAG failed health check; rolling back to ${prev:-<none>}" >&2
      if [ -n "$prev" ]; then up "$prev" && wait_healthy || echo "ROLLBACK ALSO UNHEALTHY" >&2; fi
      exit 1
    fi
    ;;
  rollback)
    prev="$(cat previous-tag 2>/dev/null || true)"
    cur="$(cat current-tag 2>/dev/null || true)"
    if [ -z "$prev" ]; then echo "no previous tag recorded (first deploy?); nothing to roll back to" >&2; exit 1; fi
    ecr_login
    ./scripts/render-env.sh
    up "$prev"
    wait_healthy
    echo "$prev" > current-tag
    echo "rolled back ${cur:-?} -> $prev"
    ;;
  *) echo "unknown subcommand: $cmd" >&2; exit 2 ;;
esac
