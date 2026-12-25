# Family registration in the phone app: implementation plan

> **For agentic workers:** work task by task, test first, one commit per task. Steps use checkbox (`- [ ]`) syntax. This plan holds contracts, files, tests and assertions. It holds no function bodies on purpose.

Date: 2026-12-25. Branch: `feat/field-intake`. Status: **built; the hand test on a real phone (Task 15) is open.**
Spec: `2026-12-07-third-pillar-bms-design.md` §4 (families), §6 (field app), §9 (security).
Depends on: the wakalah wording branch (migration `0112`, `GET /api/wakalah/wording`, `requireWordingInUse`). Merge it first.

---

## 1. Summary in plain language

**What staff get.** Anyone who may register families on the web (`intake`) can also do it on the phone, with or without internet. The form asks the same questions as the staff form on the web, one short step at a time. The person can sign with a finger, give a thumbprint, or agree in front of two witnesses. The worker can photograph identity papers and other documents.

**Without internet.** While online, the phone downloads a small "registration kit": the form settings, the wakalah text, the privacy notice and the list of document types. It is good for 72 hours, the same as the offline sign-in. The worker can keep several unfinished registrations and return to any of them. Every change is saved at once, encrypted.

**Sending.** A finished registration joins the queue the phone already has for handovers. It is sent when there is internet, and sending it twice never makes two families. Photos and signatures follow. Once the server has the registration, the phone deletes the answers. Each photo is deleted when it has arrived.

**Review.** Every family from a phone waits for review, exactly as from the web. Whoever registered it cannot approve it. If the family looks like one already registered, the server still accepts it, and the **reviewer** sees the likely matches. The worker is told nothing about other families. The public application already works this way.

**Problems.** If the server refuses a registration, it stays on the phone, on the queue screen, with the reason and a button to open and correct it. If the phone must delete something the server never confirmed (14 days without a change, a wipe, or a locked country), it says so and names who to tell.

**Not in the first version.**
- "Program fit" stays on the web. It needs live program rules and is a separate page there too.
- The zakat questions **are** asked, because the server requires them. The phone shows no eligibility result.
- Correcting a registration after it was accepted is done on the web.

**For the owner to know** (each has a default, so nothing waits):

| # | Question | Default in this plan |
|---|---|---|
| 1 | A new wakalah text is approved while a phone is offline, and a family then signs the old one. Accept it? | **No.** The rule is "the version in use when the person signed". The registration returns to the worker, who reads the new text and takes the consent again. The other answers are kept. This can mean a second visit, so approve new texts when teams are online. |
| 2 | Should the worker be told that a family may already be registered? | **No, the reviewer is.** A phone that answers "this ID is known" could be used to test ID numbers. |
| 3 | Spec §6 says intake is "Online only". | This plan replaces that with offline-first (Task 1 edits the spec). |

---

## 2. Decisions and reasons

### Download

| # | Decision | Why |
|---|---|---|
| D1 | One download per country, the **intake kit**, from `GET /api/field/intake/kit`. | One request and one age. Intake-only staff cannot read `GET document-types` today, so the kit carries the types. |
| D2 | The kit sends form questions **already resolved** (label, required, conditional), not raw overrides. | The phone then needs no copy of `forms/catalog.ts`. |
| D3 | The kit sends the privacy notice and messaging consent wordings with their versions. | The text shown and the version recorded can never disagree, even in an old app. |
| D4 | **No location list.** Governorate and area are free text on the web form. | Nothing to download. |
| D5 | A new registration can be started, and consent taken, only with a kit **at most 72 hours old**. Finishing needs no fresh kit once every consent is taken. Refresh: at sign-in, when intake opens, and every 10 minutes while online, for every country with a kit, draft or registration on the phone. | One limit to explain, the same as the offline sign-in. A registration that is complete is never held back. |
| D6 | A draft keeps the **form settings** it was started with. **Consent** is always taken on the newest kit's texts, and the versions shown are stored with it. | The server accepts archived form versions. It accepts a replaced wakalah text only for a signature given before the replacement. |

### On the phone

| # | Decision | Why |
|---|---|---|
| D7 | Drafts live in a new table `intake_drafts` in the encrypted database. Finished ones become rows of the existing `queue`. | Sending, backoff, recovery sign-in, sign-out and the queue screen already work on `queue`. |
| D8 | Saved 500 ms after the last change, on every step change, and when the app goes to the background. | The app lock closes every screen after 2 minutes in the background. |
| D9 | Several drafts, each owned by one user. Another user of the phone sees only a count and the owner's name. | Shared phones exist. |
| D10 | Full ID numbers and medical answers are in the encrypted database only, never in logs, file names or the queue label. Medical questions appear only if the kit says the user holds `medical`; a newer kit that says no deletes the medical answers of unfinished drafts, with a message. Both are deleted when the server accepts. | Shortest life that still allows offline work. |
| D11 | All registration photos and signatures use the existing sealing (`sealAttachment`, AES-256-GCM) under `receipts/<intakeId>/`. | The wiper already deletes that folder. |
| D12 | Camera only: no gallery, no PDF. At most 2 MB each, up to 60 files. The camera app writes its picture in the clear to the app's cache; it is read and deleted at once, and what a killed app left behind is deleted at the next start (Task 11). Several photos of one type are allowed. | Existing camera and resizer. An ID card has two sides. |
| D13 | A finished registration cannot be edited while it waits. | The server may already hold it although the answer was lost. After a refusal it can be opened again. |

### Consent

| # | Decision | Why |
|---|---|---|
| D14 | Same consents as the web: each person agrees, both acknowledgements are ticked, and a wakalah and messaging boxes are per person. | Settled rule. |
| D15 | A wakalah by signature or thumbprint **must** carry the image, taken from the signer. Verbal consent needs two witness names and no image. | On the web only the method is recorded. On the phone the evidence is available, so it is kept. |
| D16 | One signature covers the signer and the minors they sign for. | The server already records the head as signer for minors. |
| D17 | Three changes clear the affected signatures, with a message: the signer's wakalah terms; an answer that gives someone another signer; and a new wakalah text whose `approvedAt` is **not after** `signedAt`. If the text was approved after everyone had signed, the consent stays; if one more consent is then needed, all are taken again on the new text. | A signature must belong to the text that was read, and a valid one must not cost a second visit. |
| D18 | `signedAt` is when the last consent was given. The server uses that day for ages, the wakalah start date and the wording check. A day is always the **UTC** day, on the phone too, as in the shared code. | A registration sent two days later must give the same result. |

