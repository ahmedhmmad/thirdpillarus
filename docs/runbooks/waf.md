# Optional AWS WAF and the Phase 4b alarms

Design: `docs/plans/2026-12-17-phase-4b-design.md` section 5.12 (costs: section 8). Code: `infra/lib/waf.ts`, `infra/lib/edge-stack.ts`, `infra/lib/identity-stack.ts`, `infra/lib/monitoring-stack.ts`.

**Status:** built, **off**. While `enableWaf` and `enableCognitoWaf` are `false` (the default) no `AWS::WAFv2::*` resource exists and nothing is billed. Activating WAF is not authorized in Phase 4b (design 12.12): it needs the user's decision per environment.

## Switches (CDK context)

| Context | Default | Effect |
|---|---|---|
| `-c enableWaf=true` | false | CLOUDFRONT web ACL `bms-<env>-cdn` on the app distribution |
| `-c enableCognitoWaf=true` | false | REGIONAL web ACL `bms-<env>-cognito` on the user pool |
| `-c wafMode=count\|block` | count | count records matches only; block enforces |

## Rules

App distribution ACL (default action: allow):
- AWS managed: IP Reputation, Common, Known Bad Inputs.
- `/hooks/twilio/*` is excluded from the Common and Known Bad Inputs body rules (the webhook's form body trips generic rules). Its signature check in the API is the control there.
- `/api/field/*` runs Common with `SizeRestrictions_BODY` set to count only (the field app uploads larger bodies), as a second Common rule (`CommonField`).
- Rate rules per IP over 5 minutes: `/apply/*` 100, `/api/public/*` 100, `/api/*` 2000.
- Not covered: the design says `/hooks/twilio/*` "keeps the rate rule". `/hooks/*` is outside the `/api/*` rate rule, so today it has none. Add a rate rule for `/hooks/twilio/` before activation if wanted (one more rule, about $1 a month).

Cognito ACL: IP Reputation, Known Bad Inputs, and a rate rule of 300 per IP per 5 minutes (the 300 is an assumption: staff sign in from shared offices; tune from the count-mode metrics).

In `count` mode, managed groups use override action Count and rate rules use action Count. In `block`, managed groups apply their own actions and rate rules block.

## When to activate

- sustained malicious traffic;
- a large public registration campaign;
- repeated abuse of public endpoints;
- a compliance requirement.

## Steps (per environment, with the user's go-ahead)

1. Set the flag(s) in the deploy context. Keep `wafMode=count`.
2. `cdk diff` and read it: only `AWS::WAFv2::*` resources and the distribution's `WebACLId` should be new or changed.
3. For an environment outside us-east-1, `enableWaf` puts the ACL in its own stack there: `cdk bootstrap` us-east-1 once and deploy `edge-waf` first. `cdk deploy -e` the edge stack (and the identity stack for Cognito). CloudFront propagation takes a few minutes.
4. Run in `count` for **48 hours**. In the console (WAF, the ACL, "Sampled requests" and the `bms-<env>-*` CloudWatch metrics) look for counted legitimate traffic: staff sign-in, field app sync, Twilio webhooks, public forms, many families behind one IP (design 12.9).
5. Fix false positives (rule exclusions or a limit) and, once clean, set `wafMode=block` and deploy again.

## Rollback

Set the flag(s) back to `false` and deploy. The ACL and the association are deleted and the distribution's `WebACLId` is removed. To stop blocking without removing: set `wafMode=count` and deploy.

## Costs (design section 8, per environment, while on)

- App distribution: about $10-12 a month (ACL $5, about 5-7 rules at $1 each, $0.60 per million requests).
- Cognito ACL: about $8-10 a month more.
- Off: $0.

## Alarms (they work with WAF off)

Six standard CloudWatch alarms in the monitoring stack, on the existing SNS topic, from free log metric filters on the container log group (`BMS` namespace). Missing data does not breach.

| Alarm / metric | Filter on | Rule |
|---|---|---|
| `Api5xxRate` | `{"metric":"Api5xxRate"}` one line per 5xx response | Sum >= 10 in 5 min |
| `ApiLatencyP95` | `{"metric":"ApiLatencyP95","value":<ms>}` per request | p95 > 2000 ms for 3 x 5 min |
| `PublicRefusals` | `{"metric":"PublicRefusals","reason":…}` per refused public request: rate limits, a wrong Origin or CSRF value, a failed human check (not an expired draft or a paused country, which are ordinary) | Sum >= 50 in 5 min |
| `InvalidTokenBurst` | `{"metric":"InvalidTokenBurst"}` per invalid token | Sum >= 30 in 5 min |
| `MessagingFailureRate` | `{"metric":"MessagingFailureRate"}` per failed message | Sum >= 5 in 15 min |
| `MessagingSpendDaily` | `{"metric":"MessagingSpendDaily","value":<USD>}` per send | Sum >= 25 USD in a day (`MESSAGING_DAILY_SPEND_ALERT_USD`) |

The API and worker must log exactly these `metric` values (and the numeric `value` for latency and spend) with no personal data. A line with another `metric` value feeds no alarm.

Cost: 6 alarms x $0.10 a month beyond the account's 10 free alarms; the monitoring stack already has 4, so a single environment stays at 10 (free) and a second environment in the same account adds up to $0.60.

**Cognito `SignInThrottles`: not created.** The design lists unusual sign-in failures, but no Cognito metric is shown here to be available at no cost (some Cognito security metrics need the paid Plus tier), and the monitoring stack has no user pool reference. Add it only after confirming in the account that `AWS/Cognito` `SignInThrottles` is published without a feature charge; until then use the Cognito ACL's rate rule (count mode metrics) as the sign-in abuse signal.
