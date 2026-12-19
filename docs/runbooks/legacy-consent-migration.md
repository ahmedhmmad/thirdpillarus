# Legacy consent migration (Phase 4b, design 7 and 12.5)

A one-time operation that records the consent existing beneficiaries already gave, as consent **events**, so the system may
message them on WhatsApp and SMS. It is run by a System Admin (permission `consent_migration`, locked to that role). It never
replaces a withdrawal, never deletes anything, and every batch can be undone. It is **not** a default for later registrations
or imports, and an import never reruns it.

Screens: **Admin & settings > Consent migration** (`/consent-migration`) and **Beneficiaries > Consent follow-up**
(`/consent-exceptions`, System Admin or a Country Manager of the country).

## What it grants, exactly

| | |
|---|---|
| Source | `legacy_consent` (the undo uses `legacy_undo`; an import uses `import_evidence`) |
| Who | people in households with status `active`, `active_imported` or `waiting_list`, registered on or before the cutoff day (UTC), not deceased, with a phone contact added on or before the cutoff |
| Number | the person's **own** number only, valid E.164 for the country |
| Channels | WhatsApp and SMS |
| Purposes | `application_updates`, `digital_id`, `assistance_notifications` (and `distribution_reminders` only if ticked, when the evidence covers it) |
| Dates | `consented_on` = the evidence date you give (default: the cutoff); `recorded_at` = when the run happened |
| Never | a number shared across households, a relative's or neighbour's number, an ambiguous one (they become follow-up items); any tuple (person, number, channel, purpose) with **any** withdrawal; a channel whose number is under an unanswered STOP |

Idempotent: a tuple already granted, or ever withdrawn, is not in the plan, so running again (or another dry run with the same
cutoff) adds nothing.

## Steps

1. **Dry run** (Consent migration page, or `POST /api/consent-migration/dry-run`).
   - Choose the country (the workspace country), the **cutoff date** (never later than today), the evidence text, an optional
     reference and evidence date, and tick the purposes the evidence covers.
   - It **writes no consent and no exception**. It saves the dry run itself (a `dry_run` batch with its fingerprint) and shows:
     existing beneficiaries, eligible, valid numbers, will be granted, already consented, opted out (never touched), no or invalid
     number, not eligible, numbers shared inside one household (granted per person), shared across households, relative's number,
     ambiguous. Every count with a list has a masked CSV download. Numbers are always masked (`+970 59 ••• 4412`).
   - A newer dry run for the same country replaces an earlier one that was never authorized.
2. **Review the exceptions.** Read the lists for *shared across households*, *relative's number* and *ambiguous*. Nothing in them is
   granted by the run; they become follow-up items that staff resolve afterwards (step 6).
3. **Authorize.** In production this needs a separate decision, see "Production" below. Then type `RUN <count>` (the number of
   people and numbers to grant) and press **Run the migration** (`POST /api/consent-migration/run`
   `{ dryRunId, confirm: "RUN <count>", reason? }`).
   - If anything changed since the dry run (people, numbers, consent), the run is refused with `dry_run_stale` and nothing is
     written: run a new dry run and review it again.
4. **Run.** The API only authorizes and queues the job; the worker (`consent.migration` queue) runs
   `app.consent_migration_apply` in one transaction: it writes the `legacy_consent` events and opens the follow-up items. A retried
   job adds nothing. Refresh the batch list: the batch goes *Running* then *Applied*.
5. **Verify** (see below).
6. **Resolve the follow-up items.** For each item a System Admin or Country Manager records the arrangement ("shared family phone",
   "neighbour's phone", ...) and, **per person, grants or declines**. A grant stays inside the batch's purposes and channels and
   skips any tuple with a withdrawal. Nobody is re-registered. (`POST /api/consent-exceptions`.)

## Production

The run endpoint refuses (`403 production_not_authorized`) when `NODE_ENV=production` unless the SSM parameter
`/bms/consent-migration-authorized` is `true`. The parameter is **not** created by code or by the deploy. Only after the dry run
of the real database has been reviewed and the owner has decided to proceed:

```bash
MSYS_NO_PATHCONV=1 aws ssm put-parameter --name /bms/consent-migration-authorized --type String --value true --overwrite
```

Set it back to `false` (or delete it) right after the run. A missing or unreadable parameter means "not authorized" (it fails
closed). The staging and production images both run with `NODE_ENV=production`, so the same flag controls both environments.
**Staging and production must be separate AWS accounts.** The parameter name is fixed, so if both environments share one account, setting the flag for a staging run authorizes production too. Check this before setting it.

The dry run, the list downloads, the batch list and the follow-up screen are not gated.

## Verify

```sql
-- what a batch wrote (counts by source and status)
select source, status, count(*) from messaging_consents where batch_id = '<batch id>' group by 1, 2;
-- nobody who withdrew was granted: expect 0 rows
select g.person_id from messaging_consents g
 where g.batch_id = '<batch id>' and g.status = 'granted' and exists (
   select 1 from messaging_consents w, unnest(w.channels) wc, unnest(w.purposes) wp
    where w.person_id = g.person_id and w.phone_number_id = g.phone_number_id and w.status = 'withdrawn' and w.source <> 'legacy_undo'
      and wc = any (g.channels) and wp = any (g.purposes) and w.recorded_at < g.recorded_at);
-- the follow-up items it opened
select kind, status, count(*) from consent_exceptions where batch_id = '<batch id>' group by 1, 2;
```

The batch list shows granted and withdrawn counts; the audit log has `consent_migration_dry_run`, `consent_migration_run`,
`consent_migration_undo` and `consent_exception_resolved` entries.

## Undo by batch

On the batch row press **Undo this batch** with a reason (`POST /api/consent-migration/batches/:id/undo { reason }`). It
appends `withdrawn` events with source `legacy_undo` for the tuples whose newest event is still this batch's grant, so someone who
withdrew or was granted by another source since is not touched. **Nothing is deleted**: the original grants stay, and a second
undo adds nothing. After an undo those tuples read as withdrawn, so a new run with the same cutoff does not grant them again;
to grant again, staff record consent person by person.

## Imports that carry consent

Mapping the **Messaging consent (evidence date)** column on the Import screen records, for each row with a date, a
`import_evidence` event: that person's own number, WhatsApp + SMS, the three purposes above, `consented_on` = the date in the file.
An empty cell, `no`, or a file without the column records nothing (consent is never assumed). A `yes` without a date, an unreal or
future date, or a date without a phone number is a row error. A channel whose number is under an unanswered STOP is skipped.

## Limits worth knowing

- Resolving a follow-up item is a staff decision per person: it does not re-apply the plan's eligibility rules (household status, deceased). It still never grants over a withdrawal or a STOP, and only for a person who held the number at the cutoff.
- An import row whose number is already held by another household still records its consent: the file is explicit evidence for that person. The migration's shared-number rule does not apply to imports.
- The plan evaluates the STOP check per candidate; dry-run a large country (and read the timing) before the production run.

- A number shared with a person of another **country** counts as shared across households (the plan reads every country's contacts).
- The cutoff day is UTC.
- Households of other statuses (pending, denied, inactive, draft) are not beneficiaries here and are never counted or granted.