### Sending

| # | Decision | Why |
|---|---|---|
| D19 | A new item type **`intake`** in `POST /api/field/sync`. No new submit route. | Reuses device binding, recovery sign-in, blocked phones, old app versions and locked countries. |
| D20 | The client UUID **is** `intake_submissions.id`. Existing and submitted by the same user means `replay`, with the stored flags. **This is checked before the permission, the content and the wording.** | Permanent idempotency; the header store lasts only 7 days. If a later refusal could hide an earlier acceptance, the worker would correct and resend a registration whose changes are then silently dropped. |
| D21 | Each intake travels **alone in its batch**. Every round, retries included, sends the other items and their ready files first. A batch refused as a whole with 400, 413 or 422 marks only that intake `rejected` (`sync_item_invalid`), and sending goes on. | Today the sender resends a failed batch **first**, stops at the first failure and then skips the files, so one bad form would block every handover. The JSON body limit is Nest's default of 100 KB. |
| D22 | Files are declared in the item and uploaded after acceptance (presign, PUT, complete). | Same order as handovers. |
| D23 | Duplicates never refuse a phone registration. | `GET /api/review/:id/duplicates` already computes the matches for the reviewer, as for public applications. |
| D24 | If the sender may no longer write medical answers, the family is registered **without** them, flagged `medical_not_saved`, and shown to worker and reviewer. | Better than a registration stuck for good. |
| D25 | A document type switched off since the kit was downloaded is still accepted. | The worker could not know. |
| D26 | The **hub does nothing** with registrations. | They carry IDs and medical answers, and there is no double-collection risk to prevent. |

### End of session, wipe, lock

| Situation | Finished, not sent | Unfinished draft |
|---|---|---|
| **Sign-out** | Sent first. If it cannot be sent: stay, or delete after a clear warning (existing screen). | Counted in the same warning. |
| **Session over 72 h** | Kept. Sent after the next sign-in, or by queue-only sign-in. | Kept. Opens after a normal sign-in. |
| **Queue-only sign-in** | Registration and files are sent. Refusals show no details. | Not shown. |
| **Another person signs in** | Kept; only the owner sends it. | Kept; only the owner opens it. |
| **Phone removed or wiped** | Last send, accepted and flagged for review, then wiped. Anything not sent is counted. | Deleted and counted. |
| **Country locked** | Last send, accepted and flagged `country_locked`, then deleted. If it failed: a `lost` entry. | Deleted, with a `lost` entry. |
| **Permission or role taken away** (country open) | Refused with `permission_denied`. Kept; *Send again* works if it is given back. | Kit deleted; the draft cannot be opened. Kept until the 14 days end, in case it is given back. |
| **14 days after the last change** | Deleted, with a `lost` entry. | Same. A notice appears from day 10. |
| **Accepted, files not uploaded** | Files go with every send, as above. Lock, wipe or 14 days after acceptance: deleted, with an entry that says files are missing. | |
| **Old app version** | Still accepted: the sync and file routes stay open. | Kept. No new registration until the app is updated. |

A `lost` entry holds the date, the owner and the country, and nothing about the family. It never claims that the server does not have the registration: the answer may have been lost.

### Validation without a second set of rules

- The server's `makeValidatedIntakeSchema` remains the only authority.
- The phone has a Dart mirror, only so the worker hears of a mistake while the family is present.
- One file, `packages/shared/src/intake-vectors.json`, pins both. Each case holds a form, form settings, a day, and the expected payload, problems and signers.
- The web tests run the web's `toPayload` and `validateForm` on it. The shared tests run the schema and `splitFamilyUnits`. The Dart tests run the mirror. A rule changed on one side fails the build.

---

## 3. Contract

### 3.1 Shared (`packages/shared/src/schemas/field-intake.ts`, exported from `schemas/index.ts`)

```ts
export const INTAKE_KIT_MAX_AGE_HOURS = 72;
export const INTAKE_FILE_KINDS = ['consent_signature', 'consent_strokes', 'consent_thumbprint', 'document'] as const;
export const INTAKE_FLAGS = ['device_revoked', 'staff_deactivated', 'country_locked', 'clock_gap', 'medical_not_saved'] as const;
export const MAX_INTAKE_FILES = 60;

type IntakeKit =
  | { wipe: 'lockdown' }
  | {
      wipe: null;
      issuedAt: string;                 // server time, ISO with offset
      countryId: string; countryCode: string; phoneCode: string; currency: string;
      holdsMedical: boolean;
      form: { version: number | null; questions: Record<string, ResolvedQuestion> };
      wakalah: { label: string; textEn: WakalahText; textAr: WakalahText; approvedAt: string | null };
      privacyNotice: { version: string; textEn: string; textAr: string };
      messaging: { version: string; whatsapp: { textEn: string; textAr: string }; sms: { textEn: string; textAr: string } };   // the payload has one wordingVersion for both
      documentTypes: Array<{ id: string; nameEn: string; nameAr: string }>;   // active, area 'general'
    };

type IntakeFileDecl = {
  id: string;                           // client UUID
  personKey: string;                    // max 64
  kind: (typeof INTAKE_FILE_KINDS)[number];
  documentTypeId?: string;              // required for 'document', refused for the others
  sha256: string; size: number;         // 1..2_097_152
  contentType: 'image/png' | 'image/jpeg' | 'application/json';
};

type IntakeSyncItem = {
  type: 'intake';
  countryId: string;
  intake: {
    id: string; signedAt: string; formVersion: number | null;
    payload: Record<string, unknown>;   // the IntakeInput shape, plain idNumber allowed
    files: IntakeFileDecl[];            // max MAX_INTAKE_FILES
  };
};

type IntakeFilePresign  = { fileId: string; sha256: string; size: number; contentType: string };
type IntakeFileComplete = { fileId: string };
```

