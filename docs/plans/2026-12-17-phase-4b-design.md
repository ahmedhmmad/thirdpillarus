# Phase 4b design: getting families in (links, digital ID, automatic sending)

Status: final draft for the user's approval, 2026-12-17. Builder check done; calls are in §10.
Builds on: the spec `2026-12-07-third-pillar-bms-design.md` (§3, §4, §7, §9). It also builds on Phases 1–3c and 4a, which are merged. Where this document and the spec differ, this document is the newer decision. The spec gets a short note pointing here.

## 1. Intent

Families today reach the system only through staff. Phase 4b lets them reach it themselves, and lets the system reach them without staff copying links by hand:

- **Invitations.** Staff invite a person to apply. The invitation goes out by WhatsApp automatically, falling back to SMS (and to email where the country allows it). The person fills in the application on their phone. It then lands in the existing review queue.
- **A public application link.** It is one per country, can be paused, and lets anyone apply.
- **The family's digital ID page.** It is a web page, so families install nothing. It shows the family's ID and QR code, and its link is sent automatically.
- **The sending system** behind all of this: Twilio WhatsApp and SMS, with every safeguard in spec §7. It is set up by a System Admin from a settings page, and secrets live only in AWS SSM.

The user's words, which every choice below follows: "everything should be automated"; "keep our current AWS architecture"; "never rely exclusively on Cloudflare"; "do not introduce … additional recurring costs without explicit approval".

## 2. Scope

### Goals (4b)
1. **Twilio settings page:**
   - credentials stored in SSM, encrypted with a dedicated KMS key;
   - checked before saving;
   - effective without a restart;
   - synced with Twilio's senders and templates;
   - mapped per country and per purpose;
   - with a test message and a connection status.
2. **Sending to households:** WhatsApp → SMS → email (where allowed) → "Call needed", with every safeguard below.
3. **Invitations:** create, send, resend, cancel, track and expire.
4. **Public application link** per country, with on/off and a paused message.
5. **Public application form** (the 4-step form from the mockup), in Arabic and English, for both invitations and the public link.
6. **Public digital ID page,** plus sending its link.
7. **Abuse protection without a CDN change:**
   - Turnstile, verified on the server;
   - rate limits in the application;
   - token-lookup limits;
   - monitoring and alarms.
8. **Messaging consent** (§5.8):
   - consent for new registrations;
   - a one-time, evidence-based migration for existing beneficiaries;
   - withdrawal and re-consent;
   - consent-preserving imports.
9. **AWS WAF as code,** off by default, with a separate switch per environment and for Cognito.

### Non-goals (moved to 4c or later)
- **To 4c:**
  - replies from families, the Communications thread, and the unknown-number assign screen;
  - distribution reminders, "distribution moved/cancelled", denial messages and other automatic messages (4b builds the engine they will use);
  - sending distribution tokens by WhatsApp or SMS.
- **To Phase 5:** the intake form editor. 4b uses one fixed public form per country, with the same Egypt-only fields as staff intake.
- Field intake on the phone app (3d).

### Anti-goals (failure even if it works)
- **A secret anywhere but SSM.** That means no Twilio or Turnstile secret in the database, logs, audit rows, error text, API responses or exports.
- **A message that reveals aid to an onlooker** in Gaza and the West Bank (neutral wording, spec §7).
- **A message sent twice,** or sent during quiet hours, or to a number that said STOP.
- **A public page that lets someone enumerate families** or learn whether a phone number or ID number is known.
- **Any paid infrastructure switched on without the user's approval.** WAF stays off; no Cloudflare proxy.
- **Staff work blocked because Twilio, SSM or Turnstile is down.** Messages wait in the outbox.

## 3. Constraints (decided with the user)

- **Cloudflare:** stays **DNS only**. No proxy, no extra CDN.
- **AWS stays as it is:** CloudFront, S3, Cognito, the origin secret header and the security group.
- **Twilio secrets:**
  - stored only in SSM as SecureStrings under `/bms/twilio/*`, encrypted with a **dedicated customer-managed KMS key** (~$1/month);
  - the API may write only those parameters;
  - the worker may only read them.
