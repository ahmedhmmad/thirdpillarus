#!/usr/bin/env bash
# First step of deploy.yml: the GitHub environment must have every variable a release needs, and they must belong to it. Prints names only.
#   env: ENV_NAME (prod|staging) and the variables listed below
set -euo pipefail
: "${ENV_NAME:?}"
missing=(); foreign=()
for v in AWS_REGION AWS_DEPLOY_ROLE_ARN INSTANCE_ID DB_INSTANCE_ID WEB_BUCKET DISTRIBUTION_ID \
  VITE_COGNITO_USER_POOL_ID VITE_COGNITO_CLIENT_ID VITE_COGNITO_DOMAIN VITE_COGNITO_REGION; do
  # Only prod takes a snapshot, so staging can do without the database's name.
  if [ "$v" = DB_INSTANCE_ID ] && [ "$ENV_NAME" != prod ]; then continue; fi
  [ -n "${!v:-}" ] || missing+=("$v")
done
# These three carry the environment in their name (CDK): a value copied from the other environment is caught here.
for v in AWS_DEPLOY_ROLE_ARN DB_INSTANCE_ID WEB_BUCKET; do
  case "${!v:-}" in '' | *"bms-${ENV_NAME}-"*) ;; *) foreign+=("$v") ;; esac
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "The GitHub environment '$ENV_NAME' has no value for: ${missing[*]}." >&2
  echo "The repository owner adds them (Settings > Environments > $ENV_NAME > Variables) from the stack outputs: docs/runbooks/first-deploy.md, step 2." >&2
fi
if [ "${#foreign[@]}" -gt 0 ]; then
  echo "Not from the '$ENV_NAME' environment: ${foreign[*]}. The repository owner replaces them with the outputs of the bms-$ENV_NAME-* stacks." >&2
fi
wrong_region=0
if [ -n "${AWS_REGION:-}" ] && [ -n "${VITE_COGNITO_REGION:-}" ] && [ "$AWS_REGION" != "$VITE_COGNITO_REGION" ]; then
  wrong_region=1
  echo "AWS_REGION and VITE_COGNITO_REGION of '$ENV_NAME' differ. The repository owner sets both to the region of the bms-$ENV_NAME-* stacks." >&2
fi
[ "$((wrong_region + ${#missing[@]} + ${#foreign[@]}))" -eq 0 ] || exit 1
echo "all settings of '$ENV_NAME' are present"