Sources: the intake form shows the wakalah's `statement` field (the other fields belong to the one-person form). The privacy text is `intake.consent.privacyText`; its version moves from the web's `model.ts` to `packages/shared`. The messaging texts are `STAFF_INTAKE_WHATSAPP_WORDING` and `STAFF_INTAKE_SMS_WORDING`.

Zod names: `IntakeKitSchema`, `IntakeFileDeclSchema`, `IntakeSyncItemSchema`, `IntakeFilePresignSchema`, `IntakeFileCompleteSchema`.

Content type by kind: `consent_signature` PNG, `consent_strokes` JSON, `consent_thumbprint` and `document` JPEG.

Changes to existing contracts (additive only):
- `SyncItemSchema` gains `IntakeSyncItemSchema`. This item has no `distributionId`.
- `SyncEnvelopeSchema.type` gains `'intake'`, with `countryId` and `intake: { id }` (UUIDs) required for it.
- `SYNC_FLAGS` gains `'medical_not_saved'`. Every other intake flag is reported to the phone as `needs_review` or `clock_gap`.
- `makeValidatedIntakeSchema(countryPhoneCode?, resolved?, sealedIdKeys?, asOf?: Date)`. The default stays today. `asOf` must reach `WakalahTermsSchema` and `checkEvacuation`, which read today's date themselves. `splitFamilyUnits` already takes it.

### 3.2 Routes

| Route | Guard | Success | Refusals |
|---|---|---|---|
| `GET /api/field/intake/kit` (`x-country-id`) | `@Permission('intake','country',{ whileLocked: true })`, `FieldClientGuard`, `no-store` | 200 `IntakeKit`. Locked country: `{ wipe: 'lockdown' }`. | 403 `permission_denied`, `device_not_registered`, `device_revoked`; 410 `device_wipe`; 426 `app_update_required` |
| `POST /api/field/sync`, item `intake` | unchanged (`queue`) | `accepted`, `replay` | see 3.3 |
| `POST /api/field/intake/files/presign` | `@Authenticated @FieldMode('queue') @QueueAccess('receipt')` | 201 `{ url, expiresAt }` | 409 `file_not_expected`, `file_mismatch`, `file_already_uploaded`; 403 `queue_signin_denied` |
| `POST /api/field/intake/files/complete` | same | 200 `{ ok: true }`, also on repeat | 409 `file_not_expected`, `file_mismatch` |
| `GET /api/persons/:id/wakalah/:wakalahId/evidence` | `records`, country | 200 `{ files: [{ kind, status: 'waiting' \| 'received', url: string \| null }] }`; never lists strokes | 404 |

A queue-only sign-in reaches a file only if the file's **intake id** is in the session's `queue_items`.

### 3.3 Item refusals (result `rejected`; the item stays on the phone)

| Code | Params | What the worker is told |
|---|---|---|
| `intake_answers_invalid` (new, 422) | `problem`: path and issue code, never a value | Open the registration and check the marked answers. |
| `intake_evidence_missing` (new, 422) | `count` | A signature or thumbprint is missing. Open it and take the consent again. |
| `intake_kit_unknown` (new, 403) | none | This phone never downloaded the form for this country. Connect, open Register a family, send again. |
| `wakalah_wording_changed` | `current`, `sent` | The text changed before this was signed. Read the new text and take the consent again. |
| `form_version_unknown` | `version` | Connect, then open and finish it again. |
| `consent_missing` | none | Someone has not agreed. |
| `invalid_id_number` | none | An ID number is not valid. |
| `invalid_document_type` | none | A document type cannot be used here. |
| `permission_denied` | existing | Names the permission and who gives it. |
| `sync_item_invalid` | existing | Also used when the id belongs to another user's submission. |

Every code needs `errors.<code>` in both languages. Today `form_version_unknown`, `consent_missing`, `invalid_id_number` and `invalid_document_type` have none there. The existing refusals carry other params (`personKeys`, `memberKey`); the sync item answers only the params above.

### 3.4 Server database: one new migration

Use the next free number after `0112`; written here as `0113_field_intake.sql`. **Check `main` first: other branches are adding migrations now.**

**`field_intake_kits`**: which phone got a kit for which country. It proves reach after the person loses the country or the country is locked.

| Column | Type |
|---|---|
| `id` | uuid pk |
| `country_id` | uuid not null → countries |
| `device_id` | uuid not null → devices |
| `user_id` | uuid not null → users, default `app.setting_uuid('app.user_id')` |
| `first_issued_at`, `issued_at` | timestamptz not null default now() |
| unique | `(device_id, user_id, country_id)` |

**`intake_submissions`** gains `device_id uuid → devices` (null for web and public), `signed_at timestamptz`, and `flags text[] not null default '{}'` with a check against `INTAKE_FLAGS`.

**`intake_files`**

| Column | Type |
|---|---|
| `id` | uuid pk (from the phone) |
| `country_id` | uuid not null |
| `submission_id` | uuid not null → intake_submissions |
| `person_id` | uuid not null, composite FK `(person_id, country_id)` → persons |
| `kind` | text, check `INTAKE_FILE_KINDS` |
| `document_type_id` | uuid → document_types; not null exactly when `kind = 'document'` |
| `wakalah_ids` | uuid[] not null default '{}'; the rows this evidence signed |
| `sha256`, `size`, `content_type` | checks as in `collection_files` |
| `s3_key` | text not null unique |
| `created_at`, `uploaded_at` | timestamptz |

Keys: `docs/<country>/<person>/<fileId>` for documents, `intake/<country>/<submission>/<fileId>` for consent evidence.

Rules, as `collection_files` in `0050`:
- FORCE RLS and `country_scope` on both new tables, plus the audit trigger.
- `app_api` may select and insert `intake_files`, never update it.
- A guard trigger lets only `uploaded_at` move, once. No delete, no truncate.
- Mask `sha256`, `s3_key` and `document_type_id` in the audit.
- FORCE RLS binds the definer functions' owner too: add the `app_owner` policies they need, as `0050` does. `intake_submissions` has none today; it needs a select policy.