- **Non-secret settings and mappings** live in the database.
- **AWS WAF:**
  - defined in CDK behind `enableWaf` (default `false`) per environment, plus `enableCognitoWaf` (default `false`);
  - when off, **no WAF resource exists**;
  - turning it on is a context change plus `cdk deploy`, with no code or DNS change.
- **Turnstile:** free, verified on the server; its secret lives in SSM.
- **Costs:** no new recurring cost except the KMS key. Twilio messages are pay-per-use and fall under the per-country budget.
- **Existing rules still hold:**
  - test data only on staging;
  - SES stays in sandbox on staging;
  - clear error messages that say why, and who or what is needed, in the user's language;
  - neutral wording.

## 4. Approaches considered

| Decision | Options | Chosen | Why |
|---|---|---|---|
| How links reach families | Staff copy/share by hand; automatic via Twilio | **Automatic via Twilio** (user) | "everything should be automated" |
| Where the Twilio token lives | Encrypted in the DB; SSM written by the settings page | **SSM, written by the settings page** (user) | It keeps the spec's "secrets only in SSM"; the token can spend money |
| Edge protection | AWS WAF on; Cloudflare proxy in front of CloudFront; Cloudflare direct to origin; none now, WAF ready | **WAF ready but off; Turnstile + app limits** (user) | Privacy and complexity of a second CDN; no new recurring cost |
| 4b/4c split | Copy links in 4b, sending in 4c; sending engine in 4b | **Engine in 4b, conversations in 4c** (user agreed) | Invitations and ID links can't be automatic without the engine |

## 5. Design

### 5.1 Twilio configuration

**What is stored where**

| Item | Where |
|---|---|
| Account SID | DB (`messaging_config`, not secret) |
| API Key SID | DB |
| API Key secret | SSM `/bms/twilio/api-key-secret` |
| Auth Token (used **only** to check webhook signatures) | SSM `/bms/twilio/auth-token` |
| Last 4 characters of each secret | DB, for display |
| Turnstile secret | SSM `/bms/turnstile/secret` (site key in DB) |
| Config version | DB integer, bumped on every successful save |

**Why two secrets:** a restricted Twilio API Key covers sending, reading senders and phone numbers, reading Content templates and their approval status, and reading the account. Twilio signs status webhooks with the **Auth Token**, so that one is also needed. It is used for nothing else.

**Save flow** (System Admin only, through a new locked permission `messaging_settings`):
1. The admin enters new values. The API calls Twilio with the **new** credentials to fetch the account; this call is free.
   - If it fails, nothing is written. The message says what Twilio answered (e.g. "Twilio says this API Key does not exist on account AC…1234"), never the secret.
2. On success, the API writes the new SSM versions with `PutParameter --overwrite`, then, in one database transaction:
   - bumps `config_version`;
   - records the last-4s and who/when;
   - adds an audit row (no secrets) and a `pg_notify('messaging_config', version)`.
3. Every API and worker process listens on that channel and drops its cached credentials. As a fallback, a process also re-checks `config_version` every 5 minutes.
4. If step 2's DB transaction fails after SSM was written, the API puts the previous SSM version back (from `GetParameterHistory`) and reports the failure. The save is all or nothing from the admin's view.

**Rotation and rollback:**
- Rotation is a new save. SSM keeps the history.
- "Roll back to the previous credentials" re-writes the previous SSM versions through the same check-then-write flow, so a rollback to credentials Twilio no longer accepts is refused.
- In-flight sends finish with the credentials they started with. A send that fails with Twilio's "authentication failed" re-reads the credentials once before counting as a failure.

