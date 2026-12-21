# Phase 4b: response to the consolidated design review

**Date:** 2026-12-17.
**Goes with:** `2026-12-17-phase-4b-design.md` (revision 2).

This document answers the review's §30 deliverables. Items 6–12 are in the design itself; the table points to them.

| # | Deliverable | Where |
|---|---|---|
| 1 | Revised design | `2026-12-17-phase-4b-design.md` |
| 2 | Summary of changes | §A below |
| 3 | Prototype → feature mapping | §B |
| 4 | Missing assets and dependencies | §C |
| 5 | Conflicts resolved | §D |
| 6 | Database and migration approach | design §6 |
| 7 | Legacy consent migration | design §7 |
| 8 | Credential management and rotation | design §5.1 |
| 9 | Messaging reliability and reconciliation | design §5.3 |
| 10 | Security and privacy | design §5.6, §5.7, §5.11 |
| 11 | Acceptance and tests | design §9 |
| 12 | Costs, staging and production | design §8 |
| 13 | Implementation sequence | §F |
| — | Genuine open decisions | §E |

## A. What changed from revision 1

1. **Credentials are activated by explicit SSM version numbers held in the database.** Revision 1 read "latest", which allowed a half-written set to be used. The review also asked for these:
   - concurrent-save protection;
   - a version-set history for rollback, including the 100-version limit;
   - per-endpoint validation of restricted keys.

   The Auth Token is now validated separately, through a test webhook.
2. **Consent is resolved per person, contact point, channel and purpose,** not "latest row per person and number". Other consent changes:
   - five purposes: invitation, application updates, digital ID, assistance notifications, distribution reminders;
   - STOP and START are scoped to the channel, and START restores only what that STOP removed;
   - "invitation only" vs full consent at invitation;
   - separate SMS and email boxes on the form.
3. **Legacy migration:**
   - no evidence file needed;
   - shared institutional evidence on the batch;
   - a cutoff date;
   - WhatsApp-only scope;
   - the review's dry-run categories, with shared numbers handled.
4. **Tokens:**
   - encrypted copies for digital ID and invitation tokens, so links can be resent and copied;
   - tokens carried in the **URL fragment**, so they never reach server logs, previews or scanners;
   - ordinary reprint vs security replacement;
   - offline revocation documented.
5. **Messages page and message types** follow `Communications.dc.html`. 4b builds Invitation, Application received, and Approval & digital ID (one message). The other types are modelled and arrive in 4c.
6. **Reliability:**
   - explicit delivery states, including `suppressed` and `awaiting_investigation`;
   - outbox id in the callback URL, plus a reconcile job;
   - never resending an unknown outcome;
   - monotonic and de-duplicated callbacks;
   - a single fallback row;
   - consent rechecked at every send point.
7. **Costs:**
   - micro-dollar amounts;
   - atomic budget reservations;
   - hourly price reconciliation from Twilio, not from callbacks;
   - global and country limits.
8. **Public pages:**
   - CSRF + Origin checks on cookie drafts;
   - idempotent submit;
   - non-interactive Turnstile on forms only, none on the digital ID;
   - draft carry-over on resend;
   - mobile widths and slow-network tests.
9. **Bulk invitations** (up to 200, paste or CSV) are added from `Beneficiaries.dc.html`.
10. **Printed card fidelity:** photo, original logo asset, quiet zone and a printed scan test.
11. **Costs are split into staging and production.**

## B. Prototype → feature mapping