Functions (definer, `search_path = pg_catalog, pg_temp`, granted to `app_api` only):
- `app.issue_intake_kit(p_country uuid, p_device uuid) returns timestamptz`
- `app.field_intake_country(p_country uuid, p_device uuid) returns table (first_issued_at timestamptz, issued_at timestamptz)`: the caller's own kits only
- `app.field_intake_file_country(p_file uuid, p_device uuid) returns uuid`: the caller's own submission from this phone only
- `app.complete_intake_file(p_file uuid, p_sha256 text, p_size integer) returns boolean`: raises `BR409 file_not_expected` or `file_mismatch`

### 3.5 Phone database: schema version 10

```
intake_kits     countryId TEXT pk · ownerUserId TEXT · kitJson TEXT · issuedAt DATETIME (server) · fetchedAt DATETIME (phone)
intake_drafts   id TEXT pk (UUID) · ownerUserId TEXT · ownerName TEXT · countryId TEXT · countryCode TEXT
                formJson TEXT     (the kit's `form` at the start)
                answersJson TEXT  (IntakeForm)
                step TEXT · label TEXT (head's name) · consentJson TEXT? (wakalah, privacy and messaging versions shown)
                signedAt DATETIME? · createdAt DATETIME · updatedAt DATETIME · finishedAt DATETIME?
session         + intakeCountryIds TEXT default '' · + distributionCountryIds TEXT? (null: not known, treated as today)
files           no new column. Intake rows: collectionId = intake id, kind = 'intake:<fileId>', distributionId = ''
queue payload   { type: 'intake', countryId, countryCode, ownerName, label, intake: {…3.1…} }
```

States:
- **Draft** (`finishedAt` null) → **finish**: one transaction sets `finishedAt` and inserts the queue row.
- **Accepted or replay**: one transaction deletes the draft row, cuts the queue payload to `{type, countryId, countryCode, ownerName, intake:{id, signedAt}}` (no name), and moves the files from `pendingHandover` to `ready`. The sent row is deleted 14 days later, or with its files (see the table).
- **Rejected**: the files stay `pendingHandover`. *Open and correct*: one transaction deletes the queue row and clears `finishedAt`. The id and the consent stay the same. *Send again* (the existing `resend`) is the button for `permission_denied` and `intake_kit_unknown`, where there is nothing to correct.

### 3.6 Strings

New group `field.intake` in both language files. The `intake` group is added to `FIELD_NAMESPACES` in `scripts/export-arb.ts` and `FIELD_ROOTS` in `scripts/check-i18n-keys.ts`, so labels and error texts are reused (Task 8). `intake.submitted` uses a plural form that the exporter does not describe; leave that one key out. Base strings:

| Key | English | Arabic |
|---|---|---|
| `field.intake.title` | Register a family | تسجيل أسرة |
| `field.intake.new` | Start a new registration | بدء تسجيل جديد |
| `field.intake.drafts` | Not finished | غير مكتملة |
| `field.intake.kitOld` | The form on this phone is more than 72 hours old. Connect to the internet to load it again, then continue. What you entered is kept. | مضى على الاستمارة في هذا الهاتف أكثر من 72 ساعة. اتصل بالإنترنت لتحميلها من جديد ثم تابع. ما أدخلته محفوظ. |
| `field.intake.kitNone` | Connect to the internet once to load the form. After that you can register families offline. | اتصل بالإنترنت مرة واحدة لتحميل الاستمارة. بعدها يمكنك تسجيل الأسر دون اتصال. |
| `field.intake.saved` | Saved on this phone | حُفظ في هذا الهاتف |
| `field.intake.finish` | Finish and send | إنهاء وإرسال |
| `field.intake.waiting` | Saved. It is sent when the phone is online. | تم الحفظ. يُرسل عند اتصال الهاتف بالإنترنت. |
| `field.intake.sent` | Sent. It is waiting for review. | أُرسل، وهو بانتظار المراجعة. |
| `field.intake.fix` | Open and correct | فتح وتصحيح |
| `field.intake.textChanged` | The wakalah text has changed. Read the new text to each person and take the consent again. Your other answers are kept. | تغيّر نص الوكالة. اقرأ النص الجديد على كل شخص وخذ الموافقة من جديد. بقية إجاباتك محفوظة. |
| `field.intake.medicalNotSaved` | Sent without the medical answers: you no longer hold the medical permission. Tell a Country Manager so they can be added. | أُرسل دون الإجابات الطبية لأنك لم تعد تملك الصلاحية الطبية. أبلغ مدير المكتب لإضافتها. |
| `field.intake.expires` | This phone deletes it on {date}. Finish and send it before then. | يحذفه هذا الهاتف في {date}. أكمله وأرسله قبل ذلك. |
| `field.intake.lost` | A registration from {date} was deleted from this phone before the server confirmed it. Ask a Country Manager to check whether it arrived. If it did not, register the family again. | حُذف من هذا الهاتف تسجيل بتاريخ {date} قبل أن يؤكد الخادم استلامه. اطلب من مدير المكتب التحقق من وصوله. إن لم يصل، سجّل الأسرة من جديد. |
| `field.intake.filesLost` | The registration of {date} was sent, but some of its photos or signatures were deleted from this phone before they were sent. Tell a Country Manager. | أُرسل التسجيل بتاريخ {date}، لكن بعض صوره أو توقيعاته حُذفت من هذا الهاتف قبل إرسالها. أبلغ مدير المكتب. |

---

## 4. Tasks

Global rules for every task:
- Migrations 0001–0112 are frozen. No new dependency is needed.
- Every string goes into both language files by targeted replacement, then `npx -y pnpm@9 field:arb`.
- Test data only. No answer, ID number or medical text in any log or error parameter.
- API and database suites: `npx vitest run --project api|db --maxWorkers=2 <filter>`, one at a time, through the lock script.
- Phone: `dart run build_runner build`, `dart format --set-exit-if-changed .`, `flutter analyze`, `flutter test`.
- The PR notes the changes in `packages/shared`, `db/migrations` and the OpenAPI output.