**Sync with Twilio:**
- Runs when the admin presses **Sync now**, and as a daily scheduled worker job.
- It reads WhatsApp senders, phone numbers and messaging services, and Content templates with their WhatsApp approval status.
- Results go into `twilio_senders` and `twilio_templates` (DB, not secret), each with `last_seen_at` and a `state`:

  | State | Meaning |
  |---|---|
  | `available` | Present and usable |
  | `missing` | No longer returned by Twilio |
  | `pending` | Awaiting approval |
  | `rejected` | Rejected by Meta |
  | `paused` / `disabled` | Paused or disabled |

- **Mappings are never changed by a sync.**
  - A mapping that points to a sender or template that is no longer `available` is **flagged** on the page and on the dashboard's "Needs your attention".
  - Sending with a flagged mapping stops for that purpose and country, and messages wait.
- The page shows the connection status, the last successful sync, and the last error.

**Mappings (DB):**
- Per country:
  - the WhatsApp sender;
  - the SMS sender: a number or an alphanumeric sender ID (Egypt needs an approved sender ID, spec §7);
  - whether family email is on (off by default in Gaza and the West Bank).
- Per purpose (`invitation`, `digital_id_link`; 4c adds more) and per language (ar, en): a Content template.
- The app also stores the template's variable names and a read-only copy of its wording, as the spec requires.
- Variables come from an allowlist per purpose. The invitation and ID-link templates may use only `firstName`, `link` and `orgShortName`. No zakat status, ID numbers or amounts.

**Test message:**
- The admin enters a phone number and picks a mapping.
- A confirmation states the number, the channel and that Twilio will charge for it.
- The send goes through the normal outbox, so all safeguards apply, and its result shows on the page.

