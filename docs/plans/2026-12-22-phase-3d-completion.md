# Phase 3d completion: decisions and contract

**Spec:** `2026-12-07-third-pillar-bms-design.md` §5, §6, §9. **Plan it completes:** `2026-12-18-bms-phase-3d-field-extended.md`.

On 2026-12-22 the draft was merged with `main` and reviewed. The review confirmed about 60 defects. This file fixes the rules used to correct them, and the contract between the server, the phone app and the web. Where a rule was not already in the spec or an owner decision it is marked *(builder's call)*.

## Rules

### Connection modes
1. **Order:** online, then the hub, then fully offline. No answer from one mode moves to the next.
2. **Hub not required** (Egypt by default): when the hub cannot be reached, the handover is saved fully offline, as the spec says.
3. **Hub required** (Gaza and the West Bank by default): when the hub cannot be reached, a supervisor enrolled on that phone approves working without it, with their PIN. One approval covers that distribution on that phone until the hub or the server answers again. Every handover saved under it names the supervisor and is written to the audit log. *(Builder's call: the spec makes fully offline the last resort and gives supervisors this PIN; stopping aid because one phone died is not in the spec.)*
4. **The hub syncs first when the internet returns:** a phone that used the hub keeps asking it until it reports that nothing is waiting to be sent, then goes back to the server. If the hub cannot be reached, the server decides.
5. **The hub sends each accepted handover at once** when it has internet.
6. **The current mode is always on screen:** Online, Local network or Offline.
7. A refusal always says the real cause and who can act. "The hub did not answer" is never used for an expired credential, a wrong clock, an old list or a missing assignment.

### One handover, one record
8. An attempt is written to the phone's database **before** it is sent anywhere, with its UUID and exact body. Until a definite answer, the next Save for that family resends the same UUID, body and files, also after the app was closed.
9. The files of an attempt without a definite answer are never deleted because the server does not know the handover yet.
10. The hub answers "accepted" again for the same UUID, family and staff member. An "already collected" that names the phone's own UUID is a success.
11. A second collection stopped by the hub is written to `scan_log`, as every other blocked attempt.

### Hub phone
12. **Hosting survives the app lock.** While hosting, the screen stays on. If hosting stops, the phone says so and offers to start it again. It stops by itself only on sign-out, wipe, a country change, or when the distribution closes or gets another hub.
13. An expired server session does not stop the hub inside the 72-hour offline limit; it asks the lead to sign in again.
14. **Takeover:** a hub that released itself is replaced as before. A hub phone that is dead, lost, revoked or no longer assigned is replaced by an assigned lead, online, with an enrolled supervisor's PIN and a written reason. The old hub's saved handovers are still accepted later and go to review. *(Spec §6: "A backup phone can take over with a supervisor's approval".)*
15. Registrations are kept as history, never overwritten.

### Staff
16. **Staff can be assigned to every distribution**, not only held-zakat ones. At least one is still needed only for held zakat. For other distributions the list decides who can use the hub and the PIN; it does not limit who may record online.

### Supervisor PIN
17. Enrolling again on the same phone with the right PIN succeeds. A supervisor can replace their own PIN online; every phone must then enrol again.
18. Five wrong tries lock the PIN on that phone (spec). Fifteen wrong tries by one person across phones lock it for that person. *(Builder's call.)*
19. A supervisor who lost the permission, or the assignment, no longer counts: the handover is saved and goes to review.

### Money
20. Aid already given offline is never refused at sync for a failed check. It is saved with `needs_review`; a likely repeat is saved with the duplicate flag. Only an unknown person, a family that is not on that list, another program or a changed replay is refused.
21. A held-zakat handover waiting for a decision has these outcomes: approve (Country Manager) then post (Finance), reject (either), or move to sadaqah (Country Manager). A second collection must first get its collected-twice decision; until then nothing else is offered.
22. "Move to sadaqah" and "reverse" need Finance only when a journal was posted for the event (spec §5).
23. Paying out or spending a held balance takes waiting handovers into account.
24. A reversed event leaves Needs review.

### Files
25. Family photos and documents taken at a handover can be opened on the web by staff with the `records` permission. Each opening is written to the audit log, like every other document.
26. All receipt files, including signatures, are encrypted on the phone.

## Contract

**Sync collection item** (`SyncCollectionSchema`, `packages/shared/src/schemas/field.ts`): new optional `hubBypassBy` (UUID of the supervisor who approved working without the hub). The existing `supervisorId` still means the other-station approval.

**Sync assistance item:** new optional `deviceTime` (ISO, UTC). Result flags may be `needs_review`, `duplicate` and `clock_gap`.

**Changes feed:** a collected recipient carries `collectionId`. The top level carries `hub`: `{ "deviceId", "fingerprint" }` or `null`. A phone whose list names another hub stops hosting and asks staff to download the list again.

**Package first chunk:** no `hub` when it was released, replaced or cannot host. New `hubState`: `ready`, `none` (no hub registered), `not_assigned` (this person is not on the staff list).

**`POST /api/field/distributions/:id/supervisor-pin/takeover`:** body gains optional `lost: { "reason": string }`. `previous` is optional when `lost` is given.

**`POST .../supervisor-pin`** with `{ "replace": true }` replaces the caller's own PIN. Without it, an existing PIN answers `pin_issued`.

**`POST /api/auth/queue-exchange`** refuses with `device_revoked`, `device_wipe` (only when the phone is the caller's) or `queue_signin_denied`.

**`POST /api/assistance-events/:id/held-review`:** decisions `approve`, `post`, `reject`, `move_to_sadaqah`. Refusal codes: `held_review_state`, `held_duplicate_open`, `held_not_eligible`, `held_no_wakalah`, `held_same_approver`, `insufficient_balance`, `account_closed`, each with a message and texts in both languages.

**`GET /api/distributions/:id/collections/:collectionId/files/:kind`** (`family_photo`, `document`): `records` permission, returns `{ "url" }` for five minutes and writes `document_view`. `collectionFileLinks` returns only the signature and thumbprint, plus `attachments: ["family_photo", ...]` naming what exists.

**Payout refusal:** `held_handovers_waiting` with `{ "count" }`.

**Hub protocol (phone to phone):** answers `accepted`, `replay`, `already_collected` (`id`, `staff`, `at`, `station`), or `refused` with `code`: `hub_credential_expired`, `hub_clock_wrong`, `hub_list_old`, `hub_not_assigned`, `hub_supervisor_unknown`, `hub_card_not_valid`, `hub_record_invalid`. Every answer carries `pending`, the number of handovers the hub still has to send. A `check` request returns whether a family has collected, without recording anything.

## Not in this phase

- **Family intake on the phone:** the spec lists it under phase 4 and no plan covers it. It needs its own plan.
- **iPhone builds and tests:** need a Mac.
- **Tests on real phones:** see `2026-12-20-field-device-test-results.md`.