### Part A: server

#### Task 1: contract, vectors and spec

**Files:** create `packages/shared/src/schemas/field-intake.ts`, `field-intake.test.ts`, `packages/shared/src/intake-vectors.json`, `intake-vectors.test.ts`, `apps/web/src/features/intake/intake-vectors.test.ts`. Modify `schemas/field.ts`, `schemas/families.ts` (`asOf`), `schemas/index.ts`, the web's `model.ts` and `Consent.tsx` (privacy version from shared), and spec §6.

Vector shape: `{ name, today, phoneCode, currency, includeMedical, questions, form, payload, problems: [{ path, key }], signers: { [personKey]: signerKey } }`.

At least these cases: each family type valid; each `intake.err.*` key once; a question made optional and one made required; income blank after Yes; evacuation date missing, in the future, and given without evacuation; Arabic and Persian digits in phone, ID and amounts; the Arabic decimal separator; more decimals than the currency allows; local and international phone numbers; a married child of 15 or more forming a unit; parents with their own unit; caretaker father and mother status; a wakalah end date on `today` and one day before; verbal consent with one witness; a birthday on `today` turning 18.

- [ ] Tests: `the web builds the expected payload for every vector`; `the web reports the expected problems for every vector`; `the schema accepts exactly the vectors with no problems`; `splitFamilyUnits gives the expected signer for every minor`; `a document file needs a documentTypeId and other kinds refuse one`; `an intake item needs no distributionId, the others still do`; `asOf moves the past and future checks`.
- [ ] Spec §6: the "Intake" row becomes "Offline-first. Drafts and finished registrations are kept encrypted and sent when online; the server decides everything again." Link this plan.
- [ ] Commit `feat(shared): contract and test vectors for phone intake`.

#### Task 2: migration

**Files:** create `db/migrations/0113_field_intake.sql`, `db/field-intake.test.ts`.

- [ ] Tests: RLS is enabled and forced on both tables; another country's rows are invisible; `app_api` cannot update `intake_files`; `uploaded_at` moves once; delete and truncate are refused; a wrong hash or size raises `BR409`; completing twice answers true; `app.field_intake_country` returns nothing for another user or phone; `app.field_intake_file_country` likewise; both tables write audit rows and the masked columns are masked; an unknown flag is refused; existing submissions keep `flags = '{}'`; `app_public`, `app_worker` and `app_hooks` have no grant.
- [ ] Commit `feat(db): phone intake kits, files and submission facts`.

#### Task 3: one-transaction submit

**Files:** modify `apps/api/src/modules/families/intake.service.ts`, `intake.e2e.test.ts`.

`submit` keeps its behaviour. Its work moves into a function that takes the caller's transaction, and a new entry point is added:

```ts
interface ReceivedIntake {
  id: string; deviceId: string; signedAt: Date; formVersion: number | null;
  payload: Record<string, unknown>; files: IntakeFileDecl[]; flags: IntakeFlag[];
}
receive(ctx: RequestCtx, countryId: string, r: ReceivedIntake): Promise<{ replay: boolean; flags: IntakeFlag[]; householdIds: string[] }>
```

