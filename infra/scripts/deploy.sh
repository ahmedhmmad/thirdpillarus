#!/usr/bin/env bash
# Runs ON THE HOST (via SSM Run Command, see ssm-run.sh), from /opt/bms. Subcommands: migrate | release | tls-reload.
# tls-reload: re-render config from SSM (new origin certificate) and recreate only Caddy; TAG is ignored.
# Required env: REGISTRY (ECR repo prefix, e.g. <acct>.dkr.ecr.<region>.amazonaws.com/bms/prod), ENV_NAME (prod|staging), AWS_REGION, TAG.
# ONE rollback path: `release` remembers the tag that was running before it started and, if the new tag is not
# healthy, brings that tag back up and exits non-zero. `migrate` never touches running containers.
set -euo pipefail
BMS_DIR="${BMS_DIR:-/opt/bms}"
cd "$BMS_DIR"
: "${AWS_REGION:?set AWS_REGION to the region of the environment, for example eu-central-1}"
export AWS_REGION
: "${REGISTRY:?}" "${ENV_NAME:?}" "${TAG:?}"
[[ "$TAG" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid TAG" >&2; exit 2; }
export REGISTRY LOG_GROUP="/bms/${ENV_NAME}/containers"
cmd="${1:?usage: deploy.sh migrate|release|tls-reload}"
HEALTH_TRIES="${HEALTH_TRIES:-24}"

ecr_login() {
  aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "${REGISTRY%%/*}"
}

health() { # instance-local /health (not routed by CloudFront/Caddy): probe from inside the api container
  docker compose exec -T api node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
}

wait_healthy() {
  local i
  for ((i = 0; i < HEALTH_TRIES; i++)); do
    if health >/dev/null 2>&1; then return 0; fi
    sleep 5
  done
  return 1
}

up() { # $1 = tag
  TAG="$1" docker compose pull
  TAG="$1" docker compose up -d --remove-orphans
}

# After a healthy release: drop this project's images (repo prefix $REGISTRY/) whose tag is neither the new tag nor the
# remembered previous one (the rollback target), then dangling layers. Never `prune -a`. Best effort: never fails a release.
cleanup_images() { # $1 = new tag, $2 = previous tag (may be empty)
  local ref removed=0
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    case "$ref" in "$REGISTRY"/*) ;; *) continue ;; esac
    case "${ref##*:}" in "$1" | "$2" | '<none>') continue ;; esac
    if docker rmi "$ref" >/dev/null 2>&1; then removed=$((removed + 1)); fi
  done < <(docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null || true)
  docker image prune -f >/dev/null 2>&1 || true
  echo "{\"event\":\"deploy_image_cleanup\",\"kept\":[\"$1\",\"${2:-}\"],\"removed\":$removed}"
}

case "$cmd" in
  migrate)
    ecr_login
    docker pull "$REGISTRY/api:$TAG"
    pw="$(aws ssm get-parameter --region "$AWS_REGION" --with-decryption --name /bms/db/migrator-password --query Parameter.Value --output text)"
    host="$(aws ssm get-parameter --region "$AWS_REGION" --name /bms/db/host --query Parameter.Value --output text)"
    enc="$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$pw")"
    # The URL goes in a 0600 env file, never on a command line. Runs as bms_migrator. The old release keeps serving
    # during this, so every migration must be backward-compatible.
    envfile="$(umask 077 && mktemp)"
    trap 'rm -f "$envfile"' EXIT
    echo "DATABASE_URL=postgres://bms_migrator:${enc}@${host}:5432/bms?sslmode=verify-full&sslrootcert=/etc/bms/rds-ca.pem" > "$envfile"
    docker run --rm --env-file "$envfile" --entrypoint /srv/apps/api/node_modules/.bin/tsx "$REGISTRY/api:$TAG" /srv/db/run-migrate.ts
    ;;
  release)
    ecr_login
    ./scripts/render-env.sh
    prev="$(cat current-tag 2>/dev/null || true)"
    if [ "$prev" = "$TAG" ]; then
      # Image tags are immutable, so the code stays the same. The settings from Parameter Store may have changed: compose
      # recreates only the containers whose env file differs, so taking a setting away (live messages) really takes effect.
      if health >/dev/null 2>&1; then
        docker compose up -d --remove-orphans
        wait_healthy || { echo "$TAG is not healthy with the current settings. The operator corrects them in Parameter Store and restarts the containers on the host." >&2; exit 1; }
        echo "$TAG was already running and healthy; the current settings are applied"
        exit 0
      fi
      # A failed attempt would have no distinct tag to roll back to: refuse rather than risk the last good state.
      echo "$TAG is the recorded current tag but is NOT healthy. Refusing a same-tag redeploy: deploy a new tag, or investigate on the host." >&2
      exit 1
    fi
    if up "$TAG" && wait_healthy; then
      echo "$TAG" > current-tag
      echo "released $TAG (previous: ${prev:-none})"
      cleanup_images "$TAG" "$prev"
    else
      echo "release of $TAG failed; restoring ${prev:-<none>}" >&2
      if [ -n "$prev" ] && [ "$prev" != "$TAG" ]; then
        if up "$prev" && wait_healthy; then echo "restored $prev" >&2; else echo "RESTORE OF $prev ALSO UNHEALTHY" >&2; fi
      else
        echo "no previous tag to restore (first deploy?)" >&2
      fi
      exit 1
    fi
    ;;
  tls-reload)
    # Origin certificate renewal (renew-origin-cert.sh): the running release is untouched; only Caddy restarts.
    running="$(cat current-tag 2>/dev/null || true)"
    [ -n "$running" ] || { echo "no current-tag: nothing is released yet" >&2; exit 1; }
    ./scripts/render-env.sh
    TAG="$running" docker compose up -d --no-deps --force-recreate caddy
    echo "caddy reloaded with the certificate from SSM (release $running unchanged)"
    ;;
  *) echo "unknown subcommand: $cmd" >&2; exit 2 ;;
esac