| Prototype | Feature in 4b | Today | 4b work |
|---|---|---|---|
| `Beneficiaries.dc.html` | Beneficiaries list + **Invite panel** (one / many) | List exists (`features/beneficiaries/Beneficiaries.tsx`) | Add the Invite panel, the Invitations tab and the "Public form" source filter. "By program" and Export CSV are not 4b (§E note) |
| `Invitations.dc.html` | Invitations tab | Missing | New route and feature, status filters, actions |
| `CompletedReviews.dc.html` | Completed reviews (wraps `NeedsReview`) | Exists (`/review?view=done`) | Show the source "Invitation" or "Public link"; add Call needed and Consent follow-up items |
| `Communications.dc.html` | **Messages** page | Missing | New page: 4b message types (on/off, timing), "This month" figures, recent log, send again, providers, safeguards |
| `TemplateEditor.dc.html` (found, not listed) | Message templates (read-only mapping + preview) | Missing | Lists each message's template, variables and preview, with "Edit in Twilio". Email is §D-6 |
| `ApprovalEmail.dc.html` (found, not listed) | Approval & digital ID **email** | Missing | SES bilingual template in the repo, sent only with email consent (§D-2) |
| `Profile.dc.html` | Profile: privacy and messages, digital ID block, Communications section | Profile exists; these blocks are missing | Consent state per type and channel, record or withdraw (reason required), message history, send again, share/resend/replace digital ID |
| `CountrySettings.dc.html` | Country settings additions | Partial | Application link on/off and paused message, invitation expiry, quiet hours, family email, digital ID on approval. The spouse card setting is §E-1 |
| `DigitalID.dc.html`, `DigitalIDEgypt.dc.html` | Public digital ID page (one component, country config) | Missing | New public page and API |
| `IDCard.dc.html` | Printed card | Exists (`IdCardPrint.tsx`), close | Photo, navy logo asset, quiet zone, Noto Naskh (§E-3), reprint kinds |
| `PublicForm.dc.html`, `IntakeExternal.dc.html` | Public application form | Missing (the staff form exists) | New 4-step public form on the shared intake services |
| `Distributions.dc.html`, `DistributionsList.dc.html`, `EditDistribution.dc.html` | Compatibility only | Exist | Digital ID shows only `scheduled` distributions the household is listed on; no change to these screens |
| `ScanDistribution.dc.html`, `SignatureFlow.dc.html` | Compatibility only | Exist (web + phone) | Accept `digital` tokens; a QR identifies, never authorizes; manual lookup unchanged |
| `DocTypes.dc.html` | — | Partial (read-only) | Not 4b; the admin screen is Phase 5 |
| no prototype | Twilio Settings, consent migration, consent history, budgets, failure investigation | — | Built in the existing settings and table language |

## C. Missing assets and dependencies

**Assets:**
- **Logos:** the prototype's two PNG logos are the originals.
  - `b901b34a….png` is the logo for navy cards and is **not in the repo**. It will be copied and optimised (webp + png fallback).
  - `487cdb38….png` is the light-background logo; the repo already has a webp of it.
- **Font: Noto Naskh Arabic** (open font licence) is used by the prototypes but is not bundled. It would be self-hosted; see §E-3.
- **Flags** are inline SVG in the prototypes and are reused as they are.
- **Photos** come from household records (the "Photo for ID Card" document type). The prototype portrait is sample data and won't be shipped.
- **QR** is generated by the existing `qr.ts`. The prototype QR image is a placeholder.

**Content you or your teams provide:**
- **Template wording** per country and language (each country team signs off; Meta approves).
- **Arabic consent wording** for the three consent texts: a native-speaker review is needed.
- **Privacy notice update** naming Twilio and Turnstile: counsel.
- **Legacy consent evidence** for the migration batch: description, reference and optional document.
- **Contact details** (WhatsApp number, phone, hours) for the "link no longer works" page and the approval email, per country.

**Outside engineering:**
- a Twilio account;
- a WhatsApp sender approved by Meta;
- approved Content templates in Arabic and English;
- Egypt's SMS sender ID;
- SES production access for family email (staging stays in sandbox).

## D. Conflicts resolved (by the review's precedence)

1. **Short invitation codes** (`apply.[domain]/gaza?invite=K7P2` in the prototype) are replaced by long random tokens in the URL fragment (security, precedence 2). The look of the panel is kept.
2. **"Email always sent"** (Communications, Profile, ApprovalEmail) now needs email consent (privacy, precedence 1). The approval email design is kept for families who gave it.
3. **"Reached step 3 of 7"** (Invitations) becomes 4 steps, matching `PublicForm.dc.html` and the review's 4-step structure.
4. **Distribution "Live" in the prototypes** is a derived label (scheduled and today). The digital ID shows `scheduled` distributions from today onward, never `cancelled` or `closed`.
5. **Profile "Revoke & reissue" as one action** is split into Resend, Replace and Reprint, with ordinary or security replacement (review §15–16).
6. **The template editor names Resend for email.** The system uses Amazon SES, already approved and in place, with bilingual email templates in the repo (spec §7). Email wording changes are therefore a code change, and the Templates page shows them read-only. No new paid provider (review §4).
7. **Arabic font:** the prototypes use Noto Naskh Arabic; the app has used IBM Plex Sans Arabic since Phase 1. See §E-3.
8. **Photo on the digital ID:** the prototype shows one, but the review says to assume anyone with the link sees the page. The photo is off by default on the digital ID and on for the printed card. See §E-2.
9. **The Communications channel choice "WhatsApp + email"** is kept as a setting, limited by consent and the country's family-email setting (Gaza and West Bank off by default, per spec).
10. **The Beneficiaries "Country" filter** is not added: the app is scoped to the chosen country workspace, as since Phase 1.

