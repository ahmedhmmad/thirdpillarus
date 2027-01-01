#!/usr/bin/env bash
# Read-only check of production before launch (docs/runbooks/production-launch.md). It changes nothing and prints no secret value: for
# secret parameters it asks only whether they exist. Run it as often as you like; before launch many lines fail, each names its step.
#   ok    fine        FAIL  must be fixed before real families        note  your decision, or could not be checked from here
# Exit code: 0 when nothing failed.
set -euo pipefail
. "$(dirname "$0")/prod-lib.sh"
require_prod_account
fails=0
ok() { echo "ok    $1"; }
bad() { echo "FAIL  $1 -> $2"; fails=$((fails + 1)); }
note() { echo "note  $1"; }
q() { aws "$@" --output text 2>/dev/null || true; } # an error reads as "nothing there", which fails the check that uses it
APP="$(setting appDomain)"; ORIGIN="$(setting originDomain)"; SES="$(setting sesDomain)"; CERT="$(setting appCertificateArn)"

echo "-- Settings file"
for k in originDomain appDomain appCertificateArn sesDomain alertEmail githubRepo hostAmiId; do
  if [ -n "$(setting "$k")" ]; then ok "$k is set"; else bad "$k is empty in $PROD_FILE" "step 3.1"; fi
done
if [ "$(setting sesCognito)" = false ]; then bad "sign-in mail still uses the limited default sender (sesCognito=false)" "step 5.2"; else ok "sign-in mail goes through the organization's domain"; fi
if [ "$(setting enableMalwareProtection)" = true ]; then ok "the malware scan of uploads is switched on"; else bad "uploads are not scanned for malware (the spec requires it before real files)" "step 1.3"; fi

echo "-- Stacks"
for s in network data compute edge identity backup-dr backup monitoring deploy; do
  r="$REGION"; [ "$s" != backup-dr ] || r="$DR_REGION"
  st="$(q cloudformation describe-stacks --region "$r" --stack-name "bms-prod-$s" --query 'Stacks[0].StackStatus')"
  case "$st" in CREATE_COMPLETE | UPDATE_COMPLETE) ok "bms-prod-$s" ;; *) bad "bms-prod-$s is ${st:-not deployed}" "step 3.3" ;; esac
done

PLAN="$(q guardduty list-malware-protection-plans --query 'MalwareProtectionPlans[0].MalwareProtectionPlanId')"
[ "$(q guardduty get-malware-protection-plan --malware-protection-plan-id "$PLAN" --query Status)" = ACTIVE ] && ok "the malware scan of uploads is active" || bad "the malware scan of uploads is not active (after changing the setting, deploy data again)" "step 1.3"

echo "-- Address, certificate, mail"
[ "$(q acm describe-certificate --region us-east-1 --certificate-arn "$CERT" --query Certificate.Status)" = ISSUED ] && ok "certificate for $APP" || bad "the certificate for $APP is not issued" "step 3.2"
EIP="$(out compute HostPublicIp)"
lookup() { node -e 'require("node:dns").promises.resolve4(process.argv[1]).then((a) => console.log(a.join(" ")), () => {})' "$1"; }
if [ -n "$EIP" ] && [ "$(lookup "$ORIGIN")" = "$EIP" ]; then ok "$ORIGIN points to the server"; else bad "$ORIGIN does not point to the server" "step 3.4"; fi
code="$(curl -s -o /dev/null -m 15 -w '%{http_code}' "https://$APP/api/me" || true)"
[ "$code" = 401 ] && ok "https://$APP answers" || bad "https://$APP/api/me answered $code instead of 401" "step 5.1"
served="$(q cloudfront get-distribution --id "$(out deploy DistributionId)" --query 'Distribution.DistributionConfig.Aliases.Items')"
[ "$served" = "$APP" ] && ok "CloudFront serves $APP" || bad "production's CloudFront does not serve $APP" "step 3.3"
[ "$(q sesv2 get-email-identity --email-identity "$SES" --query VerifiedForSendingStatus)" = True ] && ok "mail domain $SES is verified" || bad "mail domain $SES is not verified" "step 3.4"
[ "$(q sesv2 get-account --query ProductionAccessEnabled)" = True ] && ok "mail may go to any address" || bad "mail is still in the SES sandbox: only verified addresses receive it" "step 5.2"
POOL="$(out identity VITECOGNITOUSERPOOLID)"
[ "$(q cognito-idp describe-user-pool --user-pool-id "$POOL" --query UserPool.EmailConfiguration.EmailSendingAccount)" = DEVELOPER ] && ok "sign-in service sends through SES" || bad "the sign-in service does not send through SES" "step 5.2"