Order inside `receive`: seal the ID numbers before the transaction, as `storable` does (it also drops a client's `_ids` and `wakalahDeferred`); insert the submission `on conflict (id) do nothing`; when it exists, answer replay with the stored flags for the same user and refuse for another; validate with `asOf = signedAt`; check consent; call `requireWordingInUse(tx, label, signedAt)`; create the family without a duplicate refusal; record the wakalah with `validFrom` = day of `signedAt`; pass `signedAt` wherever `submit` uses today (`splitFamilyUnits`, `recordWakalah`, `assessEveryone`, `recordMessagingConsent`); insert `intake_files` with person ids and `wakalah_ids`; mark submitted.

- [ ] Tests:
  - `a received intake creates pending_review households with source staff and the sender as case worker`
  - `the same id again is a replay and creates nothing`, also for two requests at the same moment
  - `an id of another user is refused and shows nothing of it`
  - `a refusal leaves no submission, household, person or phone number behind`
  - `ages, wakalah start date and wording follow signedAt, not the day of receipt`
  - `a wording replaced before signedAt is refused; one replaced after it is accepted`
  - `a signature wakalah without its file is intake_evidence_missing`, including a minor signed for by the head
  - `verbal consent needs no file`
  - `medical answers without the permission are left out and flagged medical_not_saved`
  - `a document type switched off since is accepted, for a photo and for a paper marked missing (openReviews refuses it today); a medical or unknown one is refused`
  - `a file for a person who is not on the form is refused`
  - `a likely duplicate is registered, and the reviewer's duplicates route lists the match`
  - `the sender is refused with own_intake when approving it`
  - `the stored payload holds no plain ID number and no medical answers`
- [ ] The existing intake, public application and invitation suites pass unchanged.
  - `a wakalahDeferred sent by a phone is ignored`
- [ ] Commit `feat(intake): receive a finished registration in one transaction`.

#### Task 4: the kit

**Files:** create `apps/api/src/modules/field/intake-kit.controller.ts`, `intake-kit.service.ts`, `intake-kit.e2e.test.ts`. Modify `field.module.ts`, `apps/api/src/modules/auth/session.service.ts` (`lockedDownloads` also reads `field_intake_kits`), the OpenAPI output.

- [ ] Tests: intake-only staff get the kit and its document types; System Admin gets `permission_denied`; `questions` equals `resolveForm(overrides, 'staff')` for a published version and for none; `holdsMedical` follows the grant; medical and inactive types are absent; the wakalah label is the one in use now; a second call moves `issued_at` and keeps `first_issued_at`; a locked country answers `{ wipe: 'lockdown' }` and records no kit; an ended sign-in on a phone that holds **only** a kit still hears the lock and can send; an outdated app gets 426; a revoked phone gets 403.
- [ ] Commit `feat(field): the intake kit`.

#### Task 5: the sync item

**Files:** modify `apps/api/src/modules/field/sync.service.ts`, `sync.controller.ts`, `field.errors.ts`, both language files. Create `intake-sync.e2e.test.ts`.

Rules:
- The country counts only if `app.field_intake_country` knows this phone and user. `ctx` is then extended to it, as for a downloaded distribution.
- Order: ended sign-in and open country (`retry`) → kit → **replay** → permission → content.
- **`ctx.medicalCountryIds` is empty here:** `PermissionGuard` fills it only on `@Permission` routes, and this route is `@Authenticated`. Set it from `perms.can(user, country, 'medical')`; without it every medical answer would be dropped and flagged.
- `sync.controller.ts` picks the item id for the queue-only check by type and must know `intake`.
- `signedAt` more than 10 minutes ahead of the server, or more than 10 minutes before `first_issued_at`, is moved into that range and flagged `clock_gap`.
- **A Zod error must become `rejected intake_answers_invalid`.** Today it would fall through to `retry sync_item_failed`, and the phone would resend it for ever.

- [ ] Tests: accepted, replay, and each code of 3.3; `a sender who holds medical gets the answers saved through this route, with no flag`; `a registration accepted before, resent after the permission was lost or with a changed body, is a replay and changes nothing`; `one refused intake leaves the other items of the batch applied`; `a phone without a kit for the country is refused`; `a sender who lost the intake permission gets permission_denied`; `a revoked or wiping phone, and a locked country, are accepted with their flags`; `a queue-only sign-in sends listed intakes only and sees no params`; `an ended sign-in sends only intakes of locked countries, others answer retry`; `a database failure answers retry and saves nothing`; `no log line or param contains a name, ID number or answer`; `a form with 20 people and full notes fits the body limit`.
- [ ] `errors.i18n.test.ts` covers the new codes and those of 3.3 that had no text.
- [ ] Commit `feat(field): registrations in the sync`.

#### Task 6: files

**Files:** create `apps/api/src/modules/field/intake-files.controller.ts`, `intake-files.service.ts`, `intake-files.e2e.test.ts`. Modify `documents.service.ts` (one method, in the caller's transaction, that stores a received document as `uploaded`), the OpenAPI output.

When a `document` completes, a `documents` row with the same id is written as `uploaded` in the same transaction. If the person has a `missing` or `requested` slot for that type, that row is filled instead; a `pending_upload` slot is somebody's web upload and is left alone. It closes the missing-documents item as an ordinary upload does.

- [ ] Tests: presign, PUT and complete for each kind; two photos of one type for one person both arrive; a missing slot becomes uploaded; a web upload in progress is not touched; wrong hash, size or type is refused; an uploaded file cannot be replaced; another user, another phone and an undeclared id get the same refusal; intake-only staff can upload but still cannot open the family or list its documents; a locked country's files are still accepted; the queue-only scope is checked by intake id; completing twice writes one document.
- [ ] Commit `feat(field): registration photos and signatures`.

#### Task 7: what reviewers see on the web

**Files:** modify `wakalah.controller.ts`, `wakalah.service.ts` (evidence route), `review.service.ts` (`flags` and `filesWaiting: number` on an application item), the web wakalah view, the review `DecisionPanel.tsx`, both language files, the visual specs.

- The wakalah view shows the signature or thumbprint, or "Still on the phone it was taken with."
- The review page shows each flag as one plain sentence, and how many files are still on the phone. Neither blocks a decision.
- Opening evidence is written to the audit log, as `document_view` is.

- [ ] Tests: evidence waiting, then received; no `records` means refused; another country gives 404; each flag has a sentence in both languages; no line when there is nothing to say.
- [ ] Commit `feat(web): phone consent evidence and review notes`.

### Part B: phone data

#### Task 8: database version 10, session and countries

**Files:** modify `lib/data/tables.dart`, `db.dart`, `lib/auth/session.dart`, `sign_in.dart`, `lib/app.dart`, `scripts/export-arb.ts`, `scripts/check-i18n-keys.ts`, both language files (the strings of 3.6); tests `migration_test.dart`, `db_test.dart`, `test/auth/*`.

- The country choice offers countries with `distributions` **or** `intake`.
- `canOpenOffline` also allows 72 hours when a kit is on the phone. The distribution rule is unchanged for phones without one.

- [ ] Tests: `9 to 10 keeps queue, files, attempts and session rows`; `every earlier version still upgrades`; `an intake-only person gets their country`; `a person with both sees each country once`; `with a kit and no distribution the phone opens offline for 72 hours and not after`; `without a kit the old rule holds`; `another person's sign-in keeps drafts and deletes the kit`.
- [ ] Commit `feat(field): local tables and sign-in for registration`.

#### Task 9: kit refresh, wipe, retention

**Files:** create `lib/intake/kit.dart` (`IntakeKit`, `IntakeKitStore`). Modify `lib/security/wiper.dart`, `lib/sync/changes_puller.dart`, `lib/app.dart`; tests `test/intake/kit_test.dart`, `wiper_test.dart`, `retention_test.dart`.

```dart
class IntakeKitStore { Future<IntakeKit?> current(String countryId); Future<KitRefresh> refresh(String countryId, {bool force}); bool usable(IntakeKit kit, DateTime now); }
enum KitRefresh { fresh, unchanged, offline, lockdown, refused }
// Wiper
Future<int> intakes({String? countryId, bool expiredOnly = false});
// Unsent
final int drafts;
```

`Unsent.files` counts files of finished registrations only; a draft counts once, also in `total`, `==` and `WipeReport.lost`.

Three places look only at distributions today and would skip a phone that holds only registrations: `pullLocked` (the lock after the sign-in ended), `pullAll`, and the early return of `enforceRetention` when no distribution is due.

- [ ] Tests: refresh at most every 10 minutes unless forced; 72 hours is usable, one minute more is not; a phone clock set back does not extend it (compare with the last server date); a locked country is noticed while the person works in another one, and after the sign-in ended; a refused kit (permission or role gone) deletes the kit and closes the drafts without deleting them; a kit without `medical` deletes the medical answers of open drafts; accepted registrations with files left leave a `filesLost` entry; a lockdown sends first, then deletes drafts, queue rows, files and the kit of **that country only**, leaving one `lost` entry each with no name; a failed send still wipes; an expired draft leaves an entry; `all()` deletes both new tables and reports the total; a file that cannot be deleted keeps its rows for the next try.
- [ ] Commit `feat(field): intake kit, wipe and 14-day rule`.

#### Task 10: the form model and checks

**Files:** create `lib/intake/form.dart`, `payload.dart`, `checks.dart`, `signers.dart`; tests `test/intake/vectors_test.dart`, `form_test.dart`.

```dart
class IntakeForm { factory IntakeForm.initial(); factory IntakeForm.fromJson(Map<String, dynamic> j); Map<String, dynamic> toJson(); }
class IntakeProblem { final List<Object> path; final String key; }
class IntakeContext { final DateTime today; final String phoneCode, currency; final bool includeMedical; final Map<String, dynamic> questions; final Map<String, String> versions; }   // today: UTC day; versions: consentJson
Map<String, dynamic> intakePayload(IntakeForm f, IntakeContext c);
List<IntakeProblem> intakeProblems(IntakeForm f, IntakeContext c);
Map<String, String> signersOf(IntakeForm f, DateTime today);   // person key -> signer key
```

Dates are kept as `YYYY-MM-DD` text built from the year, month and day numbers, never through a localized formatter, which writes Arabic digits. Person keys are random and never reused, because files point at them.

- [ ] Tests: a date chosen in the Arabic app is stored in Latin digits; every vector gives the expected payload, problems and signers; `toJson` and `fromJson` round-trip every vector; choosing a family type changes adults and children as on the web; an unknown key in saved answers is ignored, so an app update never breaks a draft; removing a person removes their medical, document, consent and messaging answers.
- [ ] Commit `feat(field): registration form model checked against the shared vectors`.

#### Task 11: drafts, files, queue and upload

**Files:** create `lib/intake/draft_store.dart`, `intake_files.dart`. Modify `lib/sync/queue_entry.dart`, `queue_sender.dart`, `file_uploader.dart`, `queue_recovery.dart`, `lib/handover/receipt.dart` (content type by `intake:` kind), `lib/screens/receipt_screen.dart`, `lib/app.dart` (cache clean-up at start); tests beside them.

```dart
class DraftStore {
  Future<String> create(Session s, IntakeKit kit);
  Future<void> save(String id, IntakeForm form, {required String step});
  Stream<List<DraftSummary>> mine(String userId);
  Future<void> finish(String id, IntakeKit kit);      // throws DraftNotReady with the problems
  Future<void> reopen(String intakeId);               // after a refusal
  Future<void> discard(String id);
}
class IntakeFileStore { Future<IntakeFileRef> add(String intakeId, String personKey, String kind, Uint8List bytes, {String? documentTypeId}); Future<void> remove(String fileId); }
```

- [ ] Tests:
  - `toSyncItem returns the intake item without a distributionId, and it is not marked unreadable`
  - `each intake is alone in its batch, after handovers`
  - `no answer: the same id and body go again`; `replay is treated as accepted`
  - `accepted: draft, answers, ID numbers and medical text are gone from the database; files become ready`
  - `an app stopped between the answer and the bookkeeping ends in the same state after a resend`
  - `rejected: the draft reopens with every answer and keeps its id`
  - `the uploader uses the intake routes for intake rows and the old ones otherwise`
  - `files of an unfinished draft are never sent`
  - `queue-only sign-in lists intake ids and sends them and their files`
  - `an intake batch that fails or is refused never delays handovers or their files, also on the next round` (D21)
  - `Send again keeps the id, body and files`
  - `removing a person deletes their photos and signatures`
  - `bytes on disk are sealed`; `no file name holds a name or person key`
  - `a photo is attached only to the draft, person and type stored before the camera opened`; `after a kill the picture left in the cache is deleted`
  - `the hub never receives an intake`
- [ ] The camera note reuses the `camera.pending` key of `receipt_screen.dart`, with a value starting `intake/`. The plugin gives a lost photo back only once, so each side reads its own note only. At start, `app.dart` recovers an `intake/` photo straight into the sealed store; with no note at all, it deletes the pictures left in the cache.
- [ ] Commit `feat(field): registration drafts, queue and upload`.

### Part C: phone screens

Shared rules for Tasks 12–14:
- One question group per step and one person per page. Progress reads "Step 3 of 9". Back never loses anything.
- Colours, cards and choice buttons as in `Intake.dc.html`; signature step as in `SignatureFlow.dc.html` and `WakalahForm.dc.html`.
- Works at 320 dp width and 200% text size. Targets at least 48 dp. Every field has a label for the screen reader, and an error is announced and focused.
- RTL in Arabic. Digits are Latin; Arabic digits typed are accepted. Number, phone and ID fields read left to right.
- ID and medical fields turn off keyboard suggestions and learning.
- Screens stay blocked from screenshots, as the app already does.

#### Task 12: entry, drafts and people

**Files:** create `lib/screens/intake/intake_home_screen.dart`, `intake_flow.dart`, `steps/family_type_step.dart`, `steps/person_step.dart`, `steps/address_step.dart`, `steps/children_step.dart`. Modify `distributions_screen.dart` (a home card, and no Distributions tab for a person without that permission).

Step order as on the web: family type → each adult, with zakat questions → address and housing → children, other parent, caretaker → medical (if held) → documents → notes → consent → check and finish.

- [ ] Tests: the card shows only with `intake`; intake-only staff have a working home; no kit and an old kit each show their message; two drafts are listed with name, step and date; closing the app in the middle of a field and reopening restores the value and the step; the 2-minute lock returns to the draft list with nothing lost; another user's draft shows only as a count with the owner's name; Next shows the first problem and Back is always allowed; labels and required marks follow the draft's own form settings.
- [ ] Goldens (en, ar): intake home, family type, person, person with errors, children.
- [ ] Commit `feat(field): registration steps for people and address`.

#### Task 13: medical, documents and consent

**Files:** create `steps/medical_step.dart`, `steps/documents_step.dart`, `steps/notes_step.dart`, `steps/consent_step.dart`, `steps/sign_screen.dart`, `steps/finish_step.dart`. Reuse `signature_pad.dart`, `PhotoCamera`, `JpegResizer`.

- Documents: for each person, take a photo of a type, or mark it missing with a reason.
- Consent: privacy notice, wakalah text (with a switch to the other language), then one page per signer: scopes, end date, method, evidence, messaging boxes. The page names the minors the signature covers.
- If the kit's text has no `approvedAt`, the page says it is a draft wording, as the mockup does.
- When finishing online, the kit is refreshed first. A new text is then caught while the family is present.

- [ ] Tests: medical is absent without the permission; a photo lost when Android closed the app returns to the right person and type; a photo of another draft is never attached; a photo that cannot be shrunk says so; changing the scopes clears that signer's signature with a message; a text approved before `signedAt` clears all signatures and one approved after it clears none; a changed birth date, marital status or own-unit answer that moves a person to another signer clears that signature; Finish is blocked and lists what is missing; a wakalah end date in the past is refused; taking consent with a kit over 72 hours old is refused and keeps everything; finishing with one works when every consent is taken; finishing shows "Saved" offline and "Sent" online.
- [ ] Goldens (en, ar): documents, consent text, signature, thumbprint, verbal, finish.
- [ ] Commit `feat(field): registration documents, consent and signature`.

#### Task 14: queue, sign-out and blocked screens

**Files:** modify `queue_screen.dart`, `sign_out_flow.dart`, `device_blocked_screen.dart`, `sign_in_screen.dart`, both language files.

- The queue screen shows registrations as "Registration" with the label, the state, the reason, and *Open and correct* or *Send again* for the owner (3.5). It opens at the step that `problem` names, when there is one.
- Texts that say "handovers" become "saved records" where they can now include registrations.
- Sign-out lists unfinished registrations as their own line before the delete choice.

- [ ] Tests: every code of 3.3 shows its text in both languages with no raw code; `medical_not_saved` shows its message; the owner can open and correct, others cannot; a lost entry shows a date and no name, and never says that the server does not have it; sign-out with only a draft asks first; the wipe report counts drafts; the day-10 notice appears.
- [ ] Update the affected goldens (Windows locally, Linux from the CI artifact).
- [ ] Commit `feat(field): registrations on the queue and sign-out screens`.

#### Task 15: journey and handbook

**Files:** create `test/journey/intake_journey_test.dart`, `apps/api/src/modules/field/intake-journey.e2e.test.ts`. Modify `docs/runbooks/field-staff-quick-start.md`, `field-app-release.md`, `apps/field/README.md`, and the app version (`pubspec.yaml` and `Env.appVersion`).

- [ ] Phone journey: load the kit, go offline, register a family with a signature and two photos, lock the app, finish, go online, send, upload. At the end no answer remains on the phone.
- [ ] Server journey: that item is received, reviewed by another person and approved. The evidence opens, and the sender cannot approve it.
- [ ] By hand on a real Android phone, with test data: camera, finger signature, TalkBack in Arabic, 200% text, airplane mode, force stop during a photo. Record the result; do not claim it without the run.
- [ ] Commit `docs(field): registering families on the phone`.

**Release order:** migration and API first, then the web, then the app. The minimum app version does not need to rise.

---

## 5. Review focus

1. **Endless retry.** A validation error in an intake item must be `rejected`, never `retry` (Task 5).
2. **Lost answer.** The server saved the family and the answer was lost. The resend must be a replay **whatever has changed since** (permission, wording, form), and the phone must not allow an edit in between (Tasks 3, 5, 11).
3. **All or nothing.** A refusal after some rows are written must leave nothing behind, including phone numbers (Task 3).
4. **`toSyncItem` and `rejectUnreadable`.** Today an item without a `distributionId` is marked unreadable. Intakes must not be (Task 11).
5. **A phone with only registrations.** `lockedDownloads`, `canOpenOffline` and `pullAll` all look at distributions today. Each must also work with none (Tasks 4, 8, 9).
6. **A signature belongs to its text.** No path may send a signature with a wakalah label, scope or signer it was not given for (Tasks 3, 13).
7. **Minors.** The signer worked out on the phone must equal the server's unit head, especially for married children and parents with their own unit (Tasks 1, 10).
8. **Leaks.** No ID number, name or medical answer in logs, params, file names, the audit log, or the queue row after acceptance (Tasks 2, 5, 11).
9. **Reach.** The kit row may extend a sender's countries for intake items and their files only, never for reading (Tasks 5, 6).
10. **Old apps for 14 days.** A later change to the payload must stay additive, because a phone may send a registration it finished two weeks earlier.
11. **Two photos of one type.** `documents_open_slot` allows one open row per person and type, so a document row is written only on completion (Task 6).

---

## 6. Known limits

- A lost or broken phone takes its unsent registrations with it. Nothing can report them.
- If the phone breaks after the registration was accepted but before the photos were sent, the family exists and its files stay "still on the phone". There is no action to write them off in this version.
- Phones that stay offline learn about a lock, a removal or a new wakalah text only when they connect.
- The reviewer sees likely duplicates only after the registration arrives. Two workers can register the same family offline; both arrive and the reviewer decides.
- The phone checks answers but does not calculate zakat, propose programs, or show how the form will be split into family units.
- The Dart checks are a copy kept equal by shared test cases. A rule with no test case could differ. The server then refuses, and the worker corrects it, perhaps after leaving the family.
- A phone clock set 14 days ahead deletes unsent registrations early, as it does handovers today. The `lost` entry says so.
- iOS is not covered: the iOS build is not tested yet.
- The parallel data-deletion plan must add `intake_files`, `intake_submissions.signed_at` and the stored evidence to its deletion list.
- This plan was written from the code on `main` at `3c51bd69` and the unfinished wakalah wording branch. The names `requireWordingInUse(tx, label, signedAt?)` and `WakalahText` must be checked again when that branch is merged.
