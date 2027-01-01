# Family emails: design and plan

**Goal:** families who gave an email address get the seven emails of the owner's document "Email notifications – content for approval" (2026-12-30), in English or Arabic.

**Source of truth:** that document, followed word for word (owner, 2026-12-31), subject lines included. Where it differs from the phase 4b design or `ApprovalEmail.dc.html`, the document wins; the mockup still sets the look.

**Built on:** PR #71 (`feat/intake-required-fields`), which stores the applicant's address and already sends the approval email to an address given on the form.

## Approaches considered
1. **Fixed wording in the code, one shared layout (chosen).** Simple, tested, the same way as the approval email today.
2. Wording edited in the app: another editor and approval flow that nobody asked for.
3. Templates stored in Amazon SES: wording outside the repository, no tests.

## Decisions
- **When:** email goes beside WhatsApp/SMS, not only when they fail, to an address with email consent for the message's purpose. The approval email also goes to an address given on the application, unless email was withdrawn (PR #71).
- **Country switches stay:** "Allow email to families" (off in Gaza and the West Bank), message type switches, pauses, lock, quiet hours.
- **New switch "Email wording approved", off by default.** Until a System Admin turns it on, only the approval email goes, as now. This is the document's sign-off.
- **Contact details** are country settings: helpline (exists), postal address, contact email, Privacy Policy link, Terms link. An empty one leaves its words out; a placeholder such as "[phone number]" is never sent.
- **A type can be on without a Twilio template** when the country's emails are on: email needs none.
- **Sender:** one `SES_FROM` for the server today (staff mail too). Family mail uses the new optional `SES_FAMILY_FROM` / `/bms/email-family-from`, for both From and Reply-To, and falls back to `SES_FROM`.
- **QR code:** the family's own code, attached inline to the approval email. It is never an image at a web address, because the address would carry the code.
- **No photo** in any email. The digital ID page already loads it only after the private link opens.
- **What the card hides** (programs, covered members, dates, places) the approval email hides too.
- **Documents:** the email names general documents only. A medical document never triggers or appears in one.
- **Links are never stored:** rows keep a reference; the worker builds the link when it sends.

## Part 1: the emails (this branch)
1. **Migration `0124_family_emails.sql`:** `app.family_email(outbox, now)` returns what one email row may show; owner read policy on open general documents. (0120–0123 are taken by open PRs.)
2. **Renderer** `packages/shared/src/messaging/family-email.ts` (moved there so that the Message templates page shows the same emails): `renderFamilyEmail(input): { subject, html, text, qr }`. Replaces `approval-email.ts`. Test: every subject and body line of the document in both languages, RTL, escaping, no `{{` or `[` left over, missing contact details.
3. **Worker** `send-email.ts`: all purposes, invitations (their own consent and expiry), reminders (still needed, not expired), the approval switch, QR attachment, From and Reply-To.
4. **Queueing** `outbox.service.ts`: `queueHouseholdEmail` honours `notBefore` and `vars`; `queueInvitationEmail`; callers for received, waiting list, not approved, document, reminder.
5. **Settings:** four contact fields and the switch, en and ar.

## Part 2: the upload page (branch `feat/family-upload-page`)
A private link that works for 14 days, `/apply/u#<code>`, for the general documents that are missing.
- **Under `/apply/`** because that page may already send files to the files bucket: no change to hosting.
- **Its own table `upload_links` (migration 0125),** not a kind of digital ID: its code can never be read as a family's card. Only the hash and a sealed copy are kept.
- **What the page shows:** the kind of each missing document and the first name of the person it is for. Never a medical document, and never a file already sent.
- **A file goes in through the same service as a staff upload:** same types, size limit and storage check, and the "missing documents" review item closes with the last one.
- **Email 5 goes to the head of the family** and lists everything missing when it is sent. It waits 10 minutes, so papers marked missing together come in one email. It is dropped when nothing is missing any more.
- **Email 2 has its upload line** only when the family said it does not have a document; a file still on its way is not missing.
- **An earlier link keeps working** until its 14 days are over, so an earlier email stays true.

## Review focus
- An email-only invitation goes by email, and is not reported as "no contact".
- Undoing a decision or moving a distribution cancels the waiting email as well as the waiting WhatsApp message.
- A family with a phone and an email gets one of each, never two emails.
- A distribution without a start time, and one whose place has no usable map link.
- A name or program holding `<`, `&` or `"`.