echo "-- Settings in Parameter Store"
names=" $(q ssm describe-parameters --parameter-filters Key=Name,Option=BeginsWith,Values=/bms/ --query 'Parameters[].Name' | tr '\t\r\n' '   ') "
has() { case "$names" in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
for p in origin-secret id-hmac-key public-rate-key db/api-password db/worker-password db/migrator-password db/boss-password; do
  has "/bms/$p" && ok "/bms/$p exists" || bad "/bms/$p does not exist" "step 4.1"
done
has /bms/field-signing-key && ok "/bms/field-signing-key exists" || bad "/bms/field-signing-key does not exist" "step 4.2"
for p in origin-tls/cert origin-tls/key; do has "/bms/$p" && ok "/bms/$p exists" || bad "/bms/$p does not exist" "step 4.4"; done
plain() { q ssm get-parameter --name "/bms/$1" --query Parameter.Value; } # only for the settings below, none of them secret
is() { if [ "$(plain "$1")" = "$2" ]; then ok "/bms/$1"; else bad "/bms/$1 is not $2" "step 4.1"; fi; }
is app-base-url "https://$APP"
is origin-protocol https
is origin-domain "$ORIGIN"
for p in db/host cognito/user-pool-id cognito/client-id cognito/field-client-id audit-bucket files-bucket email-from messaging-key-alias id-number-key-id; do
  has "/bms/$p" && ok "/bms/$p exists" || bad "/bms/$p does not exist" "step 4.1"
done
! has /bms/cookie-domain && ok "cookies stay on $APP" || bad "/bms/cookie-domain exists: other addresses (staging) would receive production's cookies" "delete it"
case "$(plain twilio-mode)" in '' | fake) ok "messages to families are not sent (test sender)" ;; *) note "/bms/twilio-mode is live: messages can reach families once messaging is switched on in the app" ;; esac
! has /bms/messaging-all-recipients && ok "live messages to everyone are not allowed" || note "/bms/messaging-all-recipients exists: live messages may go to every family"
! has /bms/messaging-allowed-recipients || note "/bms/messaging-allowed-recipients exists: every message to another number is stopped"
! has /bms/consent-migration-authorized || note "/bms/consent-migration-authorized exists: the one-time consent migration can run"

echo "-- Database and backups"
DB="$(out data DbInstanceId)"
read -r prot keep pub <<< "$(q rds describe-db-instances --db-instance-identifier "$DB" --query 'DBInstances[0].[DeletionProtection,BackupRetentionPeriod,PubliclyAccessible]' | tr '\t' ' ')" || true
if [ "${prot:-}" = True ] && [ "${keep:-0}" -ge 14 ] && [ "${pub:-}" = False ]; then ok "database: protected from deletion, 14 days of backups, not public"; else bad "database protection is not as designed" "step 3.3"; fi
for v in "$REGION bms-prod" "$DR_REGION bms-prod-dr"; do
  read -r r n <<< "$v"
  c="$(q backup list-recovery-points-by-backup-vault --region "$r" --backup-vault-name "$n" --query 'length(RecoveryPoints)')"
  if [ "${c:-0}" -gt 0 ] 2>/dev/null; then ok "backup vault $n holds $c copies"; else bad "backup vault $n is empty" "step 6.3"; fi
done
[ -n "$(setting crossAccountCopyVaultArn)" ] && ok "backups are also copied to the backup account" || note "no copy in a second account yet (step 6.4)"

echo "-- Alarms, server"
TOPIC="$(q sns list-topics --query "Topics[?contains(TopicArn,'bms-prod-monitoring')].TopicArn | [0]")"
subs="$(q sns list-subscriptions-by-topic --topic-arn "$TOPIC" --query 'Subscriptions[].SubscriptionArn')"
case "$subs" in '' | None) bad "nobody receives the alarms" "step 3.5" ;; *Pending*) bad "an alarm address has not confirmed its subscription" "step 3.5" ;; *) ok "alarm addresses are confirmed" ;; esac
[ "$(q budgets describe-budgets --account-id "$ACCOUNT" --query "length(Budgets[?BudgetName=='bms-account-monthly'])")" = 1 ] && ok "monthly budget alert" || bad "no monthly budget alert" "step 3.3"
HOST_ID="$(out compute HostInstanceId)"
[ "$(q ssm describe-instance-information --filters "Key=InstanceIds,Values=$HOST_ID" --query 'InstanceInformationList[0].PingStatus')" = Online ] && ok "the server can be managed" || bad "the server is not reachable through Session Manager" "step 3.3"

echo "-- GitHub"
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  g() { MSYS_NO_PATHCONV=1 gh api "$1" --jq "$2" 2>/dev/null || true; }
  R='repos/{owner}/{repo}'
  [ "$(g "$R/environments/prod" '[.protection_rules[] | select(.type == "required_reviewers")] | length')" = 1 ] && ok "a production deploy waits for approval" || bad "the GitHub environment prod does not wait for approval" "step 3.6"
  for e in prod prod-cert; do
    [ "$(g "$R/environments/$e/deployment-branch-policies" '[.branch_policies[].name] | join(",")')" = main ] && ok "$e accepts the branch main only" || bad "the GitHub environment $e accepts other branches than main" "step 3.6"
  done
  [ "$(g "$R/actions/variables/PROD_CERT_RENEWAL" .value)" = on ] && ok "weekly certificate renewal is on" || bad "weekly certificate renewal is off" "step 5.4"
else
  note "gh is not signed in: check the GitHub environments by hand (step 3.6)"
fi
echo
if [ "$fails" -eq 0 ]; then echo "Nothing failed. The checks only a person can do are in production-launch.md, part 7."; else echo "$fails checks failed."; exit 1; fi