## E. Genuine open decisions (your call)

1. **Cards for both spouses.**
   - `CountrySettings.dc.html` has "Issue a card and digital ID to both husband and wife when they live together". `Profile.dc.html` lists two holders.
   - Today the system has one live family card per household.
   - Supporting two holders means a holder person on each card token, a uniqueness rule per holder, and the setting.
   - **My recommendation:** include it in 4b, since 4b already reworks card tokens. Adding it later means migrating live tokens. It adds roughly one task.
2. **Photo on the public digital ID.**
   - **My recommendation:** off by default and switchable per country. Anyone with the link sees the page, and a face is the most identifying item on it. The printed card keeps the photo.
3. **Arabic font.**
   - **My recommendation:** use Noto Naskh Arabic on the beneficiary pages (digital ID, public form, printed card, email), as the prototypes do. Keep IBM Plex Sans Arabic on the staff screens, unless you want the whole app switched; that would be a separate small change with visual re-checks on every screen.

Also noted, not a decision: Beneficiaries "By program" and "Export CSV" exist in the prototype but not in the app. They are not part of 4b; I'd add them to the Phase 5 list unless you want them earlier.

## F. Implementation sequence

Each task is independently testable and reviewed before the next. Tasks 1–3 are foundations. 4–9 build messaging. 10–16 build the family journeys. 17–18 finish.

| # | Task | Main tests |
|---|---|---|
| 1 | **Database and shared contract:** migrations (§6), permissions, token kind `digital` + ciphertext, intake sources, country setting keys, the system user, shared schemas | migration safety on a copy of existing data; RLS; CHECK supersets |
| 2 | **Infrastructure:** KMS key, scoped `PutParameter`, client-IP CloudFront function, public-path behaviours + CSP, optional WAF constructs, alarms, `docs/runbooks/waf.md` | CDK assertions (no WAF when off); key policy; CSP |
| 3 | **Secret store and config service:** versioned SSM read/write, activation, history and rollback, LISTEN + 5-minute check, redaction; **fake Twilio** | partial writes, concurrent saves, cache refresh, planted-secret search |
| 4 | **Twilio client:** per-endpoint validation, test webhook, sync, mappings API | flags never change mappings; restricted-key permission report |
| 5 | **Twilio Settings page** | admin-only; write-only fields; visual |
| 6 | **Consent model:** events, resolution view, profile API, STOP/START primitives | tuple resolution, independence, START scope |
| 7 | **Sending engine:** outbox extension, claim, rechecks, quiet hours, budget reservations, send job | concurrency, quiet hours across daylight-saving changes, suppression |
| 8 | **Webhooks and reconciliation:** status and inbound STOP/START hooks, reconcile job (unknown outcomes, prices), fallback | duplicate, out-of-order and missing callbacks; never resent; one fallback row |
| 9 | **Messages page and Templates page** | 4b types only; log; send again; visual |
| 10 | **Tokens and scanning:** `digital` kind, encrypted recovery, resend/replace, kind-aware package, feed, scan and Dart classifier + shared vectors, reprint kinds (+ spouse holders if §E-1 = yes) | scans on web and phone; revocation reaches phones; independence |
| 11 | **Printed card fidelity:** logo asset, photo, quiet zone, font (§E-3) | visual against `IDCard.dc.html`; manual printed scan |
| 12 | **Digital ID page:** component, country config, public API (definer), rate limits, Save to phone | uniform invalid answers; no-store; widths 320–430; visual against both prototypes |
| 13 | **Public form:** drafts API (CSRF, Origin, Turnstile), 4 steps, submit through intake as the system user, confirmation, `application_received` | isolation, idempotent submit, resume, duplicates hidden; slow network |
| 14 | **Invitations:** API (one + bulk job), Invite panel, Invitations tab, resend with draft carry-over, expiry job | statuses, expiry, bulk validation, Intake Only scope; visual |
| 15 | **Approval → digital ID:** issuing, `approval_digital_id` WhatsApp + approval email; profile blocks (digital ID, Communications, history) | one message; consent per channel; visual against `Profile.dc.html` |
| 16 | **Legacy consent migration + import consent:** dry run, apply, follow-up; import columns and preservation | dry run writes nothing; idempotent; cutoff; withdrawals untouched |
| 17 | **Country settings, dashboard and Needs review items** | settings per country; items open and close |
| 18 | **Journeys and acceptance:** end-to-end on the fake Twilio, mobile matrix, side-by-side screenshots, staging smoke script, docs | the done criteria in design §9 |
