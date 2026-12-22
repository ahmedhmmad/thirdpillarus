# Programs, program settings and the missing review items: plan

**Status: APPROVED by the owner on 2026-12-22, all 10 decisions as recommended ("OK to all").**

**Goal:** match the mockups `Programs.dc.html`, `EligibilityRules.dc.html` (Program settings) and the rest of `NeedsReview.dc.html`.

**Why it is separate from the mockup-match branch:** these screens show data the system does not store today. They need new database fields, a nightly job and rules about money.

**Spec:** `docs/plans/2026-12-07-third-pillar-bms-design.md`. Working rules: `AGENTS.md`.

## What exists and what is missing

| Mockup | Today |
|---|---|
| Program name, status, partners, suggestion rules, test against a family | Stored and working |
| Category, label colour, "aid is given to" family or each child | Not stored |
| Frequency beyond monthly / one time | Only `programs.one_off` |
| Per country: amount, slots, start and end month | Not stored |
| Distribution schedule | Not stored; every distribution is created by hand |
| Outside aid review (yearly) | Outside aid is stored, but not when it was last reviewed |
| Program suggestion in Needs review | Suggestions show only inside a family's Program fit |
| Application needed (an adult child needs their own application) | Not stored |
| Call needed: Log call | A "Message problem" item exists, without a call record |

## Decisions for the owner

Each has a recommendation. "OK to all" is enough.

1. **Amounts are a suggestion, not a limit.** The program's amount fills in the new distribution form and staff can change it. *Recommended*, because the mockup itself shows "or custom" and "Set per distribution".
2. **Slots warn, they do not block.** At 260 of 260, approving shows "All 260 places are taken" and offers the waiting list. *Recommended.*
3. **"Paused" stays out,** as you decided for 5a. The mockup's footnote still lists it.
4. **The schedule only creates Pending distributions.** It never sets one to Scheduled, so it never sends a message. *Recommended*, and it is what the mockup says.
5. **An automatic distribution includes only approved families with an active enrollment.** Same rule as distributions made by hand.
6. **If the default location is closed or the program is inactive, nothing is created.** Country Managers get a notification that says why. *Recommended.*
7. **"Each eligible child"** creates distributions with one row per child, which distributions already support (`unit = 'person'`). Existing enrollments are not changed.
8. **Only System Admins edit program settings.** Country Managers and Case Workers see them read-only, as today.
9. **Outside aid is reviewed every 12 months,** counted from the last review, or from approval if there was none. The item appears 30 days before.
10. **"Application needed" is added by staff** from the family profile, with a note. The system does not guess it from age. *Recommended:* a wrong guess would tell staff to split a family.

### Follow-up decisions (owner, 2026-12-22)

11. **Country Managers see programs read-only by default** (`programs_view`). A System Admin can add `programs` for one person.
12. **The first night stays quiet.** The yearly review shows every current match, the quiet ones too, and a backlog per country lists approved families that match a program they are not in. It links to Program fit and notifies nobody.
13. **Never suggest** a program the family is enrolled in, on the waiting list for, or was told "Not now" for.

## Tasks

New migrations start at **0092**: draft PR #39 uses 0090 and 0091. Each task starts with a failing test and ends with a commit.

### Task 1: store program settings
- Migration 0092:
  - `programs`: `category` (cash, medical, housing, sponsorship, events), `label_colour` (eight named colours), `aid_unit` (`household` or `person`, default `household`);
  - `program_countries`: `frequency` (one_time, monthly, quarterly, every_six_months, yearly), `amount_minor`, `currency`, `slots` (empty means variable), `start_month`, `end_month`.
- `frequency` is filled from `one_off`. `one_off` stays, because Log assistance reads it, and is kept in step when the frequency is saved.
- API: read and save settings per program and country, audited.
- Tests: a Case Worker's save is refused with who can act; money is in minor units; one country's settings never change another's.

### Task 2: the Programs page
- Country pills with counts; the table from the mockup (program, frequency, amount, slots, runs, suggested by, partners, status, Settings); Tags and Audit log buttons; New program.
- By program shows the amount on its line: "Monthly · $150 · Gaza".
- Tests: read-only for a Case Worker; no amount shows "Set per distribution".

### Task 3: the Program settings page
- Country pills, program picker, the settings card, Funded by, label colour with preview, "Aid is given to", rules, and the test panel on the right.
- Label colours are used on program tags in the beneficiary list and profile, and pass the contrast check.
- "Duplicate program" copies settings and rules, never enrollments.

### Task 4: the distribution schedule
- Migration 0093: `distribution_schedules` (program, country, repeat, first month, day, start and end time, location, amount, fund rule, late days, days before, add active families, on or off) and a unique key on schedule and date, so a rerun cannot create the same distribution twice.
- A nightly job creates the Pending distributions that are due, through the same code as the form.
- The settings page lists the next four.
- Tests: running twice creates one; day 31 in a short month uses the last day; the country's time zone decides the date; a closed location creates nothing and notifies; no message is queued.

### Task 5: outside aid review
- Migration 0094: `households.outside_aid_reviewed_on`, and the review kind `outside_aid`.
- A nightly job opens an item 30 days before it is due. Actions: "Open outside aid" and "Reviewed · no changes".
- Tests: one open item per family; closing it moves the next date by 12 months.

### Task 6: program suggestion and application needed
- Migration 0095: review kinds `program_suggestion` and `application_needed`.
- A suggestion opens an item when a family newly matches a program's rule. Approve, waiting list and deny use the existing enrollment decisions, including "nobody approves a family they registered".
- Application needed: "Start application" opens a new intake; "Share application link" opens the invite panel.
- Tests: a denied suggestion does not come back until the family's facts change.

### Task 7: log a call
- Migration 0096: `call_logs` (family, staff member, time, reached or not, note).
- The item shows the family's next distribution (date, time, place, what to bring) and a "Log call" panel. "Reached" closes the item; "not reached" keeps it open with the attempt shown.
- Tests: the note never appears in an audit export or a message; another country's staff cannot read it.

## Order and checks

- Tasks 1 to 3 can go live together, then 4, then 5 to 7 in any order.
- Each task: typecheck, lint, wording check in both languages, its API and browser tests, and screenshots in Arabic and English.
- Task 4 needs one check on staging before production: the first night's run, looked at by a person.

## What could go wrong

- **The schedule creates a distribution nobody wanted.** It is Pending, sends nothing and can be cancelled.
- **Two frequency fields disagree.** One save writes both, and a test compares them.
- **Many suggestions at once** when a rule changes. The job opens at most one item per family and program, and the first run on existing families is started by hand.
