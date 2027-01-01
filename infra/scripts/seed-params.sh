#!/usr/bin/env bash
# One-time, operator-run (CloudFormation cannot create SecureString parameters). Creates random secrets that do not exist yet; never
# prints or replaces one, so it is safe to run again.
set -euo pipefail
: "${AWS_REGION:?set AWS_REGION to the region of the environment, for example eu-central-1}"
REGION="$AWS_REGION"
# Git Bash on Windows would rewrite /bms/... names as Windows paths.
aws() { MSYS_NO_PATHCONV=1 command aws "$@"; }
# The value goes in through a private file, never on a command line, which other programs on the computer can read.
file="$(umask 077 && mktemp)"
trap 'rm -f "$file"' EXIT
native="$file"
if command -v cygpath >/dev/null 2>&1; then native="$(cygpath -m "$file")"; fi # Git Bash: aws is a Windows program
put() {
  local err rc=0
  printf '%s' "$2" > "$file"
  err="$(aws ssm put-parameter --region "$REGION" --type SecureString --name "$1" --value "file://$native" --no-overwrite 2>&1 >/dev/null)" || rc=$?
  if [ "$rc" -eq 0 ]; then echo "created $1"; return 0; fi
  # The edge stack's first deploy already creates /bms/origin-secret.
  case "$err" in *ParameterAlreadyExists*) echo "kept    $1 (it already exists)" ;; *) echo "$err" >&2; return "$rc" ;; esac
}
rnd() { openssl rand -hex 32; }
put /bms/origin-secret "$(rnd)"      # rotated every 30 days by the edge stack Lambda; the API accepts current + previous version
put /bms/id-hmac-key "$(rnd)"
put /bms/public-rate-key "$(rnd)"    # the API does not start without it
put /bms/db/api-password "$(rnd)"
put /bms/db/worker-password "$(rnd)"
put /bms/db/migrator-password "$(rnd)"
put /bms/db/boss-password "$(rnd)"
# Still by hand: /bms/field-signing-key (scripts/field-signing-key.ts; the API does not start without it either).
# Also set by hand, or for prod by prod-params.sh (all addresses are configuration, read by render-env.sh):
#   /bms/db/host, /bms/cognito/*, /bms/audit-bucket
#   /bms/app-base-url     https://<CloudFront domain or app domain>
#   /bms/email-from       sender on the verified SES domain, e.g. no-reply@<sesDomain>
#   /bms/email-family-from  optional: the address families see and answer to; must be verified in SES and be a mailbox staff read
#   /bms/origin-protocol  http (staging before a domain; must match CDK -c originProtocol) | https (default)
#   /bms/origin-domain    required for https; optional for http
#   /bms/origin-tls/{cert,key}  https mode only
#   /bms/cookie-domain    optional; omit for host-only cookies (recommended)