**Limits and alerts (DB settings, per country):**
- the monthly budget in USD;
- alerts at 80% (to Country Managers and System Admins);
- at 100%, non-urgent purposes pause; urgent ones still send (no 4b purpose is urgent; 4c's "distribution cancelled" will be);
- a per-hour cap on household messages per country (default 200), as a runaway guard;
- the kill switch: pause all automatic messages for a country.

### 5.2 Sending engine

This reuses the existing `outbox_messages` and pg-boss pattern from staff email (`notify.service.ts`, `send-email.ts`) and extends it for households.

**Outbox changes:**
- Add `household_id` and `person_id`, plus `to_phone_id` (a reference to `phone_numbers`, not a copied number).
- Add `purpose`, `country_id` and `fallback_of` (the message this one replaces).
- Allow `recipient_kind = 'household'`, with a check that it has a household and a purpose.

**Idempotency key:** `purpose:household:triggering record:timing`, as in spec §7. Queuing the same thing twice inserts once.

**Send job:**
1. Claim the message: `queued` → `sending`, committed before the Twilio call.
2. Call Twilio with a `StatusCallback` URL.
3. Save Twilio's SID as soon as it returns.
4. **Recovery of a row stuck in `sending`:** look up the SID, or the message by its idempotency tag, in Twilio **before** any retry; never resend blindly. This differs from staff email, which marks such rows failed.

**Before each send,** the job checks the following. A message that is held stays `queued` with a reason and a `not_before` time:
- the kill switch;
- quiet hours (21:00–07:00 in the country's time zone);
- STOP on that number;
- the same template to the same number in the last 24 hours;
- the budget;
- the hourly cap;
- the mapping state.

**Fallback:**
1. WhatsApp failed, or not delivered within 6 hours → an SMS message is queued with `fallback_of` set.
2. SMS failed → email, if the country allows family email and the household has an address.
3. Otherwise a "Call needed" item opens in Needs review.

**Status webhook:** `POST /hooks/twilio/status`.
- Checked against the signature for the **public URL Twilio called** (`APP_BASE_URL` + path, as CloudFront passes the path unchanged).
- A bad signature is answered 403 and logged as an alert line.
- It updates the status and records the cost.
- It runs under the `app_hooks` database role with a narrow `security definer` function, never `app_api`.

**STOP/START:**
- Twilio's own opt-out handling plus the inbound STOP webhook write a `withdrawn` consent for the number (§5.8). Only the same number can START again.
- 4b stores opt-outs only. Showing replies is 4c.

**Staff work is never blocked:** queuing is a row insert in the caller's transaction. Twilio, SSM or Turnstile outages only delay sending. The dashboard shows "messages delayed" when any message has waited more than 30 minutes past its `not_before`.

### 5.3 Invitations

**Who can invite:**
- A new permission `invitations`, given to Intake Only, Case Worker, Country Manager and System Admin.
- Intake Only sees only the invitations they sent (spec §3); the others see their country's.

**Creating one:**
- Staff enter a name, a phone (required) and an optional email.
- The invitation is stored with an expiry (country setting, default **30** days, mockup note: 14 elsewhere is resolved to 30 per spec), a status and the sender.
- It queues the `invitation` message.

**The link:** `https://<app>/apply/i/<token>`.
- The token is long and random; only its hash is stored.
- The link is good for one application.

**Status:**

| Status | Set when |
|---|---|
| `sent` | queued or sent |
| `delivered` | from the webhook |
| `failed` | every channel failed; a "Call needed" item opens |
| `opened` | the first time the link is loaded |
| `started` | the first draft save |
| `submitted` | the application is sent |
| `expired` | the expiry passes |
| `cancelled` | staff cancel it, with a reason |

**Resend:** issues a new token and a fresh expiry, and cancels the old link (mockup text).

**Expired and cancelled links** show a friendly page asking the person to contact Third Pillar. They say nothing about who was invited.

The Invitations page follows `Invitations.dc.html`: filters, search, Copy link (kept as a backup), Resend, Cancel and View application.

### 5.4 Public application link and form

**The public link:** `https://<app>/apply/<countryCode>`.
- Country settings: **Applications on/off** plus the "message shown on the link while it is off" (mockup `CountrySettings`).
- Location-specific links (mockup `FormSettings`) wait for the Phase 5 form editor. In 4b there is one link per country.

**The form:**
- The 4 steps of `PublicForm.dc.html`: about you, your children, your situation, review and consent.
- Fields are a subset of staff intake. It is validated by the same shared zod schema in a `public` mode, which requires only what a family can know.

**Drafts:**
- Drafts are kept on the server, keyed by the invitation, or by a random draft key in a cookie for the public link. They expire after 7 days.
- A lost connection loses nothing already saved.

**Submit:**
- Creates households exactly as staff intake does (same `submit` path, same ID-number sealing, same duplicate check), with `intake_source` = `invitation` or `public_link`.
- Status is `pending_review`, so they appear in the existing review queue, which already shows the source.
- **The duplicate check never tells the applicant anything.** A possible duplicate is flagged for staff in review.

**Database access:**
- Public requests run under the `app_public` role on a separate small pool.
- They reach data only through `security definer` functions: start or save a draft, submit, and read an invitation's state by token hash.
- There is no table access.

**Turnstile:**
- On the first load and on submit, verified on the server.
- A failed check is answered with a clear "please try again" in the page's language.

**Rate limits (application, per client IP and per token):**
- draft saves: 30/minute;
- submit: 5/hour;
- invitation-token lookups: 20/minute.
- Limits are counted in Postgres, so they survive restarts.

**Client IP:**
- A CloudFront viewer-request function on `/api/*` writes the viewer's IP into `x-bms-client-ip`, overwriting anything the client sent. The managed `ALL_VIEWER_EXCEPT_HOST_HEADER` policy (kept as is) forwards it.
- The API reads only that header. Every request already passed the global origin-secret guard (`origin.guard.ts`), so the header can only have come from CloudFront.
- Cost: CloudFront Functions, ~$0.10 per million requests.

**Privacy notice:** the form shows the consent wording from spec §9 and mentions Turnstile (Cloudflare) as a processor.

### 5.5 Digital ID page

**The token problem:**
- The printed card's family token is stored only as a hash. So the page cannot show it, and reissuing it would cancel the printed card.
- **New token kind `digital`:** one live per household, issued when the ID link is sent, revocable on its own.
- Scanning accepts `digital` exactly like `family` (3b scan service and 3c phone packages, which carry token hashes by kind).
- Reissuing the printed card never touches the digital one, and the reverse.

**Page:** `https://<app>/id/<token>`.
- It shows only the mockup's fields: family number, head's name in both scripts, country and household size, QR code, next distribution (name, date, time, place), programs, who it covers, and "beneficiary since".
- It shows no amounts, zakat status or ID numbers.
- The next distribution is shown only once the household is on that distribution's list and it is scheduled.

**Protection:**
- `noindex`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`.
- The token lookup is rate-limited per IP: 20/minute, and 200/day per IP across tokens.
- An unknown or revoked token shows the same neutral "this link no longer works, contact Third Pillar" page, with the same timing.
- Lookups go through an `app_public` `security definer` function that returns only the page fields.

**"Save to phone":** downloads the card as a PNG drawn in the browser, and offers "add to home screen". No Apple or Google Wallet.

**Sending the link:**
- When a household is approved, the `digital_id_link` message is queued automatically, if the country turns that on (default on).
- Staff can also send it again from the profile. "Send again" re-sends the same link.
- "Replace link" revokes the digital token and sends a new one.

### 5.6 Web security for public pages

- A CloudFront response headers policy adds a CSP on `/apply/*` and `/id/*`. It allows Turnstile's script and frame only there.
- The rest of the app gets a CSP without Turnstile. This is the first CSP in the app, so it starts in report-only for one week on staging.
- Public pages sit outside the signed-in Shell, so they set `lang` and `dir` themselves. The language is chosen by the link (country default), with a switch.

### 5.7 Optional AWS WAF (built, off)

**Switches (CDK context):**
- `enableWaf` (default `false`, per environment): a CLOUDFRONT-scope web ACL on the app distribution.
- `enableCognitoWaf` (default `false`): a REGIONAL web ACL on the user pool.
- `wafMode` = `count` | `block` (default `count` on first activation).

**Rules:**
- AWS managed: Common, Known Bad Inputs, IP Reputation.
- Rate-based rules:
  - `/apply/*` and `/id/*`: 100 per 5 minutes per IP;
  - `/api/*` overall: 2,000 per 5 minutes per IP.
- **Exclusions, required for compatibility:**
  - `/hooks/twilio/*` skips the body-size and Common rules that block Twilio's form posts, but keeps the rate rule;
  - the field app's `/api/field/*` large sync bodies skip `SizeRestrictions_BODY`.

**Monitoring** (built now, works with WAF off):
- CloudWatch alarms on 5xx rate, p95 latency, rate-limit refusals and Turnstile failures (from log metric filters), and abnormal request volume.
- The existing memory, OOM and health alarms stay.
- A daily Twilio spend line per country.

**Runbook:** activation criteria, deploy and rollback steps, and costs; see §8.

### 5.8 Messaging consent (decided with the user)

**What exists today:**
- `phone_numbers.opt_in` (never set; default false).
- `person_contacts.consent`, which staff intake fills with `agreed` and the privacy-notice version. That is consent to the record, not explicitly to messages.
- The Phase 2 Excel import stores no consent.

**Model: a new append-only `messaging_consents` table.** Each row is one consent event for one person and one phone number. It holds:

| Field | Content |
|---|---|
| `status` | `granted` or `withdrawn` |
| `source` | `legacy_consent`, `invitation_attested`, `public_form`, `staff_recorded`, `re_consent`, `import_evidence` or `stop_reply` |
| `scope` | the purposes it covers: `application_updates`, `assistance_notifications`, `digital_id` |
| `channels` | any of `whatsapp`, `sms`, `email` |
| `consented_on` | the original consent date: **null when unknown, never invented** |
| `recorded_at` | when the system recorded it (for the legacy migration, the migration date) |
| `evidence` | reference, document, notes, the privacy-notice version |
| `recorded_by` | the staff member who recorded it |
| `batch_id` | the legacy migration batch, when it came from one |

- The current state for a person and number is the latest row.
- `phone_numbers.opt_in` is no longer used for decisions. It is dropped or kept only as a derived flag (builder's choice).

**Sending rule:** a household message goes to a number only if all three hold:
1. the latest consent for that person and number is `granted`;
2. it covers the message's purpose (invitation and application messages → `application_updates`; ID link → `digital_id`; 4c's distribution messages → `assistance_notifications`);
3. it covers the channel.

The fallback only moves to channels the consent covers. Consent is never widened by the system: a purpose or channel outside the scope needs a new consent row.

**Withdrawal and re-consent:**
- STOP from a number writes `withdrawn` (source `stop_reply`) for every person on that number. Staff can also record a withdrawal.
- A withdrawal always wins over earlier grants. Only a new `granted` row ends it: START from the same number, or a staff-recorded re-consent with evidence.
- No bulk process may write `granted` over a `withdrawn`.

**New beneficiaries:**
- **Invitation:** staff tick "This person asked for, or agreed to, a link by WhatsApp or SMS" (required). That writes `invitation_attested`, scope `application_updates`, on the invited number.
- **Public form:** a separate, optional tick at the consent step: "Send me messages about my application and my family ID by WhatsApp or SMS". It writes `public_form` with scope `application_updates` + `digital_id`.
  - If they don't tick it, no automatic messages go out, and the profile shows **"No messaging consent"** so staff can print the card instead.
- **Staff intake** (existing form): the same tick is added, writing `staff_recorded`.
- **A new or changed phone number on an existing person** carries no consent until staff record it, with evidence or the person's tick. Until then nothing is sent to that number.

**Existing beneficiaries: one-time legacy consent migration.**
- **Who:** a System Admin, through a new locked permission `consent_migration`.
- **Evidence sources** (the admin picks one or both):
  - **An evidence file** (CSV/Excel). Each row names the person (family number plus name, or phone), with the channel(s), scope, the original consent date if known, and an evidence reference.
  - **A rule for records created by staff intake in this system:** "privacy-notice version X covered messaging for scope Y and channels Z". It applies to persons whose `person_contacts.consent` records that version with `agreed: true`.
- **Dry run first.** It changes nothing and reports counts and downloadable lists:
  - would be granted;
  - already consented (no change);
  - **opted out or withdrawn: skipped, never overridden**;
  - **insufficient evidence**: no evidence row, an unmatched person, a number not on the person, or an ambiguous match. These are flagged for follow-up, not opted in;
  - file rows that match nothing.
- **Apply:**
  - The admin authorizes a specific dry-run result with a reason. It is applied only if the data hasn't changed since the dry run; otherwise a new dry run is needed.
  - It writes `granted` rows with `source = legacy_consent`, `consented_on` from the evidence (or null), `recorded_at` = now and the `batch_id`.
  - **Idempotent:** a person and number that already has a `legacy_consent` grant from the same evidence is skipped.
  - Audited: who, when, counts, and a file hash.
- **Follow-up:** flagged records open a "Consent follow-up" item in Needs review, one per household, so staff can record consent when they next speak with the family.

**Future Excel imports:**
- Optional consent columns, with the same fields as the evidence file. With them, rows are written as `import_evidence`; without them, **no consent**.
- An import never writes over an existing consent row and never touches a `withdrawn`.

**Tests:**
- the dry run writes nothing;
- apply twice equals apply once;
- a withdrawn number is never granted by migration, import or rule;
- insufficient evidence opens follow-up and sends nothing;
- an out-of-scope purpose or channel is held;
- STOP withdraws for every person on the number;
- a new number has no consent;
- an unknown original date stays null.

### 5.9 IAM and KMS

**New KMS key** `bms-<env>-messaging`:
- The key policy lets the host role use `kms:Encrypt` and `kms:Decrypt` only with the encryption context `PARAMETER_ARN` under `/bms/twilio/*` and `/bms/turnstile/*`.
- Key rotation on.

**Host role:**
- `ssm:PutParameter` on `/bms/twilio/*` and `/bms/turnstile/*` only.
- Reads already allowed by the existing `/bms/*` read grant.

**The host runs both the API and the worker,** so the "worker read-only" separation is enforced in code: only the API's settings module has a writer. A true IAM split needs separate instance roles or task roles. That is noted as a limit of the single-host design; see §9.

## 6. Data changes (summary)

- **New tables:**
  - `messaging_config`
  - `twilio_senders`
  - `twilio_templates`
  - `messaging_mappings`
  - `messaging_country_settings` (could also be keys in `countries.settings`; builder's choice)
  - `invitations`
  - `public_drafts`
  - `rate_counters`
  - `messaging_consents` (replaces a separate opt-out table; STOP is a `withdrawn` row)
  - `consent_migration_batches`
- **Changed:**
  - `outbox_messages`: the columns above;
  - `households.intake_source`: a CHECK in `0016`; drop and recreate it to add `invitation` and `public_link`;
  - `digital_ids.kind`: a CHECK in `0039`, tied to `distribution_id`; recreate it to add `digital`, and keep the `digital_ids_one_live` index working (one live `digital` per household);
  - permissions: `invitations`, plus `messaging_settings` and `consent_migration` (both locked to System Admin).
- **Roles:**
  - `app_public` and `app_hooks` get only `security definer` functions;
  - `app_worker` gets the outbox columns it updates.

## 7. Tests (must exist)

- **Security:**
  - no secret in API responses, logs, audit rows or errors (a test plants a recognisable secret and searches every output);
  - `app_public` cannot read any table;
  - unknown, revoked and valid tokens are indistinguishable except on success;
  - a bad webhook signature is refused, and a valid one behind CloudFront's path passes.
- **Credentials:**
  - an invalid new credential keeps the old one;
  - a DB failure after the SSM write restores the old SSM version;
  - the cache drops on notify;
  - the 5-minute fallback picks up a change made while notify was missed;
  - rollback works.
- **Sync:**
  - a missing sender or a rejected template flags its mapping and never changes it;
  - sending for that purpose holds.
- **Sending:**
  - a crash after Twilio accepts doesn't resend;
  - the same reminder queued twice sends once, and two timings both send;
  - quiet hours hold until 07:00 local;
  - STOP on one number leaves the household's others active;
  - fallback WhatsApp → SMS → email → Call needed;
  - budget 80% alerts and 100% pause;
  - the kill switch;
  - a Twilio outage leaves messages queued and staff work unaffected.
- **Invitations:**
  - expiry;
  - resend cancels the old link;
  - one application per link;
  - Intake Only sees only their own.
- **Public form:**
  - drafts survive reloads;
  - submit creates `pending_review` households with the right source;
  - a duplicate is never revealed;
  - Turnstile failure is refused;
  - rate limits.
- **Digital ID:**
  - `digital` tokens scan like `family` on the web and the phone;
  - replacing the digital link doesn't touch the printed card.
- **Infra:**
  - with `enableWaf=false` the synthesized templates contain no `AWS::WAFv2::*`;
  - with `true` they do, with the exclusions above;
  - the KMS key policy is scoped.

## 8. Costs and WAF runbook summary

**Monthly cost, staging:**

| Item | Cost |
|---|---|
| Today | ~$38–41 |
| KMS key | +~$1 |
| CloudWatch alarms (a few more) | +~$0.50 |
| **Total** | **≈ $40–43** |

Production adds the same items when it is built.

**Twilio:** pay-per-message, capped by the per-country budget.

**WAF when turned on:**

| Item | Cost |
|---|---|
| Web ACL | $5/month |
| Rules (~5) | ~$1/month each |
| Requests | $0.60 per million |
| **App distribution** | **≈ $10–12/month** |
| Cognito ACL (if turned on) | ≈ $8–10/month more |

**Activation criteria (any one):**
- sustained abuse that the app's limits refuse at more than 1,000 requests/hour;
- a credential-stuffing pattern on sign-in;
- a security review that requires it;
- going live in production with public links, if the user decides.

**Steps and rollback:**
1. Set the context flag, `cdk diff`, `cdk deploy -e` (edge, and identity for Cognito).
2. Run in `count` for 48 hours, then `block`.
3. Rollback is the flag back to `false` and deploy. The ACL is removed and the distribution is detached.

## 9. Limits and open points

- **Single host:** the API and worker share one EC2 role, so "worker read-only" is enforced in code, not IAM (§5.9).
- **Cognito sign-in** stays unprotected by WAF unless `enableCognitoWaf` is turned on.
- **Twilio and Meta approvals are outside engineering:**
  - the WhatsApp sender;
  - the templates in Arabic and English for each country;
  - Egypt's SMS sender ID.

  Until they exist, staging runs against a fake Twilio, and real sends stay paused by the kill switch.
- **Privacy notice and counsel:** they must mention Twilio (messages) and Cloudflare Turnstile (bot check) as processors.

## 10. Calls made after the builder check (mine; the user can overturn any)

1. **Who owns a public or invitation submission.**
   - Drafts and token lookups run under `app_public` through `security definer` functions.
   - The API seals ID numbers (KMS) **before** each draft save, as staff drafts do in `storable()`. A public draft never holds a plaintext ID number.
   - On submit, the API converts the stored draft into households with the **same intake code as staff**. It runs under `app_api` as a fixed, non-login system user, "Public application", one row in `users`. That user is the audit actor and `created_by`; its use is limited to that one code path.
   - `case_worker_id` is the inviter for invitations, and empty for the public link (the review queue assigns one on approval).
2. **Phone numbers for the worker.**
   - `app_worker` gets one `security definer` function that returns the number for a given outbox row. No grant on `phone_numbers`.
   - STOP is per phone number across all countries, as spec §7 says "per phone number".
3. **Who inserts outbox rows.**
   - The API inserts them in the acting staff member's transaction: the inviter, or the approver for the ID link.
   - Rows get `country_id`, with country-scoped RLS for reading (dashboard, budget sums, Call needed).
   - Household `vars` get a check: an allowlist per purpose.
4. **Public routes:**
   - The API lives under `/api/public/*`, with no session or CSRF middleware there; Turnstile and rate limits apply instead.
   - The pages `/apply/*` and `/id/*` are SPA routes from S3. New CloudFront behaviors for those paths carry the page CSP.
5. **Cache invalidation:**
   - No pooler is in use (direct connections), so each API and worker process keeps one LISTEN connection.
   - The 5-minute version check is the fallback, and is enough on its own if LISTEN drops.
6. **KMS:**
   - The host role gets `kms:Decrypt` (worker reads) and `kms:Encrypt` (API writes) on the new key, with the `PARAMETER_ARN` context.
   - No `/bms/twilio/*` parameters exist yet, so every version, including old ones used for rollback, is under the new key.
7. **Budget:**
   - It is checked against an **estimate** at send time: a per-country, per-channel price table in settings, seeded with Twilio's published prices.
   - The estimate is corrected by the real price when Twilio's webhook reports it.
   - Amounts are stored in minor units (cents), as `cost_minor` is.
8. **Quiet hours** use `countries.time_zone` (IANA, e.g. `Asia/Gaza`, which follows Palestine's daylight-saving changes). They apply to every automatic household message, invitations included: an invitation made at 22:00 goes out at 07:00.
9. **Stuck `sending` rows:** household messages get their own recovery path (look up in Twilio first). The staff email rule, mark failed and never resend, stays as it is.

## 11. Left to the builder

- Table and column names beyond those named.
- Whether the messaging country settings live in `countries.settings` or their own table.
- The rate-counter implementation.
- How the public draft cookie is named and scoped.
- The exact CloudWatch metric filters.
- The PNG rendering of the card.
- The template wording itself (each country team signs off).
