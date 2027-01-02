# Third Pillar – Beneficiary Management System: Design

- **Date:** 2026-12-07
- **Status:** **Approved 2026-12-08.** Sections 1–9 were approved one by one. The "my call" items from the final review were approved as listed in §13.
- **Source mockup:** `Third Pillar – Beneficiary Management System-project/dc/` (pictures of the screens are in `png/` next to it). It contains 47 screens and `canvas.json`, and it is the visual reference for every screen. Where this document and the mockup disagree, **this document wins.**

---

## 1. Purpose, goals and phases

### Purpose
This is a case-management system for Third Pillar Charity's staff. Staff use it to register, assess and support aid families in Egypt, Gaza and the West Bank. It keeps an exact record of every piece of aid given and of zakat held in trust for families.

### Money scope (decided)
The system **records aid and is the source of truth for a held-zakat trust ledger and for partner budgets.** It checks each spend against those balances.
- It does **not** move money: there are no payouts through providers and no donation intake.
- Cash, bank transfers and mobile wallets happen outside the system and are recorded afterwards.

### Goals
- Every aid event and every held-zakat balance is correct and traceable to a person and a time. Nothing is ever silently changed.
- Zakat and wakalah rules are enforced by the system.
- Distributions work at sites with poor or no connectivity.
- Pages load fast for staff in the Middle East and the US.
- Running costs fit inside about **$1,000 a year of AWS nonprofit credits**.

### Non-goals
- Moving money.
- A donor portal.
- Accounting beyond the trust ledger: no general ledger and no payroll.

### Anti-goals (failure even if the system "works")
- Zakat paid to someone ineligible.
- A family collecting twice without anyone noticing.
- A balance that doesn't match its ledger entries.
- A beneficiary's private details visible outside their country's staff.
- Messages that reveal zakat status, ID numbers or amounts, or that reveal to an onlooker that a family receives aid (Gaza and the West Bank).

### Phases (built in order; each one is usable on its own)

| Phase | Scope |
|---|---|
| 1. Foundation | Sign-in with 2FA, users, roles per country, countries, programs, rates (entered by hand), audit log, staff emails through SES |
| 2. Families | Staff intake in Arabic and English, zakat assessment, wakalah, beneficiary list and profile, dependents, review queue (approve, waitlist, deny), **import tool for existing families** |
| 3. Money | Logging assistance, held-zakat ledger, distributions with QR scanning, manual marking, signatures and signed sheets, partner budgets, **issuing family tokens and printing QR cards; issuing and printing distribution tokens to hand out**. **The Flutter field app ships here.** |
| 4. Reach | Public and invitation intake links, WhatsApp, SMS and email, replies from families, **the public digital ID page and sending its link, and sending distribution tokens by WhatsApp or SMS**, automatic rates feed, dashboard and PDF exports, field intake in the app |
| 5. Extras | Intake form editor, tag and eligibility-rule builders, possible-same-home matching, outside-aid tracking |

### Importing existing families (Phase 2)
- An import tool for existing families from spreadsheets:
  - Column mapping.
  - A validation report.
  - Duplicate matching on normalized names, phone numbers and the ID HMAC.
  - A dry run before anything is committed.
- **Zakat status:** imported persons start as `needs_review` until they are assessed.
- **Source:** every imported row records its source file and row number (`import_batches`, `import_rows`).
- **Household status:** households imported as current beneficiaries start as **active (imported)**, with their existing program enrollments. Their zakat status is `needs_review` until they are assessed. Anyone else goes into the review queue.
- **Existing held-zakat balances and wakalahs are optional.** If records exist, Finance imports them as **opening-balance journals** (journal kind `opening_balance`), each with a source reference, and approves them. Each imported wakalah keeps its original date and scope. If none exist, nothing is imported. **The import never blocks Phase 3 from going live.**

### Open items carried from the mockup
- The Gaza and West Bank program catalogs, which the mockup marks "to be defined".
- The sharia reviewer's approval of the wakalah and zakat wording. The mockup marks it as draft v0.1. The wakalah wording is now edited and approved in the system (§7, added 2026-12-25); until the first approval v0.1 stays in use, marked as not yet approved.
- Invitation link expiry: 30 days by default, configurable per country. The mockup says 14 days in one place.
- The zakat settings values (nisab weights, threshold metal, Banu Hashim rule) have **no defaults**. The system can't go live until scholars set them (§7).

### Mockup contradictions, and how they were resolved
| Mockup | Resolution |
|---|---|
| Data model says "Supabase · EU region" | AWS `eu-central-1`, Frankfurt (§2; owner, 2026-12-31) |
| 22 tables. The ledger, partners, locations, tags, invitations and others are missing | Full model in §4 |
| Three tables for people (beneficiaries, household adults, dependents) | One `persons` table (§4) |
| Roles differ between the data model and the Users screen; no Finance role | §3 |
| USD versus local currency is unclear | §5 |
| Offline scanning conflicts with the database refusing duplicates | §6 |
| Email through Resend | Amazon SES (§7) |
| Zakat status set by a database trigger | Calculated by the server, stored as dated determinations (§4, §5) |

---

## 2. Architecture and AWS setup

```
 Staff browser ──► CloudFront ──► S3 (React web app, static)
       │                │
       │                ├──► /api/*   ──► EC2 t4g.small (public subnet)
       │                └──► /hooks/* ──►  ├─ API container (NestJS)
 Field app (Flutter, iOS/Android) ─────────┤  └─ worker container (pg-boss jobs, PDFs, images)
                                           │
                                           ├──► RDS PostgreSQL 16 t4g.micro (private subnet)
                                           ├──► S3 (documents, photos, signatures; private, via CloudFront signed URLs)
                                           └──► Twilio · SES · Open Exchange Rates (outbound)
 Cognito ◄── sign-in (Google, Microsoft, email + TOTP)
```

- **Region:** `eu-central-1` (Frankfurt) for staging and production, with the second backup copy in `eu-west-1` (Ireland). Owner, 2026-12-31: the US region is no longer required. Until staging is rebuilt (`docs/runbooks/move-staging-to-europe.md`) it still runs in `us-east-1`. AWS keeps CloudFront's certificates, firewall and metrics in `us-east-1`; they hold no family data.
- **Latency from the Middle East** is handled by cutting round trips:
  - Each screen loads its data in one API call (screen-level endpoints).
  - Reference data is cached on the device and refreshed only when it changes (ETags).
  - Records are prefetched on hover or focus in lists.
  - Simple non-financial actions update the screen immediately and send in the background. **Money actions always wait for the server.**
  - CI checks the number of API calls per screen, with a limit of two.
- **CloudFront** serves static files and terminates connections at edges near users.
- **No way around CloudFront (before Phase 1 goes live):**
  - The EC2 security group allows inbound HTTPS **only from the AWS-managed CloudFront origin-facing prefix list**. No other inbound traffic is open.
  - CloudFront adds a secret header to every origin request, and the API rejects any request without it. The secret is stored in Parameter Store and rotated.
  - CloudFront connects to the server over HTTPS.
- **Server memory.** The t4g.small has 2 GB, which has to hold two API containers during a deploy, the worker, Chromium and `sharp`. *My call:* keep the t4g.small and add:
  - 2 GB of swap.
  - A memory limit per container in Docker Compose.
  - PDF jobs run one at a time.

  **Upgrade trigger (memory):** move to a t4g.medium (+~$12 a month) if memory goes above 80% or the out-of-memory killer fires.
- **No NAT gateway, no load balancer, no SQS, no EventBridge.** Every background and scheduled job runs in **pg-boss** inside PostgreSQL.

### Codebase
- **TypeScript monorepo:**
  - `api` (NestJS)
  - `worker` (pg-boss consumers, cron schedules, PDF, image resizing)
  - `web` (React with Vite, TanStack Query, i18next)
  - `shared`: the `Money` type, Zod schemas, form validation and translation keys
- **Data access:** Kysely (typed SQL) with explicit transactions. Migrations are SQL files kept in the repo and run under a separate migration role.
- **API spec:** the API publishes **OpenAPI**. The Dart client for the Flutter app is generated from it.
- **Flutter app:** a separate project, which may live in the same repo. It uses `drift` with SQLCipher for local data and `mobile_scanner` for QR codes.

### Messaging, public pages and tokens (architecture notes added by Phase 4b)
Detail: `2026-12-17-phase-4b-design.md` (revision 3; §12 wins) and the delivery report `2026-12-17-phase-4b-delivery.md`.
- **Messaging.**
  - Every family message is one `outbox_messages` row. The API writes it in the same transaction as the event that causes it (an approval, an application, an invitation); the worker sends it. Nothing sends from a request.
  - Consent is checked per person, contact point, channel and purpose when the row is queued and again at every send point. Quiet hours, caps and budget reservations come next. Channel order is WhatsApp, then SMS, then email, each only where configured and consented.
  - An unknown outcome is `awaiting_investigation` and is never resent or sent on another channel automatically. The SMS fallback is one row with a fallback key.
  - Twilio status and inbound webhooks (`/hooks/twilio/*`) are verified by signature and never change state on a bad one. STOP and START run through SECURITY DEFINER functions across countries. A START on a shared number opens a consent follow-up item and restores nothing.
  - A STOP on a number with nobody on it yet (an invitation number) is recorded on the number itself (migration 0068: a withdrawal with no person); the send job, the invitation screens and the consent copy all honour it, and a START lifts it. An invitation never overrides a STOP.
  - Every family email has an unsubscribe link (owner, 2027-01-02; migration 0127): its page asks for one press, and the mail program's own button works without the page. It stops email to that address at once for everyone who has it, emails that wait and later invitations too, until somebody on it agrees to email again. Opening the link stops nothing, because mail scanners open links. Only a hash of a stopped address is kept in `email_stops`; it stays after a family's data is deleted.
  - Someone who replies or phones instead: the office manager records it within 2 working days. Staff with `records_edit` press "Stop emails" under the address on the family's page and write the reason. It withdraws every kind of message on that address for that person, including the approval email to an address given on the application.
  - Two rows for one number, channel and template cannot both go out: claims are serialized per number by a transaction lock, and a row yields to an earlier row still in flight (R8).
  - Credentials live in SSM under a dedicated KMS key and are activated by explicit version numbers held in `messaging_config`, with history and rollback. The global kill switch ships on.
  - A link in an outbox row is stored as a reference to its token; the worker opens the encrypted copy at send time, so no plaintext link or token is kept in `outbox_messages`.
