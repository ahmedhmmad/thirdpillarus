#!/usr/bin/env bash
# Runs cdk for production with the settings of the operator's file, so no deploy can leave one out.
# usage: prod-cdk.sh <diff|deploy> <stack...>     stacks: network data compute edge identity backup-dr backup monitoring deploy
#                                            edge-waf edge-alarm (us-east-1; only with enableWaf / extraAlarms: production-launch.md, 1.3)
#                                            and backup-account (the vault in the second account: docs/runbooks/backup-account.md)
#        prod-cdk.sh synth                        every stack, no AWS sign-in needed
# One stack at a time, in the order given; cdk shows permission changes and asks before it makes them.
set -euo pipefail
. "$(dirname "$0")/prod-lib.sh"
cmd="${1:?usage: prod-cdk.sh <diff|deploy|synth> <stack...>}"; shift
args=(-c env=prod)
for i in "${!KEYS[@]}"; do args+=(-c "${KEYS[$i]}=${VALUES[$i]}"); done
cd "$(dirname "$0")/.."
case "$cmd" in
  synth) npx cdk synth --quiet "${args[@]}"; exit ;;
  diff | deploy) ;;
  *) echo "Only diff, deploy and synth are offered here." >&2; exit 2 ;;
esac
[ "$#" -gt 0 ] || { echo "Name at least one stack." >&2; exit 2; }
for s in "$@"; do
  case "$s" in
    network | data | compute | edge | identity | backup-dr | backup | monitoring | deploy | edge-waf | edge-alarm) ;;
    backup-account) [ -n "$(setting backupAccountId)" ] || { echo "backup-account needs backupAccountId in $PROD_FILE (docs/runbooks/backup-account.md)." >&2; exit 2; } ;;
    *) echo "Unknown stack: $s" >&2; exit 2 ;;
  esac
done
require_prod_account
for s in "$@"; do
  id="bms-prod-$s"; [ "$s" != backup-account ] || id=bms-backup-account-vault
  echo "== $cmd $id"
  npx cdk "$cmd" -e "$id" "${args[@]}"
done
