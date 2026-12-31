#!/usr/bin/env bash
# Shared by prod-cdk.sh, prod-params.sh and prod-preflight.sh. Reads the operator's production settings (infra/prod.env.example) and
# makes sure the AWS sign-in is the production account before anything else happens.
set -euo pipefail
PROD_FILE="${BMS_PROD_FILE:-$HOME/.bms/prod.env}"
# Git Bash on Windows would rewrite /bms/... names as Windows paths.
aws() { MSYS_NO_PATHCONV=1 command aws "$@"; }
[ -f "$PROD_FILE" ] || { echo "No production settings at $PROD_FILE. Copy infra/prod.env.example there and fill it in (docs/runbooks/production-launch.md, step 3.1)." >&2; exit 2; }
KEYS=(); VALUES=()
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  case "$line" in '' | '#'*) continue ;; esac
  [[ "$line" =~ ^([A-Za-z]+)=([^[:space:]]*)$ ]] || { echo "$PROD_FILE: a line is not key=value without spaces (it starts with '${line%%=*}')" >&2; exit 2; }
  [ "${BASH_REMATCH[1]}" != env ] || { echo "$PROD_FILE: remove 'env': these scripts are for production only" >&2; exit 2; }
  [ -n "${BASH_REMATCH[2]}" ] || continue
  KEYS+=("${BASH_REMATCH[1]}"); VALUES+=("${BASH_REMATCH[2]}")
done < "$PROD_FILE"
setting() { # $1 = key; empty when it is not set
  local i
  for i in "${!KEYS[@]}"; do if [ "${KEYS[$i]}" = "$1" ]; then printf '%s' "${VALUES[$i]}"; return 0; fi; done
}
REGION="$(setting region)"
case "$REGION" in # the second backup copy: REGIONS in infra/lib/config.ts
  eu-central-1) DR_REGION=eu-west-1 ;;
  us-east-1) DR_REGION=us-west-2 ;;
  *) echo "$PROD_FILE: region must be eu-central-1 or us-east-1" >&2; exit 2 ;;
esac
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"
ACCOUNT="$(setting account)"
[[ "$ACCOUNT" =~ ^[0-9]{12}$ ]] || { echo "$PROD_FILE: account must be the 12-digit id of the production account" >&2; exit 2; }

require_prod_account() {
  local id
  id="$(aws sts get-caller-identity --query Account --output text)" || { echo "Not signed in to AWS. Run: aws sso login --profile <the production profile>, and export AWS_PROFILE." >&2; exit 2; }
  [ "$id" = "$ACCOUNT" ] || { echo "This AWS sign-in is not the production account of $PROD_FILE. Choose the production profile (export AWS_PROFILE=...). Nothing was done." >&2; exit 2; }
  # Parameter names (/bms/...) have no environment in them: production in staging's account would overwrite staging's settings.
  if aws cloudformation describe-stacks --stack-name bms-staging-data >/dev/null 2>&1; then
    echo "Staging lives in this account. Production needs an account of its own (docs/runbooks/production-launch.md, step 1.1). Nothing was done." >&2; exit 2
  fi
}
out() { # $1 = stack without prefix, $2 = output key; empty when missing
  local v
  v="$(aws cloudformation describe-stacks --stack-name "bms-prod-$1" --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue" --output text 2>/dev/null)" || return 0
  [ "$v" = None ] || printf '%s' "$v"
}