- **Public pages.** `/apply` and `/id` are separate small bundles (their own entry points, no staff code, no third-party requests), served with `no-store`, `noindex` and a strict CSP. Their API routes (`/api/public/*`) run as a database role that can only call SECURITY DEFINER functions. The client IP reaches the API as `x-bms-client-ip` set by CloudFront. Rate counters store HMAC keys, never an IP or token. The application form uses drafts (server side, 7 days), a CSRF value and an Origin check, and Cloudflare Turnstile on submit, which fails closed outside test and development.
- **Definer functions: two scope notes.** (1) `owner_read_portrait` (0061) lets every `app_owner` definer function read the portrait rows of every country; `public_digital_id_at` filters by country itself, so a later definer function must not rely on the policy for country scoping. (2) `consent_migration_plan` (0066) looks up resolved exceptions and the count of households on a phone without the batch's country: a number shared with another country's household is classed `shared_across_households` (the safe direction), and a resolved exception of another country can make a person `exception_resolved`, which never grants consent.
- **Tokens.** One `digital_ids` table holds `family` (printed card), `digital` (the family's digital ID) and `distribution` tokens, each with a holder person (head or spouse). Printed and digital tokens are independent: reissuing one does not revoke the other. Scans on the web and in the field app share the same test vectors and show the holder; a revoked token answers "revoked" with no household details. Tokens are stored as hashes plus an encrypted copy that supports staff resend and copy, and each reveal is audited.
- **Cost and operations.** Six new alarms and one KMS key per environment; AWS WAF is built as code and off by default.

### Running it
- **Containers:** Docker Compose on EC2. Access is through SSM Session Manager only, and port 22 is closed. OS security patches are automatic (SSM Patch Manager). The Docker socket is never mounted into a container.
- **Deploys:**
  - GitHub Actions builds images and pushes them to ECR, which scans them on push. Then an SSM command pulls and restarts them. During a deploy two API containers may run briefly.
  - The web app deploys to S3, then the CloudFront cache is cleared.
- **Infrastructure:** defined in **AWS CDK** (TypeScript), so the whole environment can be rebuilt from code.
- **Environments:**
  - **Production:** always on.
  - **Staging:** a smaller copy, started only when needed (about $10–15 a month while on). It can be dropped if credits run short.

### Backups and recovery
- **Database:** RDS automated backups with point-in-time recovery, kept 14 days. A weekly snapshot copy goes to `eu-west-1`.
- **Backups an admin can't delete:** copies go to an **AWS Backup vault with Vault Lock**, preferably in a second AWS account under AWS Organizations.
- **Files and server:** S3 versioning is on, and an AMI is rebuilt each release.
- **Target:** under 1 hour of downtime and at most 5 minutes of lost data. **The user accepted a one-hour restore.**
- **Restore drill:** every quarter, on staging.

### Monitoring and cost
- **Monitoring:** CloudWatch logs and a health-check alarm. AWS Budgets alerts at 50%, 80% and 100% of the monthly credit.
- **Monthly cost per service** (estimated for us-east-1, on-demand; not yet recalculated for Frankfurt):

  | Service | $/month |
  |---|---|
  | EC2 t4g.small + 30 GB gp3 + public IPv4 | ~18 |
  | RDS t4g.micro Single-AZ + 20 GB + backups | ~15 |
  | S3 + CloudFront + ECR | ~4 |
  | KMS (customer-managed keys) + requests | ~3 |
  | CloudWatch logs and alarms | ~3 |
  | Backup copies (second account, `eu-west-1`) | ~3 |
  | GuardDuty Malware Protection for S3 (**required**) | ~1–2 |
  | GuardDuty threat detection (optional) | ~3–4 |
  | Cognito, SES, Parameter Store | ~1 |
  | **Core subtotal** | **~51–53** |
  | WAF (from Phase 4) | ~8–10 |
  | Staging (when on) | ~10–15 |
  | **All-in ceiling** | **~70–78**, against about $83 of credits |

  - **This is close to the ceiling.** Staging stays off by default, and **GuardDuty threat detection** is the first item to drop if costs are tight. Malware Protection for S3 is never dropped: uploads must be scanned before staff open them.
  - Upgrading to a t4g.medium would put the all-in figure at about $90, over the credit.
- **Billed outside AWS:** Twilio (§7) and Open Exchange Rates.

### Upgrade path when funding grows
1. A load balancer and a second instance.
2. Fargate.
3. Multi-AZ RDS (about +$15 a month), then Aurora.

None of these steps needs code changes.

---

## 3. Roles and permissions

### How access is decided
Each action must pass all three checks:
1. **Country:** the user holds a role in the record's country.
2. **Permission:** that role, with any per-person changes, includes the permission the action needs.
3. **Hard limits:** rules no role can override, such as no held-zakat spend without an active wakalah.

**Tables:**
- `user_country_roles (user_id, country_id, role)`: a user can be a Case Worker in Gaza and View Only in Egypt.
- `user_permission_overrides (user_id, country_id, permission, effect: grant|revoke)`

### Roles
| Role | Purpose |
|---|---|
| System Admin | Global: all countries and all settings. Creates users and grants roles. |
| Country Manager | Runs their countries. Approves, waitlists or denies applications. Approves overrides, reversals and resolutions. Manages distributions, locations and messages. Exports reports and reads the audit log. Sees programs read-only. *(Amended 2026-12-22: `programs_view` by default, as for a Case Worker; a System Admin can add `programs` per person.)* |
| Finance *(new)* | Enters and confirms rates. Records held-zakat receipts and spends. Pays out balances when a wakalah is revoked. Runs ledger statements. Clears the `pending_rate` flag. |
| Case Worker | Intake, family records, case notes, zakat assessments, logging assistance, and creating and running distributions. |
| Intake Only | Intake forms and invitations. Sees only the invitations they sent. |
| View Only | Read-only access to the dashboard, beneficiaries and records. Medical details only if granted. |
| Sharia Reviewer *(new)* | Only the **zakat settings** permission, plus read access to zakat assessments and determinations and to the person fields an assessment needs (name, age, relationships, lineage answers). Decides the `needs_review` assessments assigned to them (`assessment_reviews`). No access to other records, money or settings. |

### Permissions
- **From the mockup (17):** dashboard, intake, beneficiaries, records, medical, distributions, locations, messages, zakat assessment, export, audit, form editor, country settings, programs, tags, document types, zakat settings.
- **Added (5):** approve applications, approve overrides and corrections, rates, ledger record and spend, ledger payout and revoke.

### Locked permissions (no per-person override can grant them outside these roles)
- **Document types, country settings and users:** System Admin only. *(Amended 2026-12-22: programs are no longer locked; see "Per-person permissions".)*
- **Zakat settings:** a separate locked permission, held by System Admin and **Sharia Reviewer** only.
- **Rates and ledger** (receipt, payout, reversal, opening balances): **Finance only**. System Admin does not hold them. *(Added 2027-01-02: a System Admin sees the exchange rate on the Countries page, read-only; entering and confirming rates stays with Finance.)*
- **Held-zakat spends at a distribution** are the exception. They are posted by the money service on the **distribution's authority**: a Case Worker assigned to that distribution can trigger the spend journal only through a collection, never directly.
- **Approve applications, overrides and corrections:** Country Manager and System Admin.
- **Medical:** off by default for every role, and granted per person.

### Per-person permissions (added 2026-12-22)
- **A role gives defaults.** A System Admin can tick or untick any permission for one person, per country, on Users → Edit user, except the locked ones above. Someone who differs from their role shows as "customised", with "Reset to role defaults".
- **View and edit are separate** for programs, distributions and records. Edit includes view; taking view away takes edit away too. The codes are `programs_view`/`programs`, `distributions_view`/`distributions` and `records`/`records_edit`.
- **Two roles have a ceiling.** View Only: dashboard, beneficiaries, records, medical, export. Intake Only: dashboard, intake, invitations.
- **Programs are global.** Someone given `programs` in one country edits program rules for every country. They can offer or copy a program, or set its amounts and dates, only where they hold the permission. The one-off setting is shared, so changing it needs the permission in every country.
- **Nobody changes their own permissions;** another System Admin must. Two active System Admins who can manage users must remain.
- **A System Admin counts in every country.** For them, users, document types, zakat settings, messaging settings and the consent migration are one answer for the whole organisation: unticked in one country means unticked in all.
- **An old form cannot undo a newer change.** If the person's access changed after the form was opened, saving is refused, and the form shows what they have now.
- **Combined duties are warned about, not blocked.** Intake + log assistance + approve, or edit distributions + approve, needs a confirmation, and the confirmation is logged.
- **Every change is logged:** who, whom, which permission, country, old and new value.
- **The server decides** every request from the person's actual permissions, in the API and in `app.staff_has_permission`.

### Separation of duties
- A Case Worker can't approve their own intake.
- **A reversal can't be approved by the person who created the original entry.**
- A distribution override made at the table creates an exception for the Country Manager.
- Full two-person approval (maker-checker) is deferred.

### Enforcement
- **API:** every endpoint declares its permission and checks role and country.
- **Callers without a staff session** each use their own **database role**, limited to specific `SECURITY DEFINER` functions. None of them has a blanket `BYPASSRLS`.

  | Caller | Database role |
  |---|---|
  | Worker and pg-boss | `app_worker` |
  | Twilio webhooks | `app_hooks` |
  | Public digital ID page and anonymous intake | `app_public` |

- **Hub syncs** carrying other staff's events are checked against each event's own distribution-scoped token (§6) and that staff member's country.
- **Database:** PostgreSQL RLS filters every table by the session's country list, using policies written as `country_id = ANY ((SELECT app.staff_country_ids()))` so the list is computed once per query (§8). **Reference tables with global rows** (`rates`, `zakat_settings_versions`) also allow `country_id IS NULL` for reading.
- **Logging:** every grant, revoke and override is written to the audit log.

### Sessions
- **Sign-in:** Cognito with required TOTP. Only invited email addresses can sign in.
  - *Decision 2026-12-14 (user): TOTP is optional for every role, off until each person turns it on under "Two-step sign-in". People who had already enrolled keep it until they turn it off. The line above is the original design.*
- **Web:** idle timeout after 30 minutes.
- **Field app:** after an online sign-in, it works offline **until the distribution ends, for up to 72 hours**.
- **Deactivation:** sessions end within 5 minutes of a user being deactivated.
- **Reactivation:** only a System Admin (owner's decision, 2026-12-24). The person gets back the roles and permissions they still had, listed before the admin confirms. Ended sessions stay ended, and revoked or wiped phones stay blocked.
- **Registering staff** (owner's decision, 2026-12-24): the permission "Register staff" belongs to no role. A System Admin can give it to a Country Manager for their country.
  - **Can:** invite Case Workers, Intake only and View only by email; take permissions away from those people; deactivate them.
  - **Cannot:** create an account directly with a temporary password, which they would know (only a System Admin can); act in other countries, or on anyone with another role or who also works in another country; give permissions; reactivate; reset a password or two-step.
  - System Admins are notified of every account made this way. The API and the database both refuse everything else, except that the database cannot tell an invitation from a direct creation: only the API refuses the second.

---

## 4. Data model

PostgreSQL 16. Every table has a UUID `id`, `created_at` and `created_by`. Every table holding beneficiary data has a `country_id`, which RLS filters on. Times are stored as `timestamptz` in UTC.

### People and households
- `households`:
  - `ref_code` (TP-GZ-00418). The family ID lives here and stays the same when the head changes.
  - Country, status, intake source, preferred language and channel, case worker, and a "collected twice" mark.
  - **Case worker** says who follows the family up; empty means nobody. A Country Manager or System Admin changes it, for one family or several (owner's decision, 2026-12-24). It never limits who in the office sees the family, and never affects who may approve it.
- `persons`: everyone in a household (head, adults, dependents), with `role_in_household`.
  - Holds `name_ar`, `name_en`, a generated normalized search column (§8), date of birth, gender, and photo.
  - Full national ID or passport number, **encrypted in the application**, plus `id_last4` and `id_hmac` (§9).
  - Aid, documents, zakat and medical records all reference `person_id`.
- `person_relations`: father, mother and guardian links, including deceased or absent fathers (needed for the orphan and Sayyid rules).
- `household_links`: linked households, with a reason.
- `home_match_reviews` (Phase 5).
- `phone_numbers`: the number in E.164, **unique**, with opt-in status and STOP/START history.
- `person_contacts`: `person_id`, `phone_number_id` or email, role (own phone, a relative's, a neighbour's) and consent records. A number linked to more than one household is a **shared number**.
- `case_notes`

### Assessment and consent
- `zakat_settings_versions`:
  - `country_id` is nullable, meaning global.
  - Holds the nisab weights, the threshold metal, the price source and the Banu Hashim rule.
  - Each change is a new version.
- `zakat_assessments`: never edited. Each stores the rate ids, the settings version and the nisab value it used.
- `zakat_eligibility_determinations`:
  - Columns: person, status, reason, `valid_from`, `valid_to`, `assessment_id`, rate ids, settings version.
  - The open row is the current status. Past eligibility can be proven for any date.
- `assessment_reviews`: assessment, `assigned_to`, decision, reason, and when it was decided.
- `wakalah_wordings` (added 2026-12-25): the versions of the wakalah text in English and Arabic, with who wrote it, who approved it, when and on what reference. One draft at most. A version that is or was in use never changes and is never deleted.
- `wakalah_authorizations`: per person, with wording version, signer, witness, validity dates and revocation.
  - **Scope** is an enumerated set of uses (from the mockup's wakalah form scopes), and each use maps to allowed event types and methods (`wakalah_scope_uses`). The hard check compares the event's type and method against this mapping.
- `medical_needs` and `medical_records`: kept apart for restricted access.
- `outside_aid_entries` (Phase 5). From the registration form it also keeps how often the aid came and the person it was for.

### Programs
- `programs`, `program_countries`, `enrollments`
- **Program matches of approved families (added 2026-12-22):**
  - A nightly job checks every approved family against the program rules (`program_suggestions`). What a family matches the first time it is checked is recorded without opening a review item. A program it newly matches later opens a "Program suggestion" in Needs review.
  - Every current match, the quiet first ones too, shows in two places: on the family's yearly outside aid review, and in the **program backlog**, one list per country, opened from More → Program matches. The backlog links to Program fit, adds to no count and notifies nobody.
  - **A program is never suggested to a family that is enrolled in it, on its waiting list, or was told "Not now" for it.** A match denied in Needs review comes back only when the family's facts change.
  - On an approved family's Program fit, staff with `intake` answer a match: "Confirm" opens a Program suggestion for an approver, who is never the person who registered the family; "Not now" needs a reason and can be taken back there.
  - Programs whose rules use medical answers are included *(amended 2026-12-31; they were left out before)*. Only staff with `medical` in that country see such a suggestion, because it says something about the family's health; the database hides it from everyone else. Rules on tags are visible to staff, as tags are. Programs without rules are left out, because every family would match.
  - **An approved family:** staff put forward on Program fit what the nightly check matched, and a program without rules that families are enrolled in (Student Sponsorship, Family Sponsorship). An approver decides in Needs review. A denied program without rules can be put forward again, because no nightly check would bring it back.
  - **Limit:** a program with medical rules when the reader has no `medical`, or a one-time program without rules, shows on Program fit but cannot be answered there; the page says why. A one-time program takes families directly on its distribution.
- **Egypt programs (added 2026-12-31):** the 19 programs of the Egypt Programs Specification of 2026-12-30 are loaded by migration 0123.
  - **Status:** Draft, Active or Archived. Only an active program can be used.
  - **Amounts** are set in USD and paid in EGP at the latest rate Finance confirmed, rounded to a whole pound. Without a confirmed rate, a scheduled distribution is not created and staff are told why.
  - **Cash per family:** one family can have its own cash amount, until the distribution is scheduled. After that, staff remove the family and add it again.
  - **Partner share** on a distribution: by amount or by number of families. Third Pillar covers the rest.
  - **Child programs** follow each child's own zakat status.
  - **Who is put forward (2027-01-02):** the children under 18 tagged Orphan, or, for a student program, any living member of the family, of any age. A child who turns 18 is no longer paid and frees the place; a student is not affected by age.
  - **End of a place (2027-01-02):** someone with `approve_applications`, who did not register the family, can end its place in a program from By program, and enrol it again later. The history keeps both. The family gets no message, and the program is suggested to it again only when its facts change.
  - **Names shown outside:** a program has a neutral public name for the family's messages, digital ID and printed sheets when its own name says something private.
  - **"Would you rent?"** is a question of the registration form (yes, no or not sure), asked of displaced families and optional; staff can change the answer on the family page. Rent support is suggested to families that rent, or are displaced and would rent.
- `program_rules`, `tags`, `person_tags` (Phase 5; until then staff add families by hand)

### Money (§5)
- `currencies` (code, number of minor digits)
- `rates` (date, currency, `country_id`, `usd_per_unit numeric(20,10)`, source, status proposed or confirmed). It allows:
  - `UNIQUE NULLS NOT DISTINCT (date, currency, country_id)`
  - `CHECK (country_id IS NULL OR currency IN ('XAU','XAG'))`
- `assistance_events`, `event_resolutions`
- `ledger_accounts`, `ledger_journals`, `ledger_entries`
- `partners`, `partner_documents`, `distribution_funding`
- `idempotency_keys`

### Distributions (§6)
- `locations`, `distributions`, `distribution_stations`
- `distribution_recipients`: status and `station_id`
- `collection_events`: the primary key is the UUID created on the device, plus the station and the device
- `scan_log`: blocked attempts, kept apart from collections
- `signed_sheets`
- `devices`: role (normal or hub), revoked, app version, last contact

### Identity and intake
- `digital_ids`: tokens belong to the **household**, not the person. **Only a hash of each token** is stored, on the server and on phones. The plaintext token exists only when it is issued. There are two kinds (`kind`):
  - **family:** the permanent family ID on the printed card. Reprinting issues a new family token and revokes only the old family token.
  - **distribution:** issued for one household in one distribution (`distribution_id`), valid only for that distribution, and expiring when it closes. Issuing it never affects the family token.
- `intake_submissions`, `invitations`
- **Who a person is, at registration by staff** (web form and phone app, children too): the name in Arabic and in English, each in four required parts (first, father, grandfather, family), and an ID number.
  - Someone without an ID number is registered with the reason. The family is then marked as missing the ID document, for follow-up.
  - The full name is built from the parts, and every export, printed sheet, card and message shows that one full name; the parts are kept in `persons.details.nameParts`. Names registered before this are not divided.
  - The public application asks for the four parts in the family's own language, and its ID number stays a form setting. Staff add the rest at review.
- `form_versions`: per country. Each submission stores its version.
- `document_types`, `documents`: S3 key, type, person and SHA-256 hash

### Staff and settings
- `users`, `user_country_roles`, `user_permission_overrides`
- `countries`: currency, phone code, time zone and settings. Settings include hub required, supervisor PIN required, family email on or off, message kill switch and message budget.
  - *(Amended 2027-01-02, from the country settings mockup.)* A System Admin **adds a country** on the Countries page, and sets its currency and phone code there. **The currency is fixed** once the country has registrations, distributions or program amounts.
  - **New registrations by staff** can be turned off, apart from the family link. Registrations already started, and those a phone sends later, are still accepted.
  - **On the form:** "Did this person come from Gaza?" (starts on in Egypt only) and the "displaced, shelter or tent" housing answer (starts on everywhere) are settings. The family link opens in **the country's form language** (starts as Arabic).
  - **Aid in US dollars** can be turned off for new assistance and new distributions. Existing ones, program amounts and aid recorded on phones stay as they are.
  - **A program can be taken out of a country** while no family is active or waiting in it there, no distribution is open and its schedule is off.

### Messages
- `message_templates`: Twilio Content SID, variable names, a read-only copy of the wording, urgent flag, and segment count.
- `email_wordings` (added 2027-01-02): the changed versions of the family emails' words, in English and Arabic, with who saved and who approved them. One draft at most per email. Version 1 is the approved document of 2026-12-30 and stays in the code. A version that is or was in use never changes and is never deleted.
- `email_templates` (added 2027-01-02): emails a System Admin makes beside the seven automatic ones: a name only staff see, and whether staff still see it in their list; never deleted. Its words are `email_wordings` rows (purpose `custom`, with the template's id), so it has a draft, versions and no original; it cannot be sent before a version is in use. Staff who may answer a family send it by hand from the family's page, to one person who agreed to `assistance_notifications` by email; there is no sending to many families. The outbox row has template `custom_email` and no purpose; consent, the pauses, quiet hours and the stop link apply as to every family email.
- `outbox_messages`: **one row per message for its whole lifecycle**, holding the idempotency key, status (queued, sending, sent, delivered, read, failed), Twilio id and cost.
- `inbound_messages`

### Audit
- `audit_log`: add-only (§9).
- Supporting tables: counts and daily summary tables for lists and the dashboard (§8).

### Size
About 5,000 people and a few hundred thousand events over several years. A t4g.micro database handles this with the right indexes.

---

## 5. Money, ledger and accuracy rules

### Storing money
- Amounts are `amount_minor bigint` plus `currency char(3)`, never floats.
- `currencies` holds the number of decimals: **JOD has 3**, while ILS, EGP and USD have 2.
- **Code:** one `Money` type in `shared` prevents mixing currencies. The API and the offline store send amounts as **strings**.
- **Metals:** gold and silver aren't money. They're stored only as USD-per-gram prices (XAU, XAG), for the nisab.

### Rates
- **Entry:** Finance only. A country's own metal price needs the rates permission in that country; a rate for all countries can be entered and confirmed by Finance of any country. From Phase 4, an automatic feed proposes rates and Finance confirms them.
- **On demand (added 2027-01-01):** Finance can also get the day's prices at any time with a button. They are saved as proposed, next to the rate in use; nothing uses them before Finance confirms.
- **Open distributions (added 2027-01-01):** confirming a currency rate that changes the value used by an open distribution (scheduled, its date has come) is refused until Finance agrees to the distributions named. The database enforces it, and the agreement is in the audit log. Saved collections keep their rate. Metal prices never value a collection.
- **Storage:** one row per date and currency (and per country, for local metal prices).
- **Never edited once used.** A correction is a new row.
- **Which rate an event uses:** the latest confirmed rate on or before its date, stored by id and by value. Local metal prices follow the same rule.
- **Stale rate:** a rate more than 3 days old shows a warning and alerts Finance. Saving isn't blocked.
- **No rate at all:**
  - Finance can enter it on the same screen.
  - Anyone else's event is saved with the `pending_rate` flag, and no USD value yet.
- **Rounding:** the USD equivalent is rounded half-to-even to whole cents when first calculated. Reports add up the stored values.

### Zakat assessment (from the mockup's `ZakatAssessment` and `Intake` screens)
- **Assessed per person,** never pooled across the household. Each adult and each child with their own wealth is assessed separately.
- **Answers collected:**
  - Muslim (yes, no or unsure).
  - Banu Hashim / Sayyid (yes, no or unsure).
  - Monthly income.
  - Cash on hand and in the bank.
  - Gold value, silver value and other wealth (excluding basic needs).
  - Money owed to them.
  - Debts.
- **Calculation:** net wealth = assets beyond basic needs + money owed to them − debts. It's compared with the nisab of the current settings version.
- **Outcomes:**

  | Outcome | When |
  |---|---|
  | `eligible` | None of the reasons below apply |
  | `not_eligible_nisab` | Net wealth at or above nisab |
  | `not_eligible_banu_hashim` | Banu Hashim, unless the settings allow it |
  | `not_eligible_non_muslim` | Not Muslim |
  | `needs_review` | Any "unsure" answer, or a missing required value. Treated as not eligible until a reviewer decides |
- **Children** (changed 2026-12-31 to follow the form sent to the scholar, replacing "follow the caretaker"):
  - A child follows the father they live with, else the mother they live with. A stepfather is never followed.
  - A child with a caretaker, related or not, has their own status, from their own wealth.
  - Own wealth above nisab, or a Sayyid father, comes before all of this.
  - Sayyid status passes through the father only. The child of a Sayyid mother follows her wealth, not her lineage.
  - A child of somebody else in a parents' home needs their own father's Sayyid answer. Without it the result is `needs_review`; the applicant's answer is never used.
  - **Open question for the scholar:** whether a child cared for by the paternal grandfather follows him.
  - **This is a sharia ruling taken from the mockup, not a technical choice.** The scholars confirm it before go-live (§12). It's implemented as a configurable rule set tied to the zakat settings version, not hard-coded.
- **Not recorded in the MVP:** the asnaf categories (fakir, miskin and so on). *Builder's call, which the scholars can extend later with a new column.*

### Validity and recalculation of eligibility
- **Reassessment:** each determination's `valid_to` is set from the **reassessment interval** in the zakat settings (the mockup offers ad hoc, 6, 12 or 24 months). **The reassessment interval is a required zakat setting with no default**, set by the scholars like the nisab values. An expired determination counts as `needs_review`.
- **Recalculation never edits an assessment.** When metal prices are confirmed each day, or when a settings version changes, the system recalculates from each person's **stored answers**. It writes **new determinations** with the new rate ids and `settings_version`, but only where the outcome changes. Otherwise it records that the check ran, as in the mockup's audit row "Daily gold rate updated → 2 statuses rechecked". **This daily recheck is kept as in the mockup; the design relies on it.** When a daily price change flips a person's zakat status, **the household's assigned case worker is notified** in the app. A staff email may also be sent, but it **never contains beneficiary names or zakat status**: it only says there are status changes to review and links to the app, where the details are shown.
- **Status plus flags:** an event's `status` is only `recorded` or `reversed`. Anything needing attention is a separate boolean **flag** (`pending_rate`, `needs_review`, `duplicate`), because one event can be pending a rate and also need review. A zakat *assessment* outcome of `needs_review` is a different thing: a determination, not an event flag.

### Fund and in-kind aid
- **Funding source:** events and distributions carry a `funding_source` that is either `pool` (general zakat or sadaqah) or `held_trust` (spent from the family's held-zakat balance). Only `held_trust` events post ledger journals and need a covering wakalah. **`held_trust` events are excluded from partner allocation**, so one handover is never counted against both a family's trust balance and a partner's budget.
- **The distribution sets the fund rule** (Zakat & Sadaqah, Zakat only, or Sadaqah only, as in the mockup). The fund for each family is **decided when the collection is recorded**, from the family's eligibility on the distribution date:
  - **Zakat & Sadaqah:** eligible families get zakat, others sadaqah.
  - **Zakat only:** ineligible families can't be added to the list.
  - **Eligibility can change between building the list and the distribution.** If a listed family is no longer eligible on the distribution date, the scan shows **"Not eligible for this fund"**:
    - **Online:** the collection is blocked.
    - **Offline:** it is saved with the `needs_review` flag, using the eligibility from the download.
    - In both cases the attempt is written to `scan_log`.
- **Partner allocation at close** decides only *which funder* paid. It never changes an event's fund, so no event is ever edited. A zakat budget is applied only to events already funded by zakat.
- **In-kind aid:**
  - An event can have `item` and `quantity` fields, and `method = in_kind`.
  - Its amount is the **declared value per family**, set on the distribution (or on the event, for one-off aid) in that currency, as in the mockup's "1 food parcel valued $45".
  - A held-zakat spend can be in kind when the wakalah covers buying goods on the person's behalf. *This is a builder's call.*

### Assistance events
- **Required:** `person_id`, program, type, method, amount and currency, fund (zakat or sadaqah), date, logged by. A zakat-funded event also stores the `eligibility_id` it relied on.
- **Hard checks (block saving):**
  - **Zakat:** zakat-funded aid needs the recipient, or the child it's for, to be eligible on that date. Held zakat also needs a wakalah active on that date that covers that use.
  - **Program:** the program runs in that country, and the person is enrolled (one-off programs excepted).
  - **Amount:** greater than zero. Reversals are exempt, and are linked by `reverses_event_id` and `reverses_journal_id`.
- **Soft check:** a similar event within 30 days (same person, program and type) shows a warning. Saving anyway needs a reason, and the event gets the `duplicate` flag.
- **Offline events** that fail a hard check when they sync are saved with the `needs_review` flag, not rejected.
  - **Offline held-zakat spends that fail a check, or would overdraw the balance, are saved with no ledger journal.** The journal is posted only when a Country Manager resolves the event, either by approving it (if the balance allows) or by moving it to sadaqah.

### Events that need attention
| Flag | Reason | Cleared by |
|---|---|---|
| `pending_rate` | No rate for that currency and date | Finance, by entering the rate |
| `needs_review` | An offline event failed a hard check, the server re-check differed, or it came from a revoked device, deactivated user or locked country | Country Manager (plus Finance for a held-trust journal) |
| `duplicate` | Saved despite the duplicate warning, or a second collection | Country Manager (a review, or a duplicate decision, §6) |

- **Where they appear:** in Needs review, filtered by role and country, with counts on the dashboard.
- **Resolving:** clears the flag and writes an `event_resolutions` row. Clearing `pending_rate` also sets the USD value **once**.
- **Ledger:** a held-zakat spend flagged `pending_rate` still posts its journal in its own currency.
- **Reports:** they show "N events pending a rate, not included in USD totals".

### Held-zakat ledger (double-entry)
- **Accounts:**
  - One per beneficiary per currency (`held_zakat / person / ILS`).
  - Organization accounts: zakat received, zakat paid out, and FX conversion.
- **Journals:**
  - Every movement is a journal with two or more lines that **add up to zero in each currency**. A deferred constraint trigger rejects one that doesn't.
  - Kinds: receipt, spend (linked to an event), payout (on revocation), conversion (lines in both currencies, each balanced against the FX account), reversal, and **`opening_balance`** (created only by the import tool, and approved by Finance).
  - **Receipts carry a donor reference code** (for example `D-2214`), never the donor's personal details.
- **Only held zakat goes through the ledger.** Sadaqah and zakat from the general pool are assistance events only.
- **Balances:**
  - Beneficiary accounts keep a cached balance, updated in the same transaction under `SELECT … FOR UPDATE`, with `CHECK (balance >= 0)`.
  - Organization accounts have no cached balance. Their balances are computed from the entries.
- **Wakalah revoked:** the remaining balance is paid out to the beneficiary in its own currency.

### No edits, only reversals
- **No UPDATE, DELETE or TRUNCATE:** the app's database role has none of these on `assistance_events`, `ledger_entries`, `collection_events`, `rates` or `audit_log`. It doesn't own those tables.
- **The only update after saving** goes through one `SECURITY DEFINER` function. It may only **clear a flag**, writing an `event_resolutions` row in the same transaction, and, when `pending_rate` is cleared, set `usd_amount_minor` once while it's empty. It edits nothing else. Status becomes `reversed` only through a reversal. Each change is written to the audit log.
- **Fixing a mistake:** a reversal plus a new entry, both with a reason.
  - **Who approves a reversal,** and never the person who created the original:
    - An **assistance event** reversal: a Country Manager.
    - A **ledger journal** reversal: Finance.
    - Both, when an event carries a held-zakat journal.
    - *This is my call. It fixes the inconsistency between §3 and §5.*
  - A reversal uses the original's stored rate and USD value, so totals return exactly to where they were.
  - A receipt whose money has been spent can't be reversed until those spends are reversed first.
  - **Reversing an event that came from a collection** also writes a **collection reversal** row. That makes the original collection leave the partial unique index, so a corrected collection can be recorded.
  - **Reversing a held-zakat spend after the wakalah was revoked** sends the restored amount to a payout due to the beneficiary. It never goes back into the closed account.
  - **Clearing `needs_review` on a held-trust spend** needs both a Country Manager (for the event) and Finance (for the journal).

### Duplicates and retries
- **Device records:** anything created on a device uses the device's UUID as its primary key, so a repeated sync can't create a second record.
- **Web requests:** requests that create money carry an `Idempotency-Key`, stored per user with a hash of the request and the response for 7 days. A retry returns the original result. The same key with a different body is rejected.

### Partner funding on a distribution
- **Allocation:** done at close, in collection order (by server receive time), and only as whole families. A family that doesn't fit a partner's remaining budget goes to the next partner.
- **Zakat budgets** cover only zakat-eligible families. Third Pillar covers the rest.
- **Close blocked:** a distribution can't be closed while any of its events is flagged `pending_rate`.
- **Stored once:** the allocation is calculated once and stored. Reopening needs a Country Manager, recalculates the allocation, and is logged.

### Transactions
- Each money operation is one backend service function. In one transaction it writes the event, its journal, the balance update and the audit row.
- **Isolation:** `READ COMMITTED` plus the row lock is enough at this scale.
- No money write happens anywhere else.

### Tests (against a real PostgreSQL)
- **Zakat rules:** fixed cases for each rule: Sayyid through the father, a child following the guardian, and wealth above nisab.
- **Ledger:** a fast-check property: every journal balances, and a reversal restores every balance and USD total exactly.
- **Concurrency:** two concurrent spends against one balance; exactly one succeeds.
- **Retries:** syncing the same offline event twice creates one record. Idempotency replay works, and the same key with a different body is rejected.
- **Pending rates:** an event flagged `pending_rate` gets its USD value exactly once.
- **Offline overdraw:** an offline held-zakat spend that would overdraw is saved with the `needs_review` flag and no journal.

### Deferred until needed
- A nightly recalculation of balances (add after 2–3 months of real use).
- Closing accounting periods.
- Full maker-checker.
- `SERIALIZABLE` isolation with retries.
- Broader property tests.

---

## 6. Field app and offline scanning

### Scope
- **One Flutter codebase for Android and iOS, for staff only.** It ships in Phase 3, and field intake follows in Phase 4.
- **What it does:** distributions (scan, mark families, cash signatures, sign sheet), family lookup, logging assistance, photos and documents, and field intake.
- Admin, settings, review queues and dashboards stay on the web.
- The digital ID for families stays a **web page** (§9). Families install nothing.

### What works offline
| Feature | Offline? |
|---|---|
| Scanning and marking, cash signatures, thumbprint photos | Yes |
| Family lookup | Yes, for households in downloaded distributions |
| Logging assistance | Yes, for those households. Queued, under the §5 rules |
| Intake | Offline-first. Drafts and finished registrations are kept encrypted and sent when online; the server decides everything again. See the [plan](2026-12-25-bms-field-intake.md) |
| Approvals and settings | Never offline |

### Preparing a distribution for offline use
The phone downloads:
- The recipient list, split into **stations**. Each family belongs to one station.
- Each family's members, photo thumbnails, and **the hashes of both token kinds** for the households on the list: the family token and that distribution's tokens (never the tokens themselves).
- Each person's eligibility as of the distribution date, with its `eligibility_id`.
- Each wakalah's coverage and validity dates.
- The amount per family, in its own currency.

How the download works:
- **The transfer is in resumable chunks. Activating the distribution is all-or-nothing:** it becomes ready only when every chunk is in. A 500-family distribution should finish in under 30 seconds on 3G, and resume on 2G.
- The download is signed by the server and timestamped. The app warns if it's more than 24 hours old. While online, the phone pulls later changes, such as revoked IDs and families removed from the list.
- **Storage:** encrypted SQLite (drift with SQLCipher). The key is kept in the Keystore or Keychain.

### Scanning
- **Issue distribution tokens before phones download the distribution.** Issuing one afterwards shows a warning that offline phones won't recognize it until they sync. The family card still works at the table.

1. The QR code holds only a random token. The app hashes it and looks up the hash locally.
2. **Results:**
   - On the list, at this station
   - On the list, at another station (needs a reason)
   - Not on the list (override or deny)
   - Already collected
   - Revoked or lost ID
   - **Not valid for this distribution:** a distribution token for another distribution, or an expired one

   Both token kinds are accepted: the family card and this distribution's token.
3. Staff must view the family's photo before confirming. For zakat-funded aid, the app shows who may receive it.
4. Confirming creates a `collection_event`: a UUID made on the phone, the device time, the staff member, the station and the device.

### Connection modes and duplicate protection
The current mode is always shown on screen.

- **Online (default):** **Confirm *is* the write.** The phone sends the collection, and the server's partial unique index (one accepted collection per family per distribution) accepts it or returns "Already collected" with the time, station and staff member, before anything is handed over. With no answer within 3 seconds, the app falls back to the next mode. *The 3-second timeout is a setting. It's measured on Gaza networks during the field pilot and adjusted if needed.*
- **Local network (fallback):**
  - **The hub:** one **Android** phone is prepared as the hub before the distribution. It runs a Wi-Fi hotspot and a small local server.
  - **Before the internet drops:** while online, the hub pulls the distribution's collections every 30 seconds.
  - **Talking to the hub:** other phones switch to it automatically, and Confirm writes to the hub, which decides. The connection is protected by a certificate issued per distribution, pinned by the phones. **Distribution token:** with each distribution download, the server issues each assigned staff member a **distribution-scoped token**, signed by the server and valid until the distribution ends (up to 72 hours). Cognito tokens can't be used, because they last at most 24 hours. Each request to the hub carries this token, and the hub verifies it with the server's public key, offline. **Known limit:** a device revoked while the hub is offline can't be blocked until the hub reconnects. iOS phones show a one-time "Local network" permission prompt.
  - **When the internet returns:** the hub syncs first, then the phones go back to the server. Phones keep their own copy of everything they sent to the hub and sync it too, and the UUIDs remove the duplicates.
  - **Backup:** a hub needs a power bank. A backup phone can take over with a supervisor's approval.
- **Fully offline (last resort):** the collection is saved. A duplicate becomes a duplicate collection exception. The station split and the photo check still apply.
- **Logging:** every blocked attempt is written to `scan_log`.
- **Country settings:**
  - "Hub required": on in Gaza and the West Bank, off in Egypt.
  - "Supervisor PIN to serve another station's family when fully offline": on in Gaza and the West Bank.
  - **The supervisor PIN** is a separate 6-digit PIN for each Country Manager or supervisor, issued **per distribution**.
    - It's stored on phones only as an argon2 hash salted with a secret held in the device keystore, so a hash copied off the phone can't be tested on another device.
    - After 5 wrong attempts, the PIN is locked on that phone.
    - It's checked offline, and each use is logged with the supervisor's name.

### When a family collects twice
- Every handover is saved. Further collections become duplicate collection exceptions.
- **In Needs review:** the Country Manager sees both handovers side by side (time, station, staff member, photo and signature) and records a decision: staff error, fraud, or justified.
- **Money handed over is always recorded, in every case.** Every handover creates an assistance event, including duplicates. A duplicate gets the `duplicate` flag, and if it's `held_trust` its journal is **held** until the decision. **A collection suspected to be fraud** also goes to Needs review for a decision.
- **What each decision does:**

  | Decision | The event and its fund | Held-trust journal |
  |---|---|---|
  | Justified | Accepted as normal aid, fund unchanged | Posted |
  | Staff error | Kept and counted as aid given, **recorded as sadaqah** | Never posted; the family's trust balance is not charged |
  | Fraud | Kept, **recorded as sadaqah**, and the household is flagged | Never posted |

  - **Recording as sadaqah without editing (my call):** if the duplicate event was zakat-funded, the decision writes a reversal of it and a new sadaqah event for the same amount, both linked to the decision. Zakat is never recorded as paid to an ineligible collection.
  - **For the scholars to confirm** before Phase 3: staff-error and fraud collections are recorded as sadaqah, unless they decide otherwise.
- **Afterwards:** the household gets a "collected twice" mark. Distribution reports show the number of duplicates and the extra amount paid.

### Syncing
- **Batches:** events go up in batches, each safe to send again. The server stores both the device time and the time it received each event, and its own time decides order. A large gap is flagged.
- **On the server:**
  - Each collection becomes an `assistance_event`, with its ledger journal if it's `held_trust`.
  - **The server re-checks eligibility and wakalah as of the distribution date. It doesn't trust the phone.** If the result differs, the event gets the `needs_review` flag, and a held-trust journal is held until it's resolved. The phone's `eligibility_id` is stored only as evidence.
  - **Events from a revoked device, a deactivated user, or a country in lockdown** always get the `needs_review` flag, and any journal is held until resolution.

### Signatures and photos
- **What's captured:** the signature as a PNG plus its stroke data, and an optional thumbprint or ID photo.
- **Upload:** files are queued and uploaded through short-lived S3 links, with SHA-256 hashes on the event.
- **Closing a distribution** is blocked until every queued file has uploaded. If a phone is lost, a Country Manager can close it anyway with a reason, and the missing files are listed. A missing signed sheet raises the dashboard alert.

### Device security
- **Opening the app:** it needs the phone's PIN or biometric lock.
- **Sessions:** an expired session never blocks syncing after the next sign-in.
- **Wipes:**
  - Logging out or being deactivated wipes local data once everything has synced.
  - A distribution's data is deleted once it's closed and synced, **or 14 days after the distribution ends, even if the phone never reconnects.**
- **Revoked devices:** their pending events are accepted with the `needs_review` flag, with any journal held (see Syncing). **Known limit:** phones that only talk to the hub learn about revocation, deactivation or lockdown only when the hub reconnects.
- No beneficiary data goes to photo galleries or backups.

### Publishing the app
- **Android:** managed Google Play (private app) or unlisted.
- **iOS:** Custom Apps through Apple Business Manager (needs a D-U-N-S number) or unlisted. Apply for the nonprofit fee waiver, but check eligibility before relying on it.
- **Minimum version:** the API enforces it. An old app must update, but only once its queue has synced.

### Language
The app follows the user's setting, with full RTL. Its ARB files are exported from the shared translation keys. The fonts are the same as on the web (§8).

### Tests
- **Retries:** a repeated batch creates no extra records.
- **Duplicates:** two phones fully offline produce one accepted collection and one exception.
- **Lost connection:** losing the internet mid-distribution switches phones to the hub with no missed duplicates.
- **Uploads:** an upload cut off midway resumes.
- **Online race:** two phones online confirming at the same moment get exactly one acceptance.

---

## 7. Integrations and messaging

| Integration | Used for | Phase | How |
|---|---|---|---|
| Cognito | Staff sign-in, Google and Microsoft sign-in, TOTP | 1 | Invite-only. Free at this size (Microsoft sign-in is free up to 50 users a month). Its emails go through SES |
| Twilio WhatsApp | Messages to families | 4 | Meta-approved templates only. The app stores the Content SID, the variable names and a read-only copy of the wording |
| Twilio SMS | Fallback | 4 | One sender per country. **Start Egypt's sender ID approval early.** Test delivery to +970 and +972 numbers before Phase 4 |
| Amazon SES | Family and staff email | 1 (staff), 4 | Bilingual templates in the repo; a System Admin changes the words of the family emails in Messages → Message templates (2027-01-02), sent from a verified domain with SPF, DKIM and DMARC. **Request production access in Phase 1** |
| Open Exchange Rates | FX (EGP, ILS, JOD) and XAU/XAG | 4 | A daily fetch saved as *proposed*. Finance confirms. Nonprofit-discounted plan |
| Google Maps and Drive | Location and partner media links | 3–4 | Validated URLs only. No API calls |
| PDF | Exports, sign sheets, statements, cards | 3–4 | Headless Chromium in the worker, one job at a time |

### Gold and silver prices
- **One function** converts every metal price to USD per gram of 24k metal.
  - **Feed:** the value is inverted, then divided by 31.1034768.
  - **Manual entry:** Finance chooses the unit, the karat (24, 21 or 18) and the currency, and sees the USD-per-gram result and the nisab before saving.
- **Checks before confirming:**
  - A change of more than 10% from the last confirmed price needs a written reason.
  - **Gold-to-silver ratio:** confirming is **blocked outside 30–150** and **warns outside 50–110**.
  - Prices outside a fixed plausible range are rejected.
  - A day is confirmed only when both metals are present.

### Zakat settings
- **Values:**
  - Gold and silver nisab weights.
  - The threshold metal.
  - The price source: global, or local per country.
  - Whether Banu Hashim may receive zakat.
  - The reassessment interval.
- **No defaults for the weights, the metal, the Banu Hashim rule or the reassessment interval.** Eligibility can't be calculated, and the system can't go live, until they're set.
- **Per country:** a country follows the global settings or has its own.
- **Changes:**
  - Only by a holder of the locked **zakat settings** permission (System Admin or Sharia Reviewer, §3), with a reason and a reference. Each change creates a new version.
  - **Before saving,** a preview shows how many households become eligible or ineligible, and how many of those hold a balance.
  - **After saving,** past events keep their eligibility. Eligibility is recalculated from the change date. Households that lose eligibility while holding a balance appear in Needs review.

### Registration form fields (added 2026-12-31, owner's list)
One list of questions decides what the three forms ask, when, and what must be answered: `packages/shared/src/forms/intake-questions.ts`. The staff form, the phone app and the public form all read it, and the server checks the same rules again.
- **Required** means the form can't be sent until it is answered. When something is missing, the form lists each field still needed, and whose it is.
- **A required document** can be attached, or marked "I don't have this now" with a reason. Both count as answered. The files are sent after the form is accepted. Until a file arrives, its document shows as expected on the family's page.
- **Names:** the first and family name are required in Arabic or English. The father's name is optional. This replaces the four-part name in both languages.
- **Egypt, and any country where the setting is on** *(amended 2027-01-02)*: whether the person came from Gaza; if so, the date of arrival and the visa. **Not asked in Gaza:** medical evacuation.
- **ID number:** required for adults, or a reason why there is none. A child needs the ID document, or a reason.
- **Consent:** nothing starts ticked. Each adult ticks for themselves, the head of the family unit ticks for its children as their guardian, and the wakalah and the privacy notice are ticked too; all are required to send the form *(owner's decision, 2026-12-31, as in the document for the scholar; it replaces "start ticked" of the same day)*. A person added later has not agreed yet, and when the wakalah text changes everyone agrees again. Messages by SMS and WhatsApp are never ticked beforehand.
- **Head of the family unit:** set from the answers, never asked. A single mother or father is the head whoever lives with them, her own married parents too. Otherwise it is the husband of a married couple, then the parent; for caretakers the man, or the woman if there is no man.
- **Where answers are kept:** with the household (home, address, living situation), the person, their relations (parents, caretaker), the medical record, and outside aid. Medical answers are kept only in the medical record. Staff without the medical permission can say only that somebody needs support.
- **Later work:** a married child whose own form is completed later opens an `application_needed` review item.
- **Files from intake-only staff:** they can't open a family, so for 24 hours the person who sent the form can add the files it promised, and nothing else.

### Wakalah wording (added 2026-12-25, owner's decision)
The text is no longer fixed in the code. It is edited and approved in the zakat settings, tab "Wakalah wording".
- **One text for every country,** in English and Arabic; both are required. It has the statement on the registration form, and the parts of the wakalah form (opening for oneself, opening as guardian, one purpose per scope, closing).
- **Who:** a holder of the **zakat settings** permission (Sharia Reviewer or System Admin) edits and approves. One person may do both; who wrote it and who approved it are recorded.
- **Steps:** a change is saved as the one draft. "Approve" needs the reference (scholar or fatwa) and makes the draft the version in use at that moment (v1.0, v2.0, …).
- **The first text (v0.1)** was in use before anyone approved it. It is marked that way, and stays in use until the first approval.
- **A version that is or was in use never changes and is never deleted;** the database enforces it.
- **Consents given earlier** keep pointing at the version the person accepted, and stay valid. The person's wakalah shows that exact text, and says when a newer one is in use.
- **The forms** show the version in use and send its label. If a new one was approved while a form was open, the API refuses, the form keeps every answer, and the new text is read and accepted again.
- **Recorded offline on a phone:** the version in use when the person signed is accepted, and so is the one in use when it arrives.
- **Online applications** ask no wakalah (`not_asked_online`); staff record it later.

### Sending
1. A business event queues an `outbox_messages` row **and its pg-boss job in the same transaction**, using pg-boss's option to run inside the caller's transaction.
2. **The idempotency key** is made of template, household, the triggering record and the trigger timing. That way "distribution tomorrow" and "distribution today" are separate messages, but the same reminder queued twice is sent once.
3. **No double sends after a crash:** the row is marked `sending` before Twilio is called, and Twilio's id is saved as soon as it returns. A row stuck in `sending` is looked up in Twilio before any retry, and is never resent blindly.
4. **Fallback:**
   - WhatsApp first.
   - On failure, or no delivery within 6 hours, the message goes by SMS.
   - If SMS fails too, the household gets "Call needed" in Needs review.
5. **Status updates:** Twilio's status webhooks update the row and record the cost.
6. **pg-boss housekeeping:** archive tables have a retention limit, and an alert fires on jobs that end in `failed` after their last retry.

### Replies from families (new Phase 4 scope; not in the mockup)
- **Storage:** inbound messages are stored and linked to persons by phone number. They show in the household's Communications thread, and new ones appear in Needs review.
- **Media** is copied to S3, then deleted from Twilio.
- **Free-text replies** are allowed only within 24 hours of the family's last message. After that, only templates. Manual replies between 21:00 and 07:00 show a warning rather than being blocked.
- **Unknown and shared numbers** go to the Country Manager, on a small assign screen: a list and a dropdown.

### Safeguards
- **Quiet hours:** 21:00–07:00 in the country's time zone.
- **STOP and START are per phone number.** A household becomes "phone only" when every number in it has opted out. Only the same number can START again.
- The same template is never sent to the same number twice in 24 hours.
- **Template content:** variables come from an allowlist, so zakat status, ID numbers and amounts can't be inserted.
- **Neutral wording:** in Gaza and the West Bank, wording is chosen so an onlooker can't tell the family receives aid. Each country's team signs off on its templates.
- **Family email in Gaza and the West Bank is off by default.** The sender's domain and the lock-screen preview identify the organization. The digital ID link goes by neutral WhatsApp or SMS instead. A country can turn email on. Egypt uses email as in the mockup. Staff emails aren't affected. *Each country team should confirm this.*
- **Denials** go out the next morning, so staff can still undo them.
- **Kill switch:** a per-country setting pauses all automatic messages.
- **Arabic SMS** uses Unicode, at 70 characters per segment. Keep Arabic templates short. The template editor shows the segment count, and the cost estimates assume 2–3 times the cost of a Latin-text SMS.

### Cost control
- **Budget:** a monthly running cost is kept per country. It alerts at 80% of the budget, and at 100% it pauses non-urgent templates.
- **Urgent templates** (distribution moved or cancelled, ID revoked) still send at 100%.
- **Settings:** the budget and the urgent flags are settings, not code changes.

### Failures never block staff work
Work is saved, messages wait in the outbox, and the dashboard shows "messages delayed" or "rate not confirmed".

### Webhooks and secrets
- **Path:** `/hooks/*` goes through CloudFront, with rate limits.
- **Signatures** are checked against the **public URL Twilio called**.
- **Secrets** are kept in SSM Parameter Store as SecureString entries.

### Tests
- **Rates:**
  - Known feed values produce the right price per gram.
  - A 21k EGP price per gram converts to the right 24k USD price.
  - Swapped gold and silver values are blocked.
  - A tenfold typo triggers the warning.
  - A day with gold but no silver can't be confirmed.
- **Zakat settings:**
  - An empty zakat setting blocks eligibility.
  - A settings change leaves past events unchanged.
- **Wakalah wording:** a version in use can't be changed, an outdated version is refused, and one signed offline before the change is accepted.
- **Sending:**
  - A crash after Twilio accepts a message doesn't cause a resend.
  - Two timings of the same reminder are both sent, while the same reminder queued twice is sent once.
  - STOP from one number leaves the household's other numbers active.
- **Webhooks:** a webhook with a bad signature is rejected, and a valid one passes behind CloudFront.

---

## 8. Languages, RTL and performance

### Languages and RTL
- **Translations:**
  - The whole staff web app and the field app are bilingual, Arabic and English, from day one.
  - i18next with ICU messages covers Arabic's six plural forms.
  - One set of keys feeds both apps (exported to ARB).
  - CI fails on a missing key. A native speaker reviews new Arabic strings.
- **Direction:** `dir` and `lang` are set per user. Only logical CSS properties are used, enforced by lint. Arrows and chevrons flip, while charts and number columns don't.
- **Mixed text:** IDs, phone numbers, emails, amounts and URLs are isolated as left-to-right text. Typed text uses `dir="auto"`.
- **Numerals:**
  - IDs, amounts, phone numbers and dates use Western digits everywhere.
  - All number and date formatting uses the locale **`ar-u-nu-latn`** (web `Intl` and Flutter `intl`). A test checks that formatted output contains no ٠–٩.
  - Arabic-Indic digits typed into forms are converted on input.
- **Times:**
  - Stored in UTC and shown in the **record's country time zone** (Africa/Cairo, Asia/Gaza, Asia/Hebron).
  - Labeled ("10:00 Gaza time") when that differs from the viewer's own zone.
  - Dates use the Gregorian calendar. Hijri can be added later as a display option.
- **Names and search:**
  - **Names:** `name_ar` and `name_en`, with no automatic transliteration.
  - **One normalization function:** one immutable SQL function normalizes Arabic:
    - Alef forms (أ إ آ → ا), ta marbuta and ha, ya and alif maqsura.
    - Removing diacritics and tatweel.
    - ؤ→و and ئ→ي.
    - Persian keyboard letters ی→ي and ک→ك.
    - Ignoring the space in compound names, so عبد الله matches عبدالله.
    - An optional leading ال in family names.
  - **Index:** the result is stored in a generated column with a trigram index.
  - **Other ways to search:** by phone number and by reference code.
  - **Sorting:** names sort with the `"ar-x-icu"` collation.
- **Fonts:** the mockup's Latin fonts, plus **IBM Plex Sans Arabic**. Headings use League Spartan in English and Plex Arabic Bold in Arabic.
  - Fonts are self-hosted and subset **with layout features kept** (`--layout-features='*'`). A joined Arabic sample is tested in every weight.
  - The same fonts are bundled in the Flutter app.
- **Line height:** Arabic gets taller line height through per-language design tokens. Table rows are checked for clipped diacritics.

### Performance targets
| Profile | Target |
|---|---|
| Cairo, mid-range Android, 4G | Largest content shown in under 2.5 s on first load; moving between pages under 1 s |
| **Gaza and the West Bank: slow 3G or worse, high latency, some packet loss** | First load under 6 s; moving between pages under 3 s |
| API, measured on the server | p95 under 300 ms; lists and search under 500 ms |
| Field app scan result | Online under 1 s; offline under 200 ms |

### Web app
- **Bundle:** split by route, and the starting bundle stays under 200 KB compressed (enforced in CI).
- **CloudFront caching:**
  - **Static files:** hashed files cached for a year as immutable. `index.html` is never cached.
  - **Delivery:** Brotli compression and HTTP/3.
  - **API calls:** they also go through CloudFront, uncached, so connections start at the nearest edge.
- **On screen:**
  - **Data:** TanStack Query keeps data in memory, refreshes in the background and loads the next page early.
  - **Reference data:** loaded once per session with ETags.
  - **Counts** show an "as of" time.

### API and database
- **Lists:**
  - **Paging:** cursor pagination, 50 rows by default and 200 at most.
  - **Counts:** come from a counts table kept up to date by jobs, never from `COUNT(*)` per request.
  - **Indexes:** every list index starts with `country_id`.
- **RLS policies:** written as `country_id = ANY ((SELECT app.staff_country_ids()))` so the list is evaluated once per query, and checked with `EXPLAIN` on realistic data.
- **Dashboard:** reads **daily summary tables** refreshed every 15 minutes and when a distribution closes.
- **Query habits:** no N+1 queries. `pg_stat_statements` is on, and queries over 200 ms are logged.
- **Connection budget:**

  | Process | Connections |
  |---|---|
  | API (2 containers during a deploy, 8 each) | 16 |
  | Worker | 4 |
  | pg-boss | 4 |
  | Admin and migrations | 5 |
  | **Total** | **29**, of about 80 available on the micro database |

- **Heavy work** (exports, PDFs, bulk invitations) runs as background jobs with progress shown.

### Files
- **Photos:** resized when uploaded into a 96 px thumbnail and a 512 px WebP copy, using `sharp`.
- **Private files:** served through CloudFront with short-lived signed URLs.

### Measuring
- **Real page timings** are sent from browsers to the API, **with no names, IDs or record ids in URLs.**
- **Load test:** a k6 test on staging, on both network profiles, before Phase 3 goes live. It simulates 10 phones scanning plus office staff working.

---

## 9. Security, privacy and audit

### Threats designed for
1. A staff phone seized or lost.
2. A staff member coerced or acting maliciously.
3. Phishing for staff passwords.
4. A breach of the server or a backup.
5. Public pages abused by bots or for scraping.

### Legal check (start now, in parallel with Phase 1)
Personal data of Egyptian beneficiaries leaves Egypt. It goes to AWS in the EU (Germany, with a backup copy in Ireland), and phone numbers and message content go to **Twilio and Meta**, both processing in the US. Egypt's **Personal Data Protection Law (No. 151/2020)** applies, and it reaches organizations outside Egypt too.

As the user reported, its executive regulations were issued on 1 November 2025, with a one-year compliance period that has now ended. **Counsel should confirm the dates and advise on:**
- the controller license
- a separate PDPC license or permit for cross-border transfer
- consent wording at intake
- required records and impact assessments
- **breach notification**: who notifies the regulator, and within what time

**Counsel must be told that hosting is in the EU, not the US** (changed 2026-12-31), so the PDPC transfer license and the consent wording are prepared for Germany and Ireland, and for Twilio and Meta in the US. Hosting in the EU also raises the question of the GDPR. Palestinian rules, and the law of Third Pillar's home country (for example UK GDPR, if UK-based), may also apply. The privacy notice in intake depends on this advice.

### Encryption
- **At rest and in transit:** KMS at rest for RDS, S3, EBS and backups. TLS 1.2 or higher. The field app's SQLite is encrypted.
- **Full national ID and passport numbers** get envelope encryption in the application, using a **cached data key**, so each decryption doesn't call KMS.
  - Stored: the ciphertext, `id_last4`, and `id_hmac` for detecting duplicates.
  - **The HMAC key** is kept apart from the database and from the encryption key (KMS or Parameter Store), and is never logged. ID numbers have few possible values, so whoever holds this key and the database could recover every number.
  - Decrypting needs the records permission and is written to the audit log.

### Access
- **Layered checks:** API checks plus RLS (§3).
- **Medical records:** stored in separate tables and a separate S3 folder, readable only with medical access, and **excluded from general exports.**
- **Logged reads:** opening medical details, viewing a document, decrypting an ID and every export are all recorded.
- **Web sessions:** the API exchanges the Cognito sign-in for its own `httpOnly`, `Secure`, **`SameSite=Lax`** session cookie, with a **CSRF token** on every state-changing request. Links to records from emails keep working. The field app keeps its tokens in the Keychain or Keystore.
- **AWS account:** root has MFA and is locked away. IAM roles have least privilege and no long-lived keys. CloudTrail (the free management trail) is on.
- **Host:**
  - Access through SSM Session Manager only, with port 22 closed.
  - Automatic OS patching.
  - The Docker socket isn't exposed, and images come from scanned ECR.
  - **Inbound HTTPS is accepted only from CloudFront's origin-facing prefix list, carrying the secret origin header (§2), so the WAF and rate limits can't be bypassed.**
- **KMS keys:** all are customer-managed, with key usage logged in CloudTrail.

### Detecting insider abuse (alerts to System Admins)
- A user opening more than a set number of records in an hour.
- Exports beyond a threshold.
- Bulk ID decryptions.
- Access outside working hours in that country.

### Emergency controls
- **Country lockdown:**
  - **Who:** the permission "Lock and unlock the country". Every System Admin holds it, and can give it to a Country Manager for their country (owner's decision, 2026-12-23).
  - **Locking:** any one of them can lock the country.
  - **Unlocking:** any one of them can unlock it, the one who locked it included (two were needed before 2026-12-23). A Country Manager with this permission can still sign in on the web while the country is locked, only to unlock it. The audit log records who and when.
  - **While locked:** sessions end, at its next contact each phone sends what it still holds of that country (kept for review), then deletes that country's distributions, also when its sign-in has ended (what could not be sent stays counted on the phone), the country's messages to families wait (WhatsApp, SMS and email; staff email still goes out) and are sent after unlocking if they are still needed, exports are blocked, the public application link and invitation links answer that applications are paused, and only System Admins can open records.
- **Revoking or wiping a phone:** only a System Admin, for another person's phone (owner's decision, 2026-12-24); anyone can do it for their own. A wipe happens at the phone's next contact.
- **The limit, stated honestly:** a phone that never reconnects keeps its data until its offline session expires (up to 72 hours) and the 14-day automatic wipe runs. Its contents stay encrypted and need the phone's lock to open.

### Audit log
- **Two layers:**
  - A **generic trigger** on every business table records the table, row, action, before and after, user, and request id. The API passes the user and request id to the database for each transaction. **For sensitive columns (encrypted ID fields, medical free text, document contents) the trigger records only which fields changed, not their values.**
    *(Amended 2026-12-25, owner's decision: the same now holds for every personal column, such as names, phones, addresses, notes and written reasons about a family (migration 0114). The log keeps who changed which column and when. The nightly copies are locked for years, so text stored there could never be deleted.)*
  - **Business entries** from the service functions record the reason, approval and context.
- **Add-only for the app's database user.** Sensitive values are masked on display, depending on the reader's permissions.
- **Tamper-evident:**
  - Every night the day's rows are exported to S3 with **Object Lock in compliance mode**.
  - Retention is **finite, equal to the financial retention period**.
  - Each nightly file holds a chained hash of the day before.

### Public pages (from Phase 4)
- **Bots:** AWS WAF with the core managed rules and rate limits (about $8–10 a month). Cloudflare Turnstile on public forms, **allowed in the CSP on those pages only** and mentioned in the privacy notice.
- **Uploads:**
  - Checked by type and size.
  - Scanned with **GuardDuty Malware Protection for S3** before staff can open them. ClamAV is rejected: it needs about 1–1.5 GB of memory.
- **Digital ID page:** only the fields the mockup shows, marked `noindex`, with a rate limit on token lookups, and revocable long random tokens.
- **Anonymous users** can only add an intake submission.

### Web app hardening
- **Browser protections:** a strict CSP, HSTS and anti-framing headers.
- **Scanning:** Dependabot, `npm audit`, and ECR image scans.
- **Input:** validated with Zod on every endpoint, and SQL is always parameterized (Kysely).
- **Standard and testing:** OWASP ASVS Level 2, and a pen test before Phase 3 goes live (look for pro bono).

### Retention and deletion
- **Financial and ledger records** are kept for **7 years by default, configurable per country.** Counsel confirms the period as part of the legal review.
- **Other personal data:**
  - Pseudonymized on request or when a family leaves: names, contacts, photos and documents are removed, while money records and reference codes remain.
  - **This waits until the household's held-zakat balance is zero**, because statements need the name.
  - *(Amended 2026-12-25, owner's decision: the Country Manager deletes, without a second person. It runs after 7 days, during which it can be cancelled. The money, zakat and wakalah records stay, and so does the record of who deleted and when.)*
- **Automatic purges:** rejected applications and expired drafts, after a period set in settings.
- **The privacy notice states** that deleted data stays in database backups for the backup period (up to 35 days).

### Operations
- **Restore drill:** every quarter.
- **Incident plan:** a one-page plan covering who to call, lockdown, key rotation, **and regulator notification**.
- **GuardDuty threat detection:** kept if it fits the budget (about $3–5 a month).

---

## 10. Approaches considered

| Approach | Summary | Outcome |
|---|---|---|
| Fargate + ALB + Aurora + NAT | Managed containers and a redundant database | **Rejected:** about $150–200 a month, more than the $1,000-a-year credit budget |
| **EC2 t4g.small + RDS t4g.micro, TypeScript (NestJS + React), Flutter field app** | One always-warm server, a managed PostgreSQL database, containers | **Chosen:** about $51–53 a month for the core (about $70–78 all-in, §2), fast, one consistent codebase for the ledger, and the upgrade path keeps the code unchanged |
| Lambda + API Gateway + RDS | Serverless | Rejected: cold starts at distribution sites, more complex networking, ledger logic spread across functions |
| Lightsail | Fixed-price VPS and database | Rejected: fewer AWS controls, and harder to move off later |
| Django monolith | Python with server-rendered pages | Rejected: the offline scanner needs a separate JS or Dart app anyway, so validation would be written twice |
| Flutter web for everything | One UI codebase | Rejected: a large up-front bundle, and weaker large tables and RTL grids, which works against the performance goal |

### Key decisions from the conversation
- **Money scope:** record and ledger, with no payments.
- **Phases:** all five slices, built in sequence.
- **Roles:** per country with overrides, plus the Finance role.
- **Currency:** each record is the truth in its own currency.
- **Offline:** queued scans with a duplicate exception, later extended with the online write and the hub.
- **Languages:** bilingual RTL staff UI from day one.
- **Team:** a small in-house team that can run infrastructure.
- **Budget:** about $1,000 a year of AWS credits.
- **Restore:** one hour is acceptable.
- **Mobile:** a Flutter staff app for Android and iOS.

## 11. Left to the builder
- NestJS module boundaries, folder layout, and the choice of test runner.
- Whether the Flutter project lives in the monorepo.
- Exact index definitions, beyond the rule that every list index starts with `country_id`.
- Visual design details beyond the mockup, the per-language design tokens, and IBM Plex Sans Arabic.
- The exact thresholds for insider-abuse alerts and the plausible price range, kept as settings with sensible starting values.
- The CI/CD details within GitHub Actions, ECR, SSM and CDK.

## 12. Dependencies outside engineering
- **Counsel:** Egypt's PDPL licenses and consent, and the home-country law (start now).
- **Scholars and sharia reviewer** (needed before go-live):
  - The zakat settings values.
  - The wakalah wording: they approve it in the zakat settings (§7).
  - **The children rule**: whom a child's zakat status follows (§5).
  - **The reassessment interval** (§5).
  - **In-kind spends from the held-zakat trust balance** (§5), before Phase 3.
  - **Duplicate collections recorded as sadaqah** (§6), before Phase 3.
- **Funding:** who pays the running costs once the AWS credits end. Nonprofit credits usually don't renew automatically. The core is about $51–53 a month (§2).
- **Training and support:**
  - Field staff are trained before Phase 3, especially on hub mode and the fallbacks, with a practice distribution.
  - Someone is named to support the system after launch, with a clear way for staff to report problems.
- **Country teams:**
  - The Gaza and West Bank program catalogs.
  - Neutral template wording.
  - The family email default.
  - Retention periods.
- **Accounts and approvals:**
  - Egypt SMS sender ID.
  - SES production access.
  - Meta WhatsApp templates.
  - Apple D-U-N-S and Business Manager.
  - AWS nonprofit credits.
  - Open Exchange Rates nonprofit plan.

---

## 13. My calls awaiting approval
These were added during the final review. **All were approved on 2026-12-08**: item 7 on condition that the reassessment interval is a required scholar setting, item 14 with a change, and item 15 on condition of scholar confirmation.

1. **Server memory (§2):** keep the t4g.small and add 2 GB of swap, a memory limit per container, and one PDF job at a time. Upgrade to a t4g.medium if memory goes above 80% or the out-of-memory killer fires.
2. **Spends at a distribution (§3):** rates and the ledger are Finance only. A held-zakat spend at a distribution is posted on the distribution's authority, and only through a collection.
3. **Who approves a reversal (§5):** a Country Manager for an assistance event, Finance for a ledger journal, and both when an event carries a held-zakat journal. Never the person who created the original.
4. **Database roles for callers without a staff session (§3):** `app_worker`, `app_hooks` and `app_public`, each limited to specific functions, with no blanket bypass of row-level security. Global reference rows (`country_id IS NULL`) are readable by every country.
5. **Sharia Reviewer access (§3):** read access to assessments and to the person fields an assessment needs, and a review queue (`assessment_reviews`).
6. **Funding source (§5):** `pool` or `held_trust`. Only `held_trust` posts journals and needs a wakalah. `held_trust` events are excluded from partner allocation.
7. **Eligibility validity (§5):** `valid_to` comes from the reassessment interval. An expired determination counts as `needs_review`. Recalculation writes new determinations from stored answers.
8. **Wakalah scope (§4):** an enumerated set of uses (`wakalah_scope_uses`), each mapped to the event types and methods it allows.
9. **Reversal links (§5):** linked through `reverses_event_id` and `reverses_journal_id`, and exempt from the amount check. Reversing a collection's event writes a collection reversal, so a corrected collection can be recorded. A spend reversed after its wakalah was revoked goes to a payout.
10. **Server re-check at sync (§6):** eligibility and the wakalah are re-checked on the server. A mismatch, or any event from a revoked device, a deactivated user or a locked country, gets the `needs_review` flag, and its journal is held.
11. **Duplicate collections (§6):** a staff-error or fraud decision on a zakat-funded collection is recorded as sadaqah through a reversal plus a new sadaqah event. No event is ever edited. The scholars confirm the sadaqah rule itself.
12. **Supervisor PIN (§6):** issued per distribution, stored as an argon2 hash salted with a secret from the device keystore, and locked after 5 wrong attempts.
13. **Distribution token (§6):** a token scoped to one distribution, signed by the server and valid for up to 72 hours, used for requests to the hub.
14. **Rate-change notice (§5):** approved with a change. The case worker is notified in the app. A staff email only says there are changes to review and links to the app, with no names or zakat status.
15. **In-kind held-zakat spends (§5):** approved on condition that the scholars confirm them before Phase 3 (§12).
16. **Asnaf categories (§5):** not recorded in the MVP.
