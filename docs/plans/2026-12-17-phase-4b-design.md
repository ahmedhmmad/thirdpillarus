# Phase 4b design: getting families in (links, digital ID, automatic messages)

**Status:** revision 3, approved for implementation 2026-12-17. §12 holds the approved refinements and wins over earlier sections.
- It incorporates the user's consolidated review ("Phase 4b — consolidated final design review"). Where that review and revision 1 differed, the review wins.
- The companion document `2026-12-17-phase-4b-review-response.md` holds the prototype mapping, missing assets, conflicts resolved, open decisions and the task sequence.

**Builds on:**
- the spec `2026-12-07-third-pillar-bms-design.md` (§3, §4, §6, §7, §9);
- Phases 1–3c and 4a, which are merged.

**Precedence when sources conflict** (user's order):
1. approved business decisions and beneficiary privacy;
2. security, authorization and data integrity;
3. the institutional prototypes (`Third Pillar – Beneficiary Management System-project/*.dc.html`);
4. existing components;
5. new choices.

## 1. Intent and principles

**The operational experience:**
1. Staff create or approve a record.
2. The system does the rest.
3. The family receives a WhatsApp message.
4. One tap opens the service.
5. Staff step in only when something needs a person.

**Principles, in the user's order:**
1. Maximum automation.
2. Very simple beneficiary access.
3. Continuity with existing beneficiaries.
4. Minimal staff work.
5. Data integrity and privacy.
6. No duplicate operations.
7. Controlled costs.
8. Fidelity to the institutional designs.
9. Compatibility with past and future phases.
10. Maintainability.

**"One click to the intended service":**
- no accounts, passwords or OTP;
- no repeated ID entry or consent prompts;
- no app install;
- no visible CAPTCHA in ordinary use.

Security runs in the background.

## 2. Scope

### In Phase 4b

**Technical messaging setup:**
- **Twilio Settings** (System Admin):
  - credentials in SSM under a dedicated KMS key, with versioned activation, rotation and rollback;
  - sync of senders and templates;
  - country and purpose mappings;
  - test connection and test message;
  - status;
  - a global kill switch.

**The sending engine:**
- WhatsApp → SMS → email → staff follow-up, each only where configured and consented;
- quiet hours, consent rechecks, budgets with reservations, cost reconciliation;
- delivery states;
- no blind resends.

**Messages and family workflows:**
- **Messages page** (`Communications.dc.html`), with the 4b message types only:

  | Message type | Sent | Phase 4b status |
  |---|---|---|
  | Invitation to apply | manual | in |
  | Application received | automatic | in |
  | Approval & digital ID | automatic | in |
  | Waiting list, Not approved, Additional document, Distribution reminder | — | documented and supported by the model; built in 4c |

  The page also has:
  - the "This month" figures;
  - the recent-messages log with failed messages and "Send again";
  - providers status;
  - the safeguards panel.
- **Invitations:**
  - one person or many (up to 200 per batch, paste or CSV), from Beneficiaries;
  - an Invitations tab with status tracking, resend, cancel, copy link and view application (`Beneficiaries.dc.html`, `Invitations.dc.html`).
- **Public application form:**
  - the country link (on/off, with a paused message), mobile-first, 4 steps;
  - drafts that survive interruptions, with the same intake services as staff (`PublicForm.dc.html`, `IntakeExternal.dc.html`).
- **Digital family ID page:**
  - a shared component with a configuration per country;
  - direct access from the link;
  - "Save to phone" image and add to home screen (`DigitalID.dc.html`, `DigitalIDEgypt.dc.html`).

**Cards and tokens:**
- **Printed card:** brought fully in line with `IDCard.dc.html` (the card exists from 3b). Printed and digital tokens are independent, with ordinary reprint vs security replacement.
- **Token recovery** (encrypted) so existing links can be resent and copied.

**Consent and family profile:**
- **Messaging consent:**
  - resolved per person, contact point, channel and purpose;
  - new-registration flows;
  - the one-time legacy migration for existing beneficiaries;
  - withdrawal and re-consent;
  - consent-preserving imports.
- **Profile additions** (`Profile.dc.html`): "Privacy and messages", the digital ID block (share, resend, replace, print), and the Communications section (contacts, consent per type and channel, message history, send again).

**Protection, settings and operations:**
- **Public-page protection:**
  - non-interactive Turnstile on forms only;
  - rate limits;
  - CSRF and Origin checks for drafts;
  - CSP, no-store, noindex.
- **AWS WAF as code,** off by default.
- **Monitoring and alarms,** plus a runbook.
- **Country settings additions** (`CountrySettings.dc.html`): external application link on/off and the paused message, invitation expiry (default 30 days), quiet hours, family email on/off, and digital ID on approval.
- **Dashboard and Needs review** reuse: "Call needed", "Consent follow-up", "Messages delayed", "Mapping needs attention".

### Not in Phase 4b (documented, supported by the model)
- **4c:**
  - Waiting list, Not approved, Additional document needed and Distribution reminder messages;
  - template creation and submission from the app;
  - inbound replies and the inbox (only STOP/START are handled in 4b);
  - unknown-number assignment;
  - distribution notification campaigns;
  - sending distribution tokens.
- **Phase 5:**
  - the intake form editor and per-location links;
  - the Document types admin;
  - Beneficiaries "By program" tab and CSV export (not 4b requirements).
- **Out:**
  - Apple and Google Wallet;
  - advanced analytics;
  - Cloudflare proxy;
  - any paid service without approval.

## 3. Constraints

- **AWS stays as it is:** CloudFront, S3, Cognito, EC2, RDS, the origin secret and its rotation, auth, country RLS and audit.
- **Cloudflare stays DNS only.** Turnstile is used as an independent service.
- **Secrets live only in SSM,** under `/bms/twilio/*` and `/bms/turnstile/*`, encrypted with the dedicated customer-managed KMS key.
- **WAF:** built behind `enableWaf=false` and `enableCognitoWaf=false`. No WAF resources exist while off.
- **Real messaging stays off** until real credentials, senders, templates and country requirements are validated. Production activation needs explicit authorization.
- **Staging uses a fake Twilio** until then.
- **The legacy migration is built,** but not run during design or build.
- **No production infrastructure change** during design.
- **Accepted limit:** the API and worker share one EC2 role, so the worker is read-only at the application level. This is revisited when they are deployed apart.

## 4. Approaches considered (decided)

| Decision | Chosen | By |
|---|---|---|
| How links reach families | Automatic via Twilio | user |
| Where secrets live | SSM, written by the settings page | user |
| Edge protection | Turnstile + app limits; WAF built but off; no Cloudflare proxy | user |
| 4b/4c split | Engine, registration journey and digital ID in 4b; ongoing notifications and replies in 4c | user, refined in §2 |
| How links survive hash-only storage | Encrypted token copy for invitations and digital IDs (§5.6) | review §16 |
| Where the token sits in the URL | In the URL **fragment** (`#`) (§5.6) | design call |

## 5. Design

### 5.1 Twilio settings and credential management

**What is stored where:**
- **SSM** (SecureString, customer-managed KMS key `bms-<env>-messaging`):
  - `/bms/twilio/api-key-secret`
  - `/bms/twilio/auth-token` (used only to check webhook signatures)
  - `/bms/turnstile/secret`
- **Database** (`messaging_config`, one row, never secret):
  - the account SID, API Key SID and Turnstile site key;
  - masks (last 4 characters);
  - **the active SSM version number of each secret** (`api_key_secret_version`, `auth_token_version`, `turnstile_secret_version`);
  - `config_version`, the last validation time, the last successful sync and the last error.

**Reading:**
- Processes read secrets **by explicit version** (`name:version`), never "latest". A half-finished save can therefore never be used.
- They cache by `config_version`.

**Save (credential set):**
1. **Validate the proposed set before writing anything:**
   - **API Key:** call every endpoint 4b relies on (account fetch, Messages list, Content list, IncomingPhoneNumbers list, messaging services or senders list). One that answers 401/403 names the missing permission. Restricted keys are used where these calls pass; otherwise the page says which permission the key lacks.
   - **Auth Token:** it can't be proven by an API call. The page computes a signature over a sample request with it, and checks it against a signature Twilio produced. That signature comes from the **Test webhook** step: a test message whose status callback must verify. Until that passes, the page shows "Webhook signing not yet verified". The **Auth Token is never assumed valid because the API Key is valid.**
2. **Write the new SSM versions** with `PutParameter --overwrite` and record the returned version numbers. Nothing is active yet.
3. **Confirm the complete set:** read back each new version and repeat the API check.
4. **Activate atomically** in one DB transaction:
   - update the version references and masks;
   - bump `config_version`, guarded by `where config_version = <expected>`, so concurrent admin saves conflict cleanly ("Another admin saved settings at 10:42. Reload and try again.");
   - audit row (who, when, which fields changed, outcome; never values);
   - `pg_notify('messaging_config', version)`.
5. **Every API and worker process** reloads on the notification. A 5-minute check of `config_version` is the fallback.

**Failures:**
- **A failed validation** writes nothing and keeps the current set.
- **A failure after the SSM write and before activation** leaves orphan SSM versions that are never referenced. They are harmless; activation simply didn't happen. The page reports it.
- **A crash anywhere** leaves the last active references in force.
- **SSM unavailable:** saves are refused with a clear message, and running processes keep their cached set.

**Rollback:**
- The page lists the earlier activated version sets, recorded in a `messaging_config_history` table: versions, masks, who and when.
- Rolling back means re-validating that set against Twilio, then activating its references.
- SSM keeps **100 versions** per parameter. Version sets older than that are marked unavailable, and the page explains why.

**Queued messages** are sent with whatever set is active when their turn comes. On an "authentication failed" answer, the process reloads once before counting the attempt as failed.

**Sync** (after each successful save, on "Sync now", and daily):
- It reads WhatsApp senders, phone numbers, messaging services and alphanumeric sender IDs, and Content templates with their WhatsApp approval states, into `twilio_senders` and `twilio_templates`, with `state` and `last_seen_at`.
- **Mappings are never changed by a sync.** A mapping whose sender or template is no longer `available` is flagged on the page and in "Needs your attention", and sending for that purpose and country holds.

**Mappings:**
- Per country: the WhatsApp sender, the SMS sender, and whether family email is allowed.
- Per purpose × language: an approved Content template. The variable names and the wording are stored read-only, with an Arabic and English preview.
- **The approved template stays active** until a replacement is approved in Twilio and the admin activates it.

**Page** (System Admin, locked permission `messaging_settings`):
- credentials (write-only, masks shown);
- Test connection, Test webhook, Test message (with a confirmation naming the number, channel and cost);
- connection status, last validation, last sync;
- senders and templates;
- the mappings;
- the global kill switch.

It follows the existing settings layout (`CountrySettings.dc.html` language).

### 5.2 Message types and timing

| Purpose | Trigger | Default timing | Consent purpose | Phase |
|---|---|---|---|---|
| `invitation` | staff send from Beneficiaries | immediately | `invitation` | 4b |
| `application_received` | application submitted (link or staff intake) | immediately (or 1 hour) | `application_updates` | 4b |
| `approval_digital_id` | staff approve; the digital ID is issued in the same transaction | immediately (or 1 hour, or next morning 09:00) | `application_updates` + `digital_id` | 4b |
| `waiting_list` | added to a waiting list | — | `application_updates` | 4c |
| `not_approved` | denied | next morning 09:00 | `application_updates` | 4c |
| `additional_document` | upload rejected or requested | — | `application_updates` | 4c |
| `distribution_reminder` | distribution scheduled | 2 days before + morning of | `distribution_reminders` | 4c |

- **One message instead of two.** Approval and the digital ID link are a single message, as in the prototype. "Application received" will carry the document upload link once a public upload page exists (4c); in 4b it carries the reference and next steps.
- **No confidential content.** No reason for a denial, no amounts, zakat status or ID numbers. Variables come from an allowlist per purpose (`firstName`, `refCode`, `link`, `orgShortName`).
- **Messages page** settings per type: on/off and timing (from the allowed options). Channel order is WhatsApp → SMS → email, limited per country and by consent. The prototype's "WhatsApp + email" option means email is also sent **only if email consent exists** (§5.5).
- **Manual "Send again"** works from the Messages log and the profile. It goes through the same checks.
- **Templates page** (`TemplateEditor.dc.html`): read-only. It shows which Twilio template each message uses, its variables and an Arabic and English preview, with "Edit in Twilio".
- **Family email:** sent through the existing Amazon SES with bilingual templates in the repo; the approval email follows `ApprovalEmail.dc.html`. The prototype's "Resend" email provider is not adopted (no new paid service).

### 5.3 Sending engine and reliability

**Outbox:** the existing `outbox_messages` is extended.
- **New columns:**
  - `household_id`, `person_id`, `contact_id` (which contact point), `purpose`, `country_id`, `language`;
  - `not_before`, `hold_reason`, `fallback_of`;
  - `est_cost_micros`, `cost_micros`, `reconciled_at`.
- **Status values:**

  | Status | Meaning |
  |---|---|
  | `queued` | waiting, possibly held with a reason |
  | `processing` | claimed |
  | `accepted` | Twilio returned a SID |
  | `sent` | sent |
  | `delivered` | delivered |
  | `read` | read |
  | `failed` | failed |
  | `undelivered` | undelivered |
  | `suppressed` | not sent: consent, kill switch, cancelled invitation and so on |
  | `awaiting_investigation` | outcome unknown, so it is never resent automatically |

  The staff email path keeps its current statuses, mapped onto these.
- **Idempotency key:** `purpose:recipient:trigger record:timing`. The same event queued twice inserts once.
- **RLS:** country-scoped reading for staff. The worker reaches the recipient's address only through a `security definer` function that returns the number or email for one outbox row.

**Send job:**
1. **Claim:** `queued` → `processing`, committed.
2. **Recheck immediately before sending:**
   - the global and country kill switches;
   - quiet hours (country setting, default 21:00–07:00 in the country's IANA time zone);
   - **consent** for this person, contact point, channel and purpose;
   - the 24-hour same-template rule;
   - the mapping state;
   - the hourly cap;
   - a **budget reservation** (below).

   A message that fails a recheck goes back to `queued` with `not_before` and `hold_reason`, or to `suppressed` if it can never be sent.
3. **Call Twilio,** with `StatusCallback = /hooks/twilio/status?o=<outbox id>` so the callback identifies the row by itself.
4. **Store the SID at once** (`accepted`).

**Unknown outcomes** (timeout, crash after the call, no SID stored):
- The row stays `processing` past a deadline, and the **reconcile job** looks for it in Twilio by our correlation: the callback URL's `o` parameter, and a Messages list filtered by To, From and a 10-minute window, matched on the Content SID.
- Twilio's Messages API has no idempotency key for creating messages. An **integration test against Twilio's test credentials** confirms this before the build relies on it. If a lookup is possible, the build uses it; the correlation above is the fallback either way.
- **Found** → the row takes that SID and status.
- **Not found and the outcome cannot be proven** → `awaiting_investigation`, shown to staff with "Check and send again". **Never resent automatically.**

**Callbacks:**
- The webhook verifies the signature over the **public URL Twilio called** (`APP_BASE_URL` + path + query).
- Updates are **monotonic**: a later status never goes back (`delivered` doesn't return to `sent`).
- Duplicates and out-of-order callbacks are absorbed: each callback is stored once by `(sid, status)`.
- Missing callbacks are covered by the reconcile job, which fetches the message from Twilio for rows not final after 30 minutes.

**Fallback:**
- **When:** WhatsApp `failed` or `undelivered`, or not `delivered` within the country's fallback window (default 6 hours, configurable).
- **Checks first:** the current status (fetched from Twilio when the window expires), then consent for the next channel. It creates **one** fallback row: the idempotency key `fallback:<original id>:<channel>` makes duplicate fallback jobs impossible.
- **Order:** SMS, then email, then a "Call needed" item in Needs review (for example "Call needed – digital ID not sent").

**Budget and costs:**
- Costs are stored in **micro-dollars** (`bigint`, 1 = $0.000001), which keeps fractional-cent prices exact.
- **Reservation:**
  - before sending, the job reserves the estimated price (from a per-country, per-channel price table in settings) on `messaging_budget_months (country, month)`;
  - the reservation is one conditional `update … set reserved = reserved + est where spent + reserved + est <= limit`. Concurrent workers cannot overshoot;
  - there is a global limit as well as country limits;
  - fallback messages reserve like any other.
- **Reconciliation:** an hourly job fetches the final `price` of messages in a final state with no recorded cost. The callback isn't relied on for prices.
  - It moves the amount from reserved to spent once per message, guarded by `reconciled_at`, so there is no double counting.
  - A daily check compares against Twilio usage records.
  - The page labels estimated and actual amounts.
- **Alerts:**
  - at the configured warning threshold (default 80%);
  - at 100% non-urgent purposes pause (none of the 4b purposes is urgent);
  - unusual hourly volume;
  - sustained failure rate above 20% over an hour.

**Staff work is never blocked:** queuing is an insert in the staff transaction, and outages only delay sending.

### 5.4 Invitations

**Permission:** `invitations` (new) for Intake Only, Case Worker, Country Manager and System Admin. Intake Only sees only their own; country scope as today.

**Invite panel** (`Beneficiaries.dc.html`):
- **One person:** name, WhatsApp/mobile and/or email (at least one), message language, and a live preview in that language.
- **Many people:**
  - paste or CSV, up to 200;
  - validation statuses as the prototype shows: missing name, needs a number or email, number looks wrong, email looks wrong, already registered, open invitation already sent, duplicate row, ready;
  - "Send N invitations" runs as a background job.
- **Consent** (required, one choice per invitation or per batch):
  - **"Agreed to messages"**: the user's wording, covering registration, application status, the digital family ID, assistance notifications and distribution reminders. It grants those purposes on WhatsApp.
  - **"Asked for an invitation only"**: grants purpose `invitation` only.

  The panel shows the chosen wording. The record keeps the wording version and the staff member.
- **Blocked** with the prototype's message when the country's applications are off.
- **Email-only invitations** are allowed where the country allows family email and the attestation includes email.

**Link:** `https://<app>/apply/i#<token>` (§5.6). Valid for 30 days by default (country setting). One application per link.

**Statuses:** `sent` → `delivered` | `failed` → `opened` → `started` → `submitted`, or `expired` | `cancelled`. Each has the prototype's detail line: opened twice, reached step 3 of 4, application TP-GZ-…, not delivered: not a WhatsApp number, and so on.

**Actions:**
- **Copy link:** decrypts the stored token, while the invitation is valid.
- **Resend:**
  - new token and a fresh expiry;
  - the old link is invalidated at once and the history is kept;
  - **the draft carries over** to the new link when the recipient (phone or email) is unchanged.
- **Cancel:** with a reason.
- **View application:** once submitted.

**Expired, cancelled and invalid links** show one friendly page with the country's contact details. It never reveals anything else.

### 5.5 Messaging consent

**Model:** an append-only `messaging_consents` table of events.
- **Each event** names:
  - a person and a **contact point** (a phone number or an email);
  - a status, `granted` or `withdrawn`;
  - a **set of purposes:** `invitation`, `application_updates`, `digital_id`, `assistance_notifications`, `distribution_reminders`. The set is extensible: new purposes are new values;
  - a **set of channels** (`whatsapp`, `sms`, `email`);
  - a source: `legacy_consent`, `invitation_full`, `invitation_only`, `public_form`, `staff_intake`, `staff_recorded`, `import_evidence`, `stop_reply`, `start_reply` or `staff_withdrawal`;
  - the wording version, the staff member, `recorded_at`, `consented_on` (null when unknown, never invented), evidence, and `batch_id`.
- **Resolution** is per (person, contact point, channel, purpose): the latest event whose sets contain that tuple decides. So a new grant for one purpose never cancels another purpose's grant.
- A view, `current_messaging_consent`, exposes the resolved tuples for the sending checks and the profile.
- **Channels are independent.** WhatsApp consent never extends to SMS or email. The prototype's "Email always sent" is overridden by this rule (precedence 1).
- **Shared family numbers:**
  - Consent is per person on a number, so two adults sharing one phone each have their own state.
  - A household message goes to the household's chosen recipient adult. That is the head, or the adult whose contact the family marked as preferred.

**STOP and START:**
- **STOP on WhatsApp** (or SMS) writes `withdrawn` for that channel, all purposes, for **every person** on that number. Pending messages to that contact point and channel become `suppressed` at once.
- **START** writes `granted` only for the tuples that **that STOP** withdrew. It restores nothing else, and nothing withdrawn by staff or never granted.

**Withdrawal and re-consent** are recorded by staff from the profile (the reason is required, as in the prototype), or by STOP/START.

**Where consent comes from:**
- **New registrations:**
  - **Public form:** an **unchecked**, optional box with the user's wording, in Arabic and English, for WhatsApp. Separate boxes cover SMS and email (the prototype's "Also send me updates by email").
  - **Staff intake:** the same boxes, recorded as `staff_intake`.
  - **Invitations:** see §5.4.
  - **Declining** changes nothing about eligibility. The profile shows "No messaging consent", printing is offered, and consent can be recorded later.
  - Consent is asked once, at registration, and never again in ordinary use.
- **A new or changed phone number or email** is a new contact point, with no consent until it is recorded.

**Uses and checks:**
- **Operational only.** Purposes are operational; marketing and fundraising purposes don't exist in the model and can't be sent.
- **Rechecked** at first send, scheduled send, retry, fallback and manual resend (§5.3).

### 5.6 Tokens, links and recovery

**Kinds** (`digital_ids.kind`): `family` (printed card), `digital` (new; the phone card), `distribution`. Invitation tokens live in `invitations`.

**Tokens:**
- **Generation:** 32 random bytes in base64url with the existing `tp1.` prefix.
- **Storage:**
  - a SHA-256 hash for lookup, as today;
  - plus, for `digital` and invitation tokens only, a **KMS-encrypted copy** (`token_ciphertext`). It uses the existing ID-number envelope scheme with the context `token:<kind>:<id>`.
- **Decryption** happens only when composing a message or for an authorized "Copy link" or "Share link". That is the API and the worker, never the browser, a list or an export.
- **Printed card tokens stay hash-only.** They are only ever printed.

**URLs carry the token in the fragment:** `/id#<token>` and `/apply/i#<token>`.
- Browsers never send the fragment to a server, so it never appears in CloudFront logs, API logs, `Referer` headers or analytics.
- WhatsApp previews and link scanners fetch only the static page, which **has no token and changes nothing**.
- The page script reads the fragment and posts the token in a request body.
- Logging redacts request bodies on `/api/public/*`.

**Nothing on a GET changes state:**
- `opened` is recorded by a POST from the page script. It is informational, consumes nothing and triggers no message.
- Starting, saving and submitting need a person's action plus non-interactive Turnstile.
- Opening any link never sends a paid message.

**Rules per action:**

| Action | Effect |
|---|---|
| Resend digital ID | sends the existing valid link (decrypted) |
| Replace digital ID | revokes the `digital` token and issues and sends a new one; the printed card is unchanged |
| Reprint card, **ordinary** (worn or damaged) | new `family` token; the old printed token is revoked; the digital ID is unchanged |
| Reprint card, **security replacement** (lost or compromised) | the same, and staff may tick "also replace the digital ID" for a household-wide security action |
| Resend invitation | new token; the old one is invalidated |

**Revocation:**
- A revoked token stops working online at once.
- **Offline phones** learn of `digital` and `family` revocations through the 3c changes feed. Its queries become kind-aware: package and feed selection include `digital` with `family`.
- **Limitation:** a phone that is offline keeps scanning a revoked token until it next pulls changes. 3c already bounds this with the 24-hour out-of-date banner.

**Scanning accepts `digital` exactly like `family`.**
- A QR **identifies** a household; it never authorizes collection on its own. List membership, eligibility, already-collected checks and the confirm step apply as today.
- **Code to update:** `TOKEN_KINDS`, the scan typing, the phone package and changes-feed selections, and the Dart classifier and the shared scan vectors.

### 5.7 Public application form

**Link:** `/apply/<country>` (one per country; on/off with the paused message), and `/apply/i#<token>` for invitations.

**Steps** (`PublicForm.dc.html`):
1. About you.
2. Children and household members.
3. Household circumstances.
4. Review and consent.

The page shows a progress bar, field-level validation, large touch targets, Arabic RTL and English LTR, and a language switch.

**Fields:** the family-knowable subset of staff intake, validated by the shared schema in `public` mode. Each question is asked once. An invitation pre-fills the name and contact.

**Drafts:**
- **Saving:** stored on the server and saved automatically on each step and field blur. Kept 7 days.
- **Resuming:** an invitation draft resumes from the link itself. A public-link draft resumes from an HttpOnly cookie (`Secure`, `SameSite=Lax`, path `/api/public/drafts`) holding a random draft id. No account is needed.
- **An expired draft** shows "Your saved answers have expired. Please start again", with the link.
- **Connection loss** keeps what was saved, and the page shows saving state and retries.

**ID numbers** are sealed (KMS) by the API before any draft write, as staff drafts are.

**Protection:**
- non-interactive (managed or invisible) Turnstile on start and submit;
- CSRF: a double-submit token in a header, plus a strict `Origin` check;
- rate limits per IP and per draft;
- draft isolation: a draft is reachable only by its id plus its cookie, or by its invitation token.

**Submit:**
- **Idempotent:** a submit key per draft plus a row lock, so double taps and concurrent tabs make one application.
- It runs the **same intake service** as staff (sealing, family units, assessments, review items, medical), under the "Public application" system user. `intake_source` is `invitation` or `public_link`, and the status is `pending_review`.
- **Duplicates** go to the existing review; the applicant sees the same confirmation either way.
- **Confirmation page:** reference and next steps. An `application_received` message is queued if consented.

**Database access:** drafts and lookups run under `app_public` through `security definer` functions. The conversion to households runs in the API as the system user, on that one code path.

### 5.8 Digital family ID

**One `DigitalFamilyId` component,** configured per country: flag, colours, labels and which fields show (§5.10).

**Layout** (`DigitalID.dc.html`):
- **Header:** the bilingual title, and a language switch that works.
- **Navy card:** the logo, family ID, head's name in both scripts, country and household size.
- **QR:** at least 184 px on a white panel with a 4-module quiet zone, visible without scrolling at 360 px wide.
- **Bilingual scanning caption.**
- **Next distribution box,** shown only when the household is on the list (recipient status not `removed`), the distribution is `scheduled` and not cancelled or closed, and its date is today or later. Otherwise the box is hidden.
- **Details:** programs, covered members (first names only, configurable per country), and "beneficiary since".
- **"Save to phone".**

**Data:** all from the database through one `security definer` function that returns only these fields. No sample data.

**Access:** the link opens the card straight away.
- no login, OTP or Turnstile;
- rate limits only: per IP and per token;
- the same neutral page for any invalid token;
- `noindex`, `no-store`, `no-referrer`;
- the link is stable until it is replaced or revoked.

**"Save to phone":** draws a 1080 px-wide PNG in the browser. It holds the stable parts only (logo, family ID, names, country, QR), with no distribution details. "Add to home screen" instructions appear where the browser supports it.

**Photo:**
- Shown on the printed card when the household has an "ID card photo".
- On the public digital ID it is **off by default** and turned on per country. See the open decisions in the review response.

### 5.9 Printed card

- **Size and layout:** brought fully in line with `IDCard.dc.html` at 85.6 × 54 mm, front and back:
  - the original logo asset for navy backgrounds;
  - the photo where available, else the existing initial tile;
  - country variants from the same configuration;
  - a QR quiet zone of at least 4 modules, with contrast checked.
- **Reprint:** distinguishes ordinary and security replacement (§5.6).
- **Acceptance:** a printed test card is scanned by the web scanner and the phone app.

### 5.10 Country configuration (data, not code)

Per country, in the database:
- **Applications:** applications on/off and the paused message; invitation expiry (30); default form language.
- **Messaging:** quiet hours (21:00–07:00); fallback window (6 hours); family email allowed (Gaza and West Bank off, Egypt on, per spec); digital ID sent on approval (on).
- **Digital ID presentation:** flag, country label, accent colour, which display fields show (covered members, programs, photo).
- **Budget:** monthly budget, warning threshold, hourly cap.

The **global kill switch** and global budget sit in `messaging_config`.

### 5.11 Security and privacy summary

- **Secrets:** SSM only. Write-only fields, masks only, redaction in logs and errors, and a test that plants a recognisable secret and searches every output.
- **Tokens:** high entropy, carried in the fragment, hashed, and encrypted only where resend needs it; redacted everywhere; enumeration is defeated by rate limits, uniform responses and uniform timing.
- **Public pages:**
  - CSP (Turnstile allowed only on `/apply/*`), `no-store`, `noindex`, `no-referrer`;
  - CloudFront caches only hashed static assets;
  - no third-party analytics.
- **Turnstile:** verified on the server, non-interactive, and only on forms.
- **Drafts:** CSRF + Origin checks, cookie attributes, isolation, and ID numbers sealed.
- **Webhooks:** signature verified over the public URL. Bad signatures get 403 plus an alert line, without the payload.
- **Database roles:** `app_public` and `app_hooks` reach data only through definer functions. The worker gets recipient addresses only through a definer function.
- **Client IP for limits:** a CloudFront viewer-request function writes the viewer IP to `x-bms-client-ip`, overwriting any client value. The API trusts it because every request already passed the origin-secret guard.
- **Privacy notice:** names Twilio and Cloudflare Turnstile as processors (counsel to confirm).

### 5.12 Optional AWS WAF and monitoring

**Switches (CDK):**
- `enableWaf` (CloudFront ACL, per environment) and `enableCognitoWaf` (REGIONAL ACL on the user pool), both default `false`. While off, no WAF resource exists.
- `wafMode` = `count` | `block`.

**Rules:**
- AWS managed Common, Known Bad Inputs and IP Reputation.
- Rate rules: `/apply/*` and `/api/public/*` at 100 per 5 minutes per IP; `/api/*` at 2,000.
- **Exclusions:** `/hooks/twilio/*` skips the body rules but keeps the rate rule; `/api/field/*` skips `SizeRestrictions_BODY`.

**Alarms** (they work with WAF off):
- 5xx rate and p95 latency;
- public-form refusals (rate limits, Turnstile failures);
- repeated invalid-token requests;
- unusual sign-in failures (Cognito metrics);
- memory and OOM (existing);
- messaging volume and failure rate;
- daily messaging spend;
- the existing account budget.

**Runbook** (`docs/runbooks/waf.md`):
- **Activation triggers:**
  - sustained malicious traffic;
  - a large public registration campaign;
  - repeated abuse of public endpoints;
  - a compliance requirement.
- **Steps:** flag, then `cdk diff`, then `cdk deploy -e`; run in `count` for 48 hours, then `block`.
- **Rollback:** set the flag to `false` and deploy.
- **Costs:** in §8.

## 6. Database and migration approach

**General rules:**
- New migrations only, after `0050` (nothing already applied is edited).
- Each is reviewed for existing-data safety, and each has a written recovery note: forward fixes, since migrations are add-only.
- Changed CHECK constraints are dropped and recreated in one transaction, with the new values a superset of the old ones.

**Changes:**
- **Messaging setup:**
  - `messaging_config` and `messaging_config_history`;
  - `twilio_senders`, `twilio_templates`, `messaging_mappings`;
  - `messaging_type_settings` (on/off and timing per country and purpose);
  - `messaging_budget_months` and a price table.
- **Outbox:**
  - `outbox_messages`: the new columns (nullable for existing staff-email rows), new statuses as a superset, household checks and country RLS;
  - `outbox_callbacks (sid, status)`, unique.
- **Consent:**
  - `messaging_consents` (append-only: no update or delete grants) and the `current_messaging_consent` view;
  - `consent_migration_batches`.
- **Registration and tokens:**
  - `invitations` (hash, ciphertext, status, expiry, draft link, consent, history through `replaced_by`);
  - `public_drafts`;
  - `rate_counters`;
  - `digital_ids`: kind `digital` added, `token_ciphertext` (nullable), and the live-token index adapted (holder-aware, see §12.1).
- **Existing tables:**
  - `households.intake_source`: adds `invitation` and `public_link`;
  - `countries.settings`: new keys with defaults; existing rows are unchanged until edited.
- **Permissions** (shared list plus DB mirror):
  - `invitations`;
  - `messages`, which already exists, for the operational Messages page;
  - `messaging_settings` and `consent_migration` (locked to System Admin).
- **A non-login "Public application" system user** row.

**Existing data:** nothing is rewritten. `phone_numbers.opt_in` is no longer read; it stays for compatibility and is dropped in a later phase.

## 7. Legacy consent migration

**What it does:** grants WhatsApp consent for existing beneficiaries, inside the scope of their prior consent. It is a one-time operation, run by a System Admin, independent of imports.

**Inputs** (no Excel file needed):
- a **cutoff date** (default: the date the operation is created; it can be earlier, never later);
- **shared institutional evidence** attached to the batch: a description, a reference, and optionally an uploaded document (stored like other documents);
- the **scope:** channel WhatsApp; purposes `application_updates`, `digital_id`, `assistance_notifications` and `distribution_reminders`, each of which can be unticked if the evidence doesn't cover it;
- the **household statuses that count** as existing beneficiaries (default `active`, `active_imported`, `waiting_list`).

**Eligible:** persons in those households created on or before the cutoff, with a phone contact point recorded on or before the cutoff.

**Dry run** (writes nothing) shows:
- total existing beneficiaries;
- eligible;
- valid phone numbers (E.164 valid for the country);
- already consented for the scope;
- **withdrawn or opted out: never touched;**
- invalid or missing numbers;
- **shared numbers:**
  - within one household: granted per person;
  - across households: listed for exception review, not granted;
- records needing exception review:
  - a relative's or neighbour's number instead of their own (not granted; review);
  - an ambiguous match.

Each count has a downloadable list.

**Apply:**
- A System Admin authorizes one specific dry run (its id and hash) with a reason.
- If the data changed since the dry run, apply refuses and asks for a new dry run.
- It writes `granted` events with `source = legacy_consent`, the evidence and `batch_id`, `recorded_at` = now, and `consented_on` only where a known original date exists.
- Records that need review open "Consent follow-up" items.
- **Idempotent:** a tuple already granted by a `legacy_consent` event in any batch is skipped.
- Fully audited.
- **It only ever covers records up to its cutoff.** It is never a default for later registrations or imports, and an import never reruns it.

## 8. Costs (corrected in revision 3)

Revision 2 counted the KMS key twice: its "baseline" of $39–42 already included the key. The original baseline, before 4b, is **$38–41**. Nothing else in the baseline changed.

**Staging (when running):**

| Item | Cost |
|---|---|
| Baseline before 4b | ~$38–41 |
| Dedicated KMS key (counted once) | +$1.00 |
| New CloudWatch alarms (about 6, at $0.10 each beyond the account's 10 free alarms; the staging account uses about 4 today) | +$0.00–0.60 |
| Log metric filters (free; ingestion already paid) | $0 |
| CloudFront function for the client IP (first 2 million invocations a month free) | $0 |
| **Total** | **≈ $39–42.60** |

**Production (when built):**

| Item | Cost |
|---|---|
| Spec core subtotal (already includes about $3 for customer-managed KMS keys, logs and alarms) | ~$51–53 |
| One more KMS key | +$1.00 |
| Extra alarms | +$0.00–0.60 |
| **Total** | **≈ $52–54.60** |

- The spec's planned WAF ($8–10) is deferred and not included.
- **Before provisioning:** the alarms are created by the infrastructure task. Their count and cost are confirmed in that task's report before deploying, and nothing is deployed to production in 4b.
- **Not included:** Twilio messages (per message, capped by the budgets), SES email (cents), Turnstile (free).

**WAF if turned on** (per environment):
- app distribution: about $10–12/month (ACL $5, about 5 rules at $1, plus $0.60 per million requests);
- Cognito ACL: about $8–10/month more.

## 9. Testing and acceptance

The tests in revision 1 stay, extended to the review's list (§27 A–F). By area:

**A. Consent:**
- the dry run writes nothing; apply twice equals once; the cutoff is respected;
- withdrawn tuples are never granted by migration, import or rule;
- shared numbers within and across households;
- purposes and channels are independent; STOP/START restore only what that STOP withdrew;
- withdrawal suppresses queued messages; a changed number has no consent;
- imports keep consent and never overwrite a withdrawal.

**B. Registration:**
- invitation create, send, expire, cancel and resend (with the draft carried over);
- an interrupted form resumes; an expired draft shows its message;
- concurrent and double submits make one application;
- duplicates go to review without being revealed;
- the country pause works.

**C. Digital ID:**
- issued on approval in the same transaction as the message;
- direct access with no extra step;
- token entropy;
- recovery: resend sends the same link;
- replace and revoke;
- printed and digital are independent;
- `digital` scans on web and phone (shared vectors);
- revocations reach phones;
- the PNG download;
- both country presentations;
- the next distribution hidden when none qualifies;
- field visibility per country.

**D. Messaging:**
- validation per endpoint;
- partial-write and concurrent-save handling; activation by version; cache refresh on notify and by the 5-minute check;
- mapping flags;
- a worker crash at each step;
- duplicate, delayed, out-of-order and missing callbacks;
- unknown outcome → `awaiting_investigation`, never resent;
- the fallback window and its single row;
- quiet hours in the country's zone (daylight-saving change included);
- consent rechecked at every send point;
- concurrent budget reservations never overshoot;
- micro-dollar reconciliation counted once;
- kill switches.

**E. Security:**
- non-admins refused on settings and migration;
- cross-country access refused;
- bad webhook signatures;
- draft isolation, CSRF and Origin;
- invalid or revoked tokens give uniform answers;
- no secret or token in any log, audit row, error or export (planted-value test);
- `no-store` on public responses;
- a preview fetch (GET without JS) changes nothing;
- WAF off synthesizes no `AWS::WAFv2::*`.

**F. Experience:**
- Playwright at 320, 360, 390, 412 and 430 px in Arabic and English, with visual snapshots against the prototypes;
- long Arabic names and 12-member households;
- slow-3G and offline-then-online runs;
- a WhatsApp in-app browser check (manual, documented);
- a printed QR scan check (manual, documented).

**Done means:**
- the main journeys pass end-to-end on staging with the fake Twilio:
  - invite → apply → review → approve → digital ID → scan;
  - public link → apply → approve;
- **side-by-side screenshots** exist for each screen in §28 of the review.

## 10. Accepted limitations

- the shared EC2 role, with application-level write separation;
- WAF and Cognito WAF off;
- a fake Twilio on staging until approvals land;
- Twilio, Meta and country sender approvals are outside engineering;
- offline phones honour revocations only after their next pull (bounded by 3c's 24-hour rule).

## 11. Left to the builder

- Names beyond those given here.
- The exact rate-limit numbers within the stated bounds.
- The metric filter details.
- The PNG rendering method.
- The Twilio price-table seed values.
- Template wording (each country team signs off; Meta approves).
## 12. Revision 3: approved refinements (2026-12-17)

Approved by the user with the final decisions below. Where this section and §1–11 differ, **this section wins**.

### 12.1 Cardholders (spouse cards)

**Model:**
- `digital_ids` gains `holder_person_id` and `holder_role`: `head`, `spouse`, and later `representative`, which needs no further schema change.
- Existing family tokens are backfilled to the household head as `head`. They stay valid: the backfill only adds columns, and no token is revoked or reissued.
- **Uniqueness:** one live token per (household, kind, holder) for `family` and `digital`. This replaces "one live `digital` per household".
- **The country setting** "Issue a card and digital ID to both husband and wife when they live together" (off by default) allows a `spouse` holder. The holder must be an adult in the household.

**Independence and links:**
- Each holder's printed and digital tokens are issued, revoked and replaced independently.
- Each holder's digital link goes only to **that holder's own** contact point, with that holder's consent.
- A page shows only the household's shared card fields plus the holder's own name and photo, never the other holder's contact or private details.

**Collection and offline:**
- All holders reference **the same household entitlement**: the distribution recipient row is per household (or per unit), never per card.
- The existing already-collected checks (server unique collection per recipient, the phone's local queue check, and sync conflict handling) are unchanged, so a second card can't collect twice.
- The collector recorded is the **holder person** from the scanned token (or the person chosen on manual lookup).
- The phone package carries token hash, kind, holder and revoked state. The changes feed carries holder revocations.
- **Tests:**
  - two holders scan the same household: the second is "already collected";
  - one holder revoked, the other still scans;
  - adding a spouse leaves the head's card valid.

### 12.2 Country display controls
Per country, each can be turned on or off:
- photo (default **off** on the digital ID; always on for printed cards when available);
- covered members;
- program names;
- distribution dates;
- distribution locations;
- beneficiary since.

Authorized staff always see the photo in the app.

### 12.3 Fonts
- **Noto Naskh Arabic**, self-hosted, on beneficiary-facing surfaces: digital ID, printed card, public form, and family emails (falling back to Tahoma and Arial in email).
- **Staff screens keep IBM Plex Sans Arabic.**

### 12.4 Beneficiaries "By program"
- The existing Beneficiaries **program filter** already covers filtering by program.
- The separate "By program" view (`ProgramMembers.dc.html`) and Export CSV are documented for **Phase 5**, as is the Document types admin.

### 12.5 Legacy migration: shared numbers
- A number shared **within** one household is granted per person, as before.
- A number shared **across** households is **never** treated as a duplicate beneficiary. It goes to an **exception-resolution screen** (System Admin or Country Manager), where staff:
  - record the arrangement ("shared family phone", "neighbour's phone", …);
  - grant or decline per person, within the batch's evidence scope;
  - and nobody re-registers.
- **Grants are limited** to contact points existing at the cutoff and to the purposes the evidence covers.
- **Running it in production** needs your separate authorization after you review its dry run.

### 12.6 STOP and START on shared numbers
- **STOP** suppresses that number and channel at once, for everyone on it, including pending messages.
- **START, when the number belongs to exactly one person:** restores only that person's tuples that **this STOP** withdrew. These are excluded:
  - purposes never granted;
  - other channels;
  - anything staff withdrew;
  - anything withdrawn after the STOP.
- **START, when the number is shared:** restores nothing automatically. It opens a "Consent follow-up: START from a shared number" item, and staff choose whom it applies to (same exclusions).

### 12.7 Invitation consent before a person exists
- **The invitation holds the consent:** the authorization is stored on the invitation, in `invitation_consents`, with the contact point (`phone_numbers` or email), the scope (purposes and channels), source, wording version, staff member and `recorded_at`.
- **No household or person is created** to send an invitation.
- **On submit,** the authorization is copied to the person whose contact point matches the invitation, as consent events with the **original** `recorded_at`, staff, wording and scope, never widened, and a link to the invitation.
- **If no person** in the application has that contact point, nothing is copied and staff see "Invitation consent not matched".
- **An unticked optional box writes nothing.** It is "no new consent", not a withdrawal. A withdrawal is always an explicit event.
- **Batch invitations** carry a consent level **per row**: the batch choice is the default, and each row can change it. Each invitation records its own row's level.

### 12.8 Twilio delivery testing and correlation
**Three test levels:**
1. fake Twilio (automated, deterministic);
2. Twilio test credentials (for the operations they support);
3. a **controlled live test** with explicitly authorized test recipients, before any production activation. Its procedure goes in `docs/runbooks/messaging-live-test.md`, prepared but not run.

**Correlation:**
- A Twilio SID is tied to an outbox row only from:
  - the create response;
  - a **status callback**, which carries our `?o=<outbox id>` in the URL we set;
  - or a lookup that yields **exactly one** candidate created under our sender, our Content SID, the recipient and the claim window, with no other outbox row able to claim it.
- Anything ambiguous stays `awaiting_investigation`. **No automatic resend and no fallback** while the original outcome is unknown.
- **Distinct idempotency keys:**
  - manual resend: `manual:<original id>:<staff action id>`;
  - another channel: `channel:<original id>:<channel>`.

**Credential checks:** the **Auth Token is validated by an authenticated account fetch** (Account SID + Auth Token), which corrects §5.1's "can't be proven by API". Both credentials are checked without sending any message.
- A webhook-signature self-test signs a sample request with the candidate token and verifies it with the same code path.
- No live message is needed, and nothing is activated before validation.

### 12.9 Shared internet connections
**Rate limits combine** client IP, token, draft session, operation type, and an abuse score per IP.

**Limits:**

| What | Limit |
|---|---|
| Valid digital ID views | per token, 60 a minute; per IP, generous (600 a minute) |
| **Invalid** token attempts from one IP | 30 an hour, then slowed |
| Draft saves | per draft |
| Submits | per draft and per IP (generous) |

**Signals that raise the score:**
- many distinct invalid tokens;
- many new drafts from one IP within minutes;
- Turnstile failures.

A high score tightens limits only for that IP and that operation.

**Acceptance test:** 100 families behind one public IP can each open their digital ID and complete an application without being refused.

### 12.10 Drafts and connectivity
**Retention:** 7 days from the **last successful save**.
- **Expiry and the invitation:** a draft's expiry never invalidates a valid invitation. The same invitation link then starts a new draft, saying "Your earlier answers expired".
- **During connection loss:** saved data is kept. The page shows "Saving… / Saved / Not saved – will retry", and retries with backoff.
- **Nothing sensitive is stored on the device.** No form data goes in `localStorage` or `sessionStorage`; there is only an HttpOnly cookie with a random draft id. The invitation token stays in the fragment.
- Unsaved field values live in memory only.
- **Carry-over:** the draft follows a resent invitation for the same recipient.

### 12.11 Next distribution on the digital ID
Shown only while all of these hold:
- the distribution is `scheduled` (not cancelled or closed);
- its end time, in the country's time zone, has not passed;
- the household's recipient row exists and is `waiting`, so a household that is removed, collected, denied or absent sees nothing;
- the household is still eligible: its status is active, and for zakat-only distributions it is still eligible for zakat.

The page fetches this live on every load (no-store), so the information is never stale.
- The nearest qualifying distribution is shown first, and up to two more upcoming ones appear as a short list beneath it.
- The holder's own name and photo (if allowed) are shown.

### 12.12 Production safeguards (this phase)
Not authorized in 4b:
- real family messages;
- the production legacy migration;
- production messaging activation;
- DNS changes;
- WAF activation;
- new recurring costs;
- destructive production operations.

The kill switches ship **on** (sending paused). Development and staging use the fake Twilio and test data.
