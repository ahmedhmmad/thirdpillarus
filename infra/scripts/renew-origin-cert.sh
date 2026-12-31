#!/usr/bin/env bash
# Renews the origin certificate (Let's Encrypt, DNS-01 on Cloudflare) when it is due, stores it in SSM and reloads Caddy.
# Runs in GitHub Actions (.github/workflows/renew-origin-cert.yml) with the environment's deploy role; an operator can
# run it too (docs/runbooks/switch-to-domain.md, section 2).
#   env: ENV_NAME (prod|staging), INSTANCE_ID, CF_DNS_API_TOKEN (zone DNS Edit + Zone Read), TLS_RELOAD_DOCUMENT (prod: ssm-run.sh)
#   optional: RENEW_DAYS (default 30), FORCE (true to renew now), LEGO (lego binary, default "lego")
# Safety: the new certificate must match its key and name the origin domain; after the reload, /api/me through CloudFront
# must answer 401. Otherwise the previous certificate and key are put back, Caddy is reloaded again and the job fails.
# First certificate of a new environment: when SSM holds none, it is issued and stored, and nothing is reloaded (nothing runs yet).
set -euo pipefail
: "${ENV_NAME:?}" "${INSTANCE_ID:?}" "${CF_DNS_API_TOKEN:?}"
[[ "$ENV_NAME" =~ ^(prod|staging)$ ]] || { echo "invalid ENV_NAME" >&2; exit 2; }
[[ "$INSTANCE_ID" =~ ^i-[0-9a-f]+$ ]] || { echo "invalid INSTANCE_ID" >&2; exit 2; }
: "${AWS_REGION:?set AWS_REGION to the region of the environment, for example eu-central-1}"
REGION="$AWS_REGION"
RENEW_DAYS="${RENEW_DAYS:-30}"
LEGO="${LEGO:-lego}"
HERE="$(cd "$(dirname "$0")" && pwd)"
MAX_BYTES=4096 # standard SSM parameter limit

get() { aws ssm get-parameter --region "$REGION" --with-decryption --name "$1" --query Parameter.Value --output text; }
# $2 = file. The value is never on a command line, which other programs can read.
put() {
  printf '%s' "$(cat "$2")" > "$work/value"
  aws ssm put-parameter --region "$REGION" --type SecureString --overwrite --name "$1" --value "file://$work/value" >/dev/null
}

proto="$(get /bms/origin-protocol)"
if [ "$proto" != https ]; then echo "origin protocol is $proto: no origin certificate to renew"; exit 0; fi
domain="$(get /bms/origin-domain)"
[[ "$domain" =~ ^[a-z0-9.-]+$ ]] || { echo "invalid /bms/origin-domain" >&2; exit 2; }
app="$(get /bms/app-base-url)"
[[ "$app" =~ ^https://[a-z0-9.-]+$ ]] || { echo "invalid /bms/app-base-url" >&2; exit 2; }

work="$(umask 077 && mktemp -d)"
trap 'rm -rf "$work"' EXIT
first=false
if ! get /bms/origin-tls/cert > "$work/old-cert.pem" 2> "$work/err"; then
  # Only "there is none" means a first certificate; a refused or failed read must not lead to replacing a working one.
  grep -q ParameterNotFound "$work/err" || { cat "$work/err" >&2; echo "cannot read the current certificate" >&2; exit 1; }
  first=true
else
  get /bms/origin-tls/key > "$work/old-key.pem"
fi

names() { openssl x509 -noout -ext subjectAltName -in "$1" 2>/dev/null | tr ',' '\n' | sed -n 's/.*DNS://p'; }
days_left=-1
if end="$(openssl x509 -noout -enddate -in "$work/old-cert.pem" 2>/dev/null)"; then
  days_left=$(( ($(date -d "${end#notAfter=}" +%s) - $(date +%s)) / 86400 ))
fi
if [ "${FORCE:-false}" != true ] && [ "$days_left" -gt "$RENEW_DAYS" ] && names "$work/old-cert.pem" | grep -qx "$domain"; then
  echo "origin certificate for $domain has $days_left days left (renews at $RENEW_DAYS or fewer): nothing to do"
  exit 0
fi
echo "renewing the origin certificate for $domain ($days_left days left)"

CF_DNS_API_TOKEN="$CF_DNS_API_TOKEN" "$LEGO" run --accept-tos --account-id "bms-$ENV_NAME" --dns cloudflare \
  --dns.resolvers 1.1.1.1:53 --domains "$domain" --path "$work/lego"
crt="$work/lego/certificates/$domain.crt"
key="$work/lego/certificates/$domain.key"

# Leaf first, then intermediates and cross-signs. Drop trailing certificates until the chain fits a standard SSM
# parameter; the leaf and its issuer always stay. (CloudFront trusts ISRG Root X1 and X2; the trailing cross-signs only
# help clients that do not. The CloudFront check below proves the trimmed chain is accepted.)
awk -v d="$work/part" '/BEGIN CERTIFICATE/{n++} n{print > (d "-" n ".pem")}' "$crt"
count="$(ls "$work"/part-*.pem | wc -l)"
keep="$count"
build() { : > "$work/chain.pem"; for i in $(seq 1 "$keep"); do cat "$work/part-$i.pem" >> "$work/chain.pem"; done; }
build
while [ "$(wc -c < "$work/chain.pem")" -gt "$MAX_BYTES" ] && [ "$keep" -gt 2 ]; do keep=$((keep - 1)); build; done
[ "$(wc -c < "$work/chain.pem")" -le "$MAX_BYTES" ] || { echo "certificate chain does not fit in $MAX_BYTES bytes" >&2; exit 1; }
echo "chain: kept $keep of $count certificates ($(wc -c < "$work/chain.pem") bytes)"

names "$work/chain.pem" | grep -qx "$domain" || { echo "new certificate does not name $domain" >&2; exit 1; }
[ "$(openssl x509 -noout -pubkey -in "$work/chain.pem" | openssl sha256)" = "$(openssl pkey -pubout -in "$key" | openssl sha256)" ] \
  || { echo "new certificate does not match its key" >&2; exit 1; }

account="$(aws sts get-caller-identity --query Account --output text)"
export REGISTRY="$account.dkr.ecr.$REGION.amazonaws.com/bms/$ENV_NAME" ENV_NAME TAG=tls-reload
reload() { "$HERE/ssm-run.sh" "$INSTANCE_ID" tls-reload; }
reached_api() {
  local i code
  for i in $(seq 1 18); do
    code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$app/api/me" || true)"
    [ "$code" = 401 ] && return 0
    echo "  $app/api/me answered $code; retrying"
    sleep 10
  done
  return 1
}

if [ "$first" = true ]; then
  # Key first: if the second write fails, there is still no certificate and the next run starts again.
  put /bms/origin-tls/key "$key"
  put /bms/origin-tls/cert "$work/chain.pem"
  echo "first certificate for $domain stored; the next release uses it"
  exit 0
fi
put /bms/origin-tls/cert "$work/chain.pem"
put /bms/origin-tls/key "$key"
if reload && reached_api; then
  echo "renewed: $(openssl x509 -noout -enddate -in "$work/chain.pem")"
  exit 0
fi

echo "CloudFront could not reach the API with the new certificate: restoring the previous one" >&2
put /bms/origin-tls/cert "$work/old-cert.pem"
put /bms/origin-tls/key "$work/old-key.pem"
reload || true
reached_api && echo "previous certificate restored" >&2 || echo "API STILL UNREACHABLE after restoring the previous certificate" >&2
exit 1
