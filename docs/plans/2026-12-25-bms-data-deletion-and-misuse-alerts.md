# Deleting personal data, and misuse alerts: plan

Date: 2026-12-25. Status: **approved by the owner on 2026-12-25; being built.**

> **The owner's decisions (2026-12-25). They replace anything below that says otherwise.**
> 1. The audit log keeps who changed what and when, not the text. (As recommended.)
> 2. **The Country Manager deletes a family's data, alone.** Nobody has to confirm. The records are kept: money, zakat result, wakalah, receipts, and who deleted and when.
>    - What stays from the plan: the reference code is typed to confirm, the family waits 7 days, and it can be cancelled until then.
>    - "Country Manager" in code: holds `approve_applications` **and** `records_edit` in the country. A System Admin has no `records_edit` and a Case Worker has no `approve_applications`, so neither can do it.
>    - Gone: the status `requested`, `POST /api/erasures/:id/confirm`, the refusals `erasure_own_request` and `erasure_own_intake`.
> 3. Production gets its own AWS account.

Spec: `2026-12-07-third-pillar-bms-design.md` §9 ("Detecting insider abuse", "Audit log", "Retention and deletion") and §12. Written against migrations 0001 to 0111.

The two parts do not depend on each other. **Task A1 must be live before the first real family is entered.**

## ملخص للمالك بالعربية

**حذف بيانات أسرة**
- **متى:** عندما تطلب الأسرة ذلك أو تغادر البرنامج. الطلبات المرفوضة القديمة والمسودات المتروكة تُحذف تلقائيًا.
- **كيف:** يحذفها مدير المكتب وحده بعد كتابة الرمز المرجعي، ثم ينتظر النظام 7 أيام يمكن فيها الإلغاء. بعدها لا رجوع.
- **ما يُحذف:** الأسماء وتواريخ الميلاد وأرقام الهويات والهواتف والعنوان والصور والوثائق والإجابات الطبية والملاحظات والرسائل، ومنها النسخ لدى Twilio (شركة إرسال رسائل واتساب والرسائل القصيرة).
- **ما يبقى:** الرمز المرجعي، والمبالغ والتواريخ والبرامج، ونتيجة الزكاة، والوكالة وشهودها، وإثباتات الدفع، وتوقيعات الاستلام وبصماته. هذه هي السجل المالي.
- **متى ينتظر الحذف:** ما دمنا نحتفظ بأموال زكاة للأسرة، أو لها مساعدة لم تكتمل. تعرض الشاشة ما يمنع الحذف ومن يستطيع حله.
- **الحدود:** تبقى البيانات المحذوفة في النسخ الاحتياطية حتى 35 يومًا. الملفات التي نزّلها الموظفون أو طبعوها خارج النظام. إذا تقدمت الأسرة من جديد عاملها النظام كأسرة جديدة، ولا يتذكر أن رقمًا طلب سابقًا إيقاف الرسائل.
- **التقارير:** لا تتغير المبالغ ولا أعداد المستفيدين. في توزيع العمر والجنس ينتقل أفراد الأسرة إلى «غير معروف».

**تنبيهات سوء الاستخدام**
- يصل إشعار إلى مديري النظام عندما يفتح شخص سجلات كثيرة على غير العادة أو يصدّرها أو يكشفها، أو يعمل على سجلات كثيرة في ساعات غير معتادة. لا يصل إلى أحد تنبيه عن نفسه.
- التنبيه طلب للنظر فقط، ولا يوقف عمل أحد.
- قراءة قائمة الأسر على الشاشة وطباعة كشوف التوقيع لا تطلقان تنبيهًا.

**القراران (حُسما في 2026-12-25)**

| # | القرار | الجواب |
|---|---|---|
| 1 | **ماذا يحفظ سجل التدقيق عند تغيير بيانات شخصية؟** اليوم ينسخ النص نفسه: الأسماء والهواتف والعناوين والملاحظات. وفي production تُقفل نسخة كل ليلة 7 سنوات ولا يستطيع أحد حذفها، فلا يمكن إزالة بيانات أسرة بالكامل. | **يحفظ من غيّر وماذا غيّر ومتى، دون النص.** الثمن: بعد تغيير رقم هاتف يُظهر السجل من غيّره، ولا يُظهر الرقم القديم. |
| 2 | **من يستطيع حذف بيانات أسرة؟** | **مدير المكتب وحده،** مع الاحتفاظ بالسجلات. |

**قيم البداية** (لا تحتاج إلى جواب، ويستطيع مدير النظام تغييرها لكل دولة):
- تُحذف الطلبات المرفوضة بعد 12 شهرًا من الرفض، والمسودات غير المكتملة بعد 90 يومًا من آخر حفظ.
- يُرسل تنبيه عندما يقوم شخص واحد في دولة واحدة بأحد هذه الأمور: فتح أكثر من 60 أسرة في ساعة، أو أكثر من 20 تصديرًا في يوم أو قوائم مجموعها أكثر من 500 أسرة، أو كشف أكثر من 10 أرقام هوية في يوم، أو فتح 5 سجلات أو أكثر أو تصديرها بين 22:00 و06:00 بالتوقيت المحلي.
- أرقام التنبيهات تقديرية، ونعدّلها بعد شهر من الاستخدام الفعلي.

يجب أن يعمل القرار 1 على الخادم قبل إدخال بيانات حقيقية.

## For the owner

**Deleting a family's data**
- **When:** the family asks, or it leaves. Old rejected applications and abandoned drafts are deleted automatically.
- **How:** the Country Manager deletes it, after typing the reference code, and the system waits 7 days. Until then it can be cancelled. After that it cannot be undone.
- **What goes:** names, birth dates, ID numbers, phones, address, photos, documents, medical answers, notes and messages, including the copies at Twilio (the WhatsApp and SMS company).
- **What stays:** the reference code, amounts, dates and programs, the zakat result, the wakalah with its witnesses, proofs of payment, and signatures or thumbprints given for aid. They are the financial record.
- **When it must wait:** while we still hold zakat money for the family, or while aid for it is unfinished. The screen says what is in the way and who can settle it.
- **Limits:** deleted data stays in backups for up to 35 days. Files that staff already downloaded or printed are outside the system. If the family applies again, the system treats it as new: it does not recognise the family, or remember that a number once asked us to stop messages.
- **Reports:** amounts and numbers of people helped do not change. In the age and gender breakdown, the family's members move to "unknown".

**Misuse alerts**
- System Admins get a notice when someone opens, exports or reveals unusually many records, or works with many at unusual hours. Nobody is sent an alert about themselves.
- An alert is a request to look. It never blocks anyone's work.
- Reading the family list on screen and printing sign sheets do not raise an alert.

**Two decisions (settled on 2026-12-25)**

| # | Decision | Answer |
|---|---|---|
| 1 | **What the audit log keeps when personal data changes.** Today it copies the text itself: names, phones, addresses, notes. In production, each night's copy is locked for 7 years and nobody can delete it, so a family could never be fully removed. | **Keep who changed what and when, but not the text.** The cost: after a phone number is changed, the log shows who changed it but not the old number. |
| 2 | **Who can remove a family's data** | **The Country Manager, alone.** The records are kept. |

**Starting values.** No answer is needed; a System Admin can change them per country at any time.
- Rejected applications are deleted 12 months after the rejection, and unfinished drafts 90 days after the last save.
- An alert is sent when one person, in one country:
  - opens more than 60 families in an hour;
  - makes more than 20 exports in a day, or exports lists with more than 500 families in total;
  - shows more than 10 ID numbers in a day;
  - opens or exports 5 or more records between 22:00 and 06:00 local time.
- The alert numbers are guesses. We adjust them after a month of real use.

Counsel still confirms the 7 years, how fast a request must be answered, and the privacy notice text (§9 and §12). Decision 1 must be live before real data is entered.

---

# Part A: deletion

## A.1 Calls made in this plan
1. **The unit is the family.** One member cannot be removed alone: relations, zakat and wakalah tie the members together. If this is needed later, it gets its own plan.
2. **One path for every case.** Requests, families that leave and expired rejections all run the same database function.
3. **Rows that only describe the family are deleted. Rows that money or history points to stay, with their personal columns cleared.**
4. **Seven days is fixed,** not a setting. During the wait nothing changes except a notice on the family page. The checks in A.2 run again on the day.
5. **Money rows are never edited.** Free text in them stays (`notes`, `reason`, `memo` and similar). Their forms get the hint "Do not write names or phone numbers here".
6. **The wakalah row stays whole,** witnesses included: it is the authority for past payments.
7. **Handover signatures, thumbprints and signed sheets stay** for the financial period. The job that removes them after 7 years is not built now, because it would have nothing to do before 2033.
8. **A handover that reaches the server after the deletion is still recorded** (a handover is never lost). It is attached to the reference code.
9. **An automatic deletion has no person behind it.** Revoking a card or a wakalah needs a user (`revoked_by`): the one who confirmed, or the existing non-login system user (0055) for expired rejections. The reason is `data_erased`.
10. **Staff and partner contact data are out of scope.** So are tables with no family data (end of A.3).

## A.2 What must be settled first

| Blocker code | Condition | Who can act |
|---|---|---|
| `held_balance` | A `ledger_accounts` row of a member, kind `held` or `payout_due`, is not zero in some currency | Finance: spend it or pay it out |
| `held_journal` | A `field_held_journals` row in state `held` or `approved` | Country Manager and Finance |
| `open_reversal` | An open `reversal_requests` row for the family's events or journals | The approver it waits for |
| `event_review` | An `assistance_events` row with an unresolved `needs_review` or `duplicate` flag | Country Manager |
| `open_distribution` | On the list of a distribution that is `pending` or `scheduled` | Country Manager: remove the family or close it |
| `recent_distribution` | On the list of a distribution whose last day was less than 14 days ago | Nobody: the date it clears is shown |

**Messages on their way.** If a message to the family is `processing` or `awaiting_investigation`, the job leaves the family for the next night. Its Twilio id is not known yet, so the copy at Twilio could not be deleted. The existing jobs settle both states.

`recent_distribution` also covers the phones. A phone deletes a distribution 14 days after its date, so the family's names are gone from phones when the deletion runs. A phone that stays switched off deletes them when the app is next opened. It first sends what is still waiting (call 8).

## A.3 What happens to each table

"Cleared" means null, `{}` where null is not allowed, or "-" where a check requires text.

**Order matters:**
- `home_match_reviews` go before `household_links`. Deleting a link empties `link_id`, which a "linked" review may not have.
- `inbound_media` go before `inbound_messages`, and `phone_numbers` last.
- `households` is cleared after `persons`: a trigger (0027) copies the head's new name into `head_sort_name`.
- `erased_at` is set at the very end.

**People and household**

| Table | Personal columns | Action |
|---|---|---|
| `persons` | `name_ar`, `name_en`, `name_search`, `dob`, `gender`, `marital_status`, `id_number_enc`, `id_last4`, `id_hmac`, `photo_document_id`, `details` | Names become "محذوف" and "Removed" (one is required; `name_search` follows). The rest is cleared. `details` keeps only `consent`: the agreement and the notice version. Id, role and `deceased` stay. |
| `households` | `address`, `housing`, `head_sort_name`, `family_type` | Cleared. Status becomes `inactive`. Reference code, dates, staff ids and the fraud mark stay. |
| `person_relations` | `status` (missing, detained, deceased), `details` | Rows deleted. A row of **another** family that names a removed person stays, and shows "Removed". |
| `person_contacts` | phone link, `email`, `consent` | Rows deleted |
| `household_links`, `home_match_reviews` | ties to other families; `address_hash_a`, `address_hash_b`, `reasons` | Rows deleted, on either side |
| `case_notes`, `call_logs`, `outside_aid_entries` | `body`; `note`; `organisation`, `aid_type`, `amount`, dates, `note` | Rows deleted |
| `medical_needs` | `conditions`, `diagnosis`, `treatment`, `urgency`, `mobility`, `evacuated`, `evacuated_on`, `monthly_cost_minor`, `details` | Rows deleted |
| `person_tags`, `person_tag_history` | the tags reveal health or family status | Rows deleted |
| `program_fit_decisions`, `program_suggestions`, `program_suggestion_baselines` | `reason_text`, `extra`, `child_person_ids`, `facts_hash` | Rows deleted |

**Applications, imports and reviews**

| Table | Personal columns | Action |
|---|---|---|
| `intake_submissions` | `payload`: the whole application, still kept after submit, with sealed ID numbers | Cleared for rows whose `household_ids` contain the family |
| `import_rows` | `household_key`, `raw`, `messages`, `parse_messages`, `id_enc`, `id_last4`, `id_hmac` | Rows deleted |
| `import_batches` | `file_name` | Kept: one file covers many families |
| `invitations` | `name`, phone link, `email`, `token_ciphertext`, `cancel_reason` | Name replaced, phone moved to the placeholder (below), a written reason replaced with "-", the rest cleared |
| `public_drafts` | `payload` | Nothing to do: emptied at submit, deleted after 7 days |
| `review_items` | `decision` (holds the written reason), `note` | Open ones closed. `decision` keeps only its outcome keys; `note` cleared. |
| `assessment_reviews` | `reason` | Replaced with "-" |
| `enrollments` | none | Ended; rows stay |

**Zakat and money**

| Table | Personal columns | Action |
|---|---|---|
| `zakat_assessments` | `answers` (wealth, religion, lineage), `change_detail` | Cleared. Outcome, reasons, totals and rates stay. **Exception:** `answers.sayyid` stays for a father whose child belongs to another family. The nightly recheck reads it for that child, and without it the child's result could change. |
| `zakat_eligibility_determinations` | `reason` (codes, no free text) | Kept: past payments point to it. The open one is closed (`valid_to`, the one column its guard lets change). |
| `wakalah_authorizations` | `witness_name`, `witness_name_2`, `other_project`, `revoke_reason` | Active ones revoked; rows kept |
| `assistance_events` | `item`, `type_other`, `reference`, `notes`, `duplicate_reason` | Kept |
| `ledger_accounts`, `ledger_journals`, `ledger_entries` | `memo`, `source_ref` | Kept |
| `event_resolutions`, `collection_reversals` | `reason` | Kept |
| `reversal_requests` | `reason`, `reject_comment` | Kept |
| `field_held_journals` | `manager_reason`, `finance_reason`, `reject_reason` | Kept |
| `duplicate_decisions` | `note` | Kept |
| `distribution_allocations` | none | Kept |

**Distributions and cards**

| Table | Personal columns | Action |
|---|---|---|
| `distribution_recipients` | `override_note`, `denied_reason` | Cleared; the row stays. A denied row must have a reason, so it gets "-". |
| `collection_events`, `scan_log` | `override_reason`, `other_station_reason`; `reason` | Kept |
| `signed_sheets`, `override_acks` | names and signatures on the scanned sheet; none | Kept |
| `collection_files` | signature, strokes, thumbprint, **family photo, document photo** | The two photo kinds are deleted from storage and marked removed. The other three stay. A photo that a phone sends after the deletion is refused as `household_erased`. |
| `digital_ids` | the family's codes | Revoked. A revoked code opens nothing, so the row stays as it is. |
| `field_package_chunks` | names, photos | Nothing to do: deleted by the hourly package cleanup |

**Messages and documents**

| Table | Personal columns | Action |
|---|---|---|
| `documents` | `s3_key`, `sha256`, `missing_reason`; the file | Rows and files deleted, except proofs of payment (A.4) |
| `phone_numbers` | `e164` | The row is deleted when no other family and no open invitation uses the number. Rows that hold only the number, without a person (a STOP, an old invitation), are moved to the placeholder first: they would block the deletion. |
| `outbox_messages` | phone link, `email`, `vars.firstName`, `body`, `last_error` | Includes the messages of the family's invitation, which have no `household_id`. Those still `queued` become `suppressed` (there is no "cancelled" status). Contact moved to the placeholder, `vars` cleared, `body` replaced with "-" where the row has one. Purpose, dates and cost stay. |
| `messaging_consents` | phone link, `email`, `evidence` | Contact moved to the placeholder, `evidence` cleared. The events stay as proof of what was agreed. |
| `consent_exceptions` | phone link, `detail` (can hold the number), `resolution` | Rows of this family alone deleted. In a row shared with another family, this family is taken out of `household_ids` and `detail`. |
| `inbound_messages`, `inbound_media` | `from_e164`, `body`, files | Rows deleted, also unlinked ones from a number that is itself deleted |

**The placeholder** is one row in `phone_numbers` with the value `removed`, and the address `removed@invalid`. Checks on `outbox_messages`, `invitations` and `messaging_consents` require a contact, so it cannot simply be null.

**Other copies in the database**
- `report_exports`: `report_data` and the PDF are already deleted after 7 days. `params` holds ids only.
- `idempotency_keys.response`: copies of API answers, which can hold personal data. **They should be deleted after 7 days, but nothing runs that cleanup today:** `app.purge_idempotency_keys` exists and no job calls it. Task A4 schedules it.
- `staff_notifications`, `field_packages`, `outbox_callbacks` and the job queue hold ids, not names.
- `audit_log`: see A.4.
- The database's own error log goes to CloudWatch with no end date (`infra/lib/data-stack.ts`), and an error can quote a value. Task A4 limits it to 3 months, like the server logs.

**No family data, nothing to do:** `currencies`, `countries`, `programs`, `program_countries`, `users`, `user_country_roles`, `user_permission_overrides`, `rates`, `sessions`, `country_unlock_approvals`, `ref_code_counters`, `zakat_settings_versions`, `wakalah_scope_uses`, `document_types`, `upload_field_defaults`, `locations`, `partners`, `partner_documents`, `program_partners`, `distribution_ref_counters`, `distributions`, `distribution_items`, `distribution_stations`, `distribution_staff`, `distribution_funding`, `report_snapshots`, `report_refresh_state`, `devices`, `sync_batches`, `messaging_config`, `messaging_config_history`, `twilio_senders`, `twilio_templates`, `messaging_country_senders`, `messaging_mappings`, `messaging_type_settings`, `messaging_budget_months`, `messaging_prices`, `consent_migration_batches`, `invitation_consents`, `rate_counters`, `form_versions`, `tags`, `program_rules`, `distribution_schedules`, `distribution_schedule_runs`, `field_hubs`, `field_supervisor_pins`, `field_pin_enrollments`, and the lookup tables in schema `app`.

## A.4 Copies outside the tables
- **Documents and files.** The objects behind deleted `documents` rows go: `docs/<country>/<person>/…` and `medical/…`. A document used as proof of a payment (`assistance_events.proof_document_id`) stays with the money record. So do `collections/…/signature`, `signature_strokes` and `thumbprint`. Reply attachments under `inbound/…` are deleted.
- **Old file versions.** The bucket keeps every version, so a normal delete leaves the file readable to an administrator. A bucket rule removes old versions after **35 days**, the same period as the backups. This avoids giving the server the right to destroy versions itself. The weekly backup covers the database only, so these versions are the only copy of a deleted file. The cost: a file deleted by mistake can be recovered for 35 days, no longer for ever.
- **Twilio.** Each message record is deleted by its id (`outbox_messages.provider_id`, `inbound_messages.sid`). Twilio documents that this removes text and media, and that its own backups may hold the text for up to 30 more days. The family's phone and WhatsApp keep their copy.
- **Audit log and its locked copies.** The row trigger stores before and after values, and the nightly file is locked for 7 years in production. After A1, both hold ids, dates, amounts, statuses and column names, but not the columns A1 hides. Free text in money rows and written reasons stay in the log as they stay in the tables; call 5's hint is the protection. Two reasons about a family also go into the log's business entries, and A1 takes them out. **Rows written before A1 cannot be cleaned.** That is acceptable only because there is no real data yet.
- **Backups.** Point-in-time recovery keeps 14 days, the weekly copies 35. After a restore, the deletions made since the restore point are repeated from the nightly audit files, which record each `family_erased` with its id (Task A6). A deletion made after the last nightly file is not in it: read it from the damaged database if that can still be opened.
- **Phones.** See `recent_distribution` above. The phone intake now being built will keep drafts on the phone. **That work must state when they are deleted from it.**

## A.5 Proof that it was done
- **A check inside the same transaction.** `app.erasure_leftovers(household)` returns every column that A.3 clears and that still holds a value. If it returns anything, the whole deletion rolls back.
- **A record that stays:** who asked, who confirmed, when it ran, rows per table, files and Twilio records left. It shows on the family page as "Personal data deleted on …", or "files still being deleted".
- **A test that guards the list.** It compares A.3 with the real schema. A new column in a table with family data fails the test until someone states what deletion does with it.

## A.6 Automatic deletion (nightly)

| What | When |
|---|---|
| Rejected applications: household still `denied` | `purgeDeniedMonths` after the last decision (12). Same function; no 7-day wait. |
| Staff drafts: `intake_submissions` in `draft` | `purgeDraftDays` after `updated_at` (90). Row deleted. |
| Import rows | 90 days after the batch last changed |
| Invitations that led to no application | 90 days after they expired or were cancelled: name and contact cleared |
| Replies from numbers nobody knows | 90 days |

The first two are settings of the country (System Admin only). The other three are fixed and go beyond the spec's list: without them, these copies would stay for ever, because no family leads to them. A rejected family with a blocker is skipped and counted.

## A.7 Tasks

Migration numbers: take the next free ones when the branch starts (0112 is used by the wakalah wording; the phone intake may add more). Every task: failing test first, then the code, then one commit.

### Task A1: the audit log stops storing personal text (before any real data)

**Files:** new migration `*_audit_personal_columns.sql`; `db/audit-personal.test.ts`; `households.service.ts` (`changeHead`), `consent-migration.service.ts` and their tests; existing tests that read old values from the log.

**Interfaces:** no new function. `app.attach_audit(table, columns)` is called again for the tables below. It **replaces** the earlier list, so columns already hidden must be repeated.

| Table | Hidden columns |
|---|---|
| `persons` | `name_ar`, `name_en`, `name_search`, `dob`, `gender`, `marital_status`, `id_number_enc`, `id_last4`, `id_hmac`, `details` |
| `households` | `address`, `housing`, `head_sort_name`, `family_type` |
| `person_relations` | `status`, `details` |
| `person_contacts` | `email`, `consent` |
| `phone_numbers` | `e164` |
| `case_notes` | `body` |
| `outside_aid_entries` | `organisation`, `aid_type`, `amount`, `note` |
| `program_fit_decisions` | `reason_text`, `extra` |
| `review_items` | `note`, `decision` |
| `assessment_reviews` | `reason` |
| `zakat_assessments` | `answers`, `change_detail` |
| `wakalah_authorizations` | `witness_name`, `witness_name_2`, `other_project`, `revoke_reason` |
| `distribution_recipients` | `override_note`, `denied_reason` |
| `import_rows` | `household_key`, `raw`, `messages`, `parse_messages`, `id_enc`, `id_last4`, `id_hmac` |
| `invitations` | `name`, `email`, `cancel_reason`, `token_hash`, `token_ciphertext` |
| `outbox_messages` | `email`, `vars`, `body`, `last_error` |
| `messaging_consents` | `email`, `evidence` |
| `consent_exceptions` | `detail`, `resolution` |
| `home_match_reviews` | `address_hash_a`, `address_hash_b`, `reasons` |

**Two business entries carry free text about a family** (`reason`, which the row trigger does not hide):
- `consent_exception_resolved` copies the note, which `consent_exceptions.resolution` already holds. Stop copying it.
- `head_change` holds the reason for changing the head of the family, and nothing else keeps it. Save it as a case note of the family, and leave the entry with ids only.

Already right, left alone: `medical_needs`, `documents`, `intake_submissions`, `public_drafts`, `inbound_messages`, `digital_ids`, `call_logs`, `program_suggestions`, `report_exports`.

- [ ] Tests, `db/audit-personal.test.ts`:
  - `no audit row of a family contains its personal text`: insert, change and delete a row in each table above with marker values. The marker is in no `before` or `after`.
  - `changed_fields still names the column`: changing `name_ar` lists `name_ar` and `name_search`, with the user.
  - `earlier hidden columns stay hidden`: no `id_number_enc`, `id_hmac`, `token_hash` or `token_ciphertext` appears.
  - Changing the head with a marker as the reason: the marker is in a case note and nowhere in `audit_log`. The same for the note on a consent exception.
  - `country_id, status and household_id stay readable`: `app.audit_read` still finds the rows of a country.
- [ ] Check that the Audit page is unchanged. It shows column names, not values; `GET /api/audit` is the only place that returns old values. The mockup (`AuditLog.dc.html`) shows "before → after", for example a phone's last digits: with decision 1 that cannot be built for the columns above.
- [ ] Spec: amend the "Audit log" bullet in §9 with decision 1.

### Task A2: request, confirm, cancel

**Files:** migration `*_erasures.sql`; `packages/shared/src/schemas/erasure.ts`; `apps/api/src/modules/families/erasure.controller.ts`, `erasure.service.ts`, `erasure.e2e.test.ts`; `db/erasures.test.ts`.

**Interfaces:**
- `erasures (id, country_id, household_id, reason: request | left | rejected, status: requested | waiting | finishing | done | cancelled, requested_by, requested_at, confirmed_by, confirmed_at, run_after, blocked_by text[], cancelled_by, cancelled_at, erased_at, done_at, counts jsonb)`. FORCE RLS by country, audit trigger, at most one open row per family. `finishing`: the database is done, files or Twilio records are left.
- `households.erased_at timestamptz null`.
- `app.erasure_blockers(p_household uuid) returns table (code text, clears_on date)`: the codes of A.2.
- `POST /api/households/:id/erasure {reason: 'request' | 'left'}`: `records_edit`.
- `POST /api/erasures/:id/confirm {refCode}`: `approve_applications`. Sets `run_after` to 7 days later.
- `POST /api/erasures/:id/cancel`: `records_edit` or `approve_applications`, while `requested` or `waiting`.
- `GET /api/households/:id` gains `erasure: {id, status, runAfter, blockers, doneAt} | null`.
- Refusals (en and ar): `erasure_blocked` (one line per blocker, naming who can act), `erasure_own_request`, `erasure_own_intake`, `erasure_ref_mismatch`, `erasure_already_open`, `household_erased`.

- [ ] Tests:
  - Each blocker of A.2 alone → 422 `erasure_blocked` with its code; settled → allowed. A balance of zero in one currency and 1 minor unit in another still blocks.
  - The person who asked confirms → 403. The person who registered the family confirms → 403. Another holder → `waiting`, `run_after` = now + 7 days.
  - A System Admin cannot ask (no `records_edit`) but can confirm.
  - A wrong reference code → 422, nothing changes.
  - Cancel in the wait → `cancelled`, the family unchanged. Cancel after the deletion ran → 409.
  - Another country's family → 404. A locked country → the existing refusal.

### Task A3: the deletion itself

**Files:** migration `*_erase_family.sql`; `db/erase-family.test.ts`; `db/erasure-columns.ts` (the list of A.3 as data); `db/erasure-columns.test.ts`; an API case in `erasure.e2e.test.ts`.

**Interfaces:**
- `app.erase_family(p_erasure uuid) returns jsonb`: definer function, `app_worker` only. Locks the family and its ledger accounts, checks the blockers again, applies A.3, queues the outside copies of A.4, checks the leftovers, and writes the business entry `family_erased` `{countryId, householdId, erasureId, reason, requestedBy, confirmedBy, counts}` (A6 needs all of them).
- `erasure_items (id, erasure_id, country_id, kind: file | twilio, ref text, done_at, attempts)`: what must still be deleted outside. FORCE RLS, audit trigger with `ref` hidden.
- `app.erasure_leftovers(p_household uuid) returns setof text`: `table.column` names.
- `collection_files.removed_at timestamptz null`.
- **Guards.** `zakat_assessments`, `messaging_consents` and `collection_files` refuse changes today. Their triggers get one exception: only the columns named in A.3, and only while the function has set `app.erasing` **and** the current user is the function's owner. The same setting opens the owner's row policies, `medical_needs` included. `app_api` never gets through.
- **`app.refuse_erased()`**, one trigger on `persons`, `households` and every table whose rows A.3 deletes, plus `zakat_assessments`. Once `erased_at` is set, it refuses new or changed personal data, and the API answers 409 `household_erased`. One place covers all the write routes and the nightly jobs. On `households` it guards only the cleared columns and `status`, because a late duplicate handover still sets `collected_twice`.
- **Nightly jobs** must skip erased families, so that the trigger never stops a whole run. These read them today: `app.retag_households` (every household), `app.recheck_candidates` and `app.mark_expired_for_review` (every living person). The last one would open a zakat review for each erased person. Suggestions and same-home already leave out `inactive` families.

- [ ] Tests, `db/erase-family.test.ts`:
  - `nothing personal is left`: a family with a marker in **every** column that A.3 clears. Afterwards the marker is in none of them and in no new audit row.
  - `money is untouched`: events, journals, entries and balances are identical row by row; statement totals are the same.
  - `a neighbour is untouched`: a second family with a shared phone, a link and a relation keeps its own data. The shared phone row stays. Its child, whose father is in the erased family, has the same zakat result after the recheck.
  - `rows with checks`: a denied recipient, a linked same-home review, a number-only STOP and an invitation message all pass, and leave no marker.
  - `one leftover rolls everything back`.
  - `a new blocker on the day` → nothing deleted, status stays `waiting`, `blocked_by` set.
  - `app_api cannot use the exception`: setting `app.erasing` as `app_api` is still refused on each guarded table.
  - `running twice` → the second run changes nothing.
  - `nightly jobs bring nothing back`: retag, recheck, expired reviews, suggestions and same-home run after it; no new personal row, no new review item, and the runs finish.
  - `reports`: money, families served and people reached are the same; age and gender move to "unknown". The family leaves the "active" and "new families" counts, like any inactive family.
- [ ] Test, `db/erasure-columns.test.ts`: `every column is classified`. A column of the real schema that is missing from the list fails, with its name. So does a listed column that no longer exists.
- [ ] API tests: every write to an erased family → 409 `household_erased`, **except** a late phone handover, its signature, and money corrections. A late duplicate handover is recorded too. Erased families are found by reference code only.

### Task A4: the worker

**Files:** migration `*_retention_purge.sql`; `apps/worker/src/jobs/erasure-nightly.ts` and test; `apps/worker/src/boss.ts`; `packages/messaging/src/twilio-port.ts`, `twilio-fetch.ts`, `twilio-fake.ts`; `infra/lib/data-stack.ts`, `infra/test/stacks.test.ts`; `packages/shared/src/schemas/countries.ts`.

**Interfaces:**
- `runErasureNightly(deps: {db, files, twilio, config, log, now}): Promise<{erased, blocked, itemsDone, itemsLeft, purged}>`, daily at 22:00 UTC. This is before the 00:15 audit export, so the same night's file holds the entry.
- `app.retention_purge(p_limit int) returns jsonb`: counts per row of A.6.
- `TwilioPort.deleteMessage(creds, sid): Promise<void>`; "not found" counts as done.
- The job also calls `app.purge_idempotency_keys()`.
- Country settings `purgeDeniedMonths` (default 12, 1 to 120) and `purgeDraftDays` (default 90, 7 to 365).
- `infra/lib/data-stack.ts`: `cloudwatchLogsRetention` 3 months for the database log.
- Files bucket: `noncurrentVersionExpiration` 35 days for the whole bucket. `exports/` keeps its own rule of 1 day.

- [ ] Tests:
  - A waiting row is not run a minute before `run_after`; it runs after.
  - A message is `processing` → the family waits for the next run.
  - A file delete fails → the item stays open, the family stays erased, the next run retries. All items done → status `done`.
  - A Twilio record shared by rows of two countries is deleted only when no row uses it any more.
  - Each row of A.6: one day before its limit it stays, one day after it goes. A reopened application is not purged.
  - API answers older than 7 days are gone.
  - The log line has counts only, no id or name.
  - Infra: the bucket rule exists and `exports/` is unchanged.

### Task A5: the screens and texts

**Files:** `apps/web/src/features/beneficiaries/Household.tsx`, new `ErasureBlock.tsx` and test; the country settings page; both i18n files; `apps/web/e2e/visual/household.spec.ts`. The mockup has no page for this: use the shared look.

- [ ] Tests:
  - "Delete personal data" shows only with `records_edit`. The dialog lists what goes, what stays, and that it cannot be undone after 7 days.
  - Blockers show the reason and who can act, in both languages.
  - The confirm button stays off until the reference code matches. The requester sees "Another Country Manager or a System Admin must confirm".
  - During the wait: a notice with the date, and Cancel. Afterwards: "Removed", the reference code, the money history, and no edit buttons.
  - Visual spec with `forEachLook`.
- [ ] Privacy notice (`privacyText`, en and ar): add that data can be deleted on request, that payment records are kept, and that backups hold deleted data for up to 35 days. Raise the notice version. Counsel approves the wording.
- [ ] The "no names here" hint on the free-text fields of call 5.

### Task A6: after a restore

**Files:** `scripts/replay-erasures.ts` and test; `infra/scripts/restore-drill.md`.

**Interfaces:** `replay-erasures --since <restore point> --dir <folder with the audit/*.jsonl.gz files> [--apply]`. Without `--apply` it only lists. An operator downloads the files first. A request made after the restore point is missing from the restored database, so the script first creates its `erasures` row from the audit entry, with the same id and people. Expired rejections need no replay: the nightly job finds them again.

- [ ] Tests: a database restored to before a deletion → the replay erases the same family, also when the request itself is missing. Running it twice changes nothing. A family that is blocked in the restored state is listed for a person to settle and is not skipped silently.
- [ ] Runbook: the step comes **before** users are let back in. Add it to the next quarterly drill.

## A.8 Review focus
1. The exception in the three guards: narrow, unreachable from `app_api`, off again after the transaction.
2. Shared data: another family's phone, relation, link or Twilio record is never removed.
3. Deleting a row logs its `before`, so A1 must cover every table whose rows are deleted.
4. Zero balance is checked inside the deleting transaction, with the accounts locked.
5. Late phone handovers still arrive.
6. No name, phone or file key in logs, alerts or job data.

---

# Part B: misuse alerts

## B.1 The signals

| Signal (spec §9) | Measured today | Missing | Starting limit (setting) |
|---|---|---|---|
| Many records opened | **Nothing.** Opening a family writes no trace. | A count of families opened, per person | more than **60** different families in a clock hour (`alertOpensPerHour`) |
| Many exports | `export_requested` (PDF), `households_exported` and `program_members_exported` (CSV, with `rows`). More than 20 PDFs in 24 hours already alert (migration 0045). | CSV files are not counted, and one CSV can hold the whole list. The statement as CSV (`GET /api/ledger/persons/:id/statement.csv`) **writes no entry at all.** | more than **20** exports (`alertExportsPerDay`) or **500** families in CSV files (`alertExportRowsPerDay`), in 24 hours |
| Many ID numbers shown | `id_decrypt` | The alert | more than **10** different people in 24 hours (`alertIdsPerDay`) |
| Unusual hours | The country's `time_zone`, and the time of each entry | Working hours; the alert | **5** or more families, exports or ID numbers outside **06:00 to 22:00** (`alertOffHours`, `workStart`, `workEnd`), once per night |

**Two gaps in the spec's logged reads** ("opening medical details … and every export are all recorded"): opening medical details, and the statement as CSV. Task B1 closes both.

## B.2 Calls made in this plan
1. **Opening** means the family page, `GET /api/households/:id`. Reloading it in the same hour counts once. Lists, search results and phone lists for distributions do not count. Printed sign sheets do not count as exports: they are part of every distribution, and each is logged (`sheet_printed`, with the number of families).
2. **Counted by a job every 15 minutes,** never inside the request. If counting an opening fails, the page still opens and the failure is logged. **The entry for medical details is different:** as with ID numbers, if it cannot be written, the details are not shown.
3. **Limits are per country,** in the country settings, changed by a System Admin only; every change is already logged. A person's activity is counted per country.
4. **One alert** per person, country and signal in 24 hours.
5. **Who is told:** every active System Admin **except the person it is about,** in the bell and by email. There is always another one: the system keeps at least two. The Country Manager is not told, because the alert may be about them.
6. **Known false alarms:** the days before a distribution, the yearly review, Ramadan nights, and System Admins working from another time zone. So the text says "This can be normal", the hours can be changed per country, and **the unusual-hours signal leaves System Admins out**. The other signals include them.
7. **Weekends are not treated as unusual,** because distributions can fall on them.
8. **Openings are kept 90 days,** then deleted. The alert and its review stay.
9. **`record_opens` has no audit trigger,** a deliberate exception to the rule for new tables. It is itself a log: each opening would be written twice and its cleanup a third time. `rate_counters` (0055) is left out for the same reason.
10. **The existing export alert moves into this job,** so there is one mechanism. It may come up to 15 minutes later than today.

## B.3 Tasks

### Task B1: record openings, and the two missing entries

**Files:** migration `*_record_opens.sql`; `db/record-opens.test.ts`; `apps/api/src/modules/families/households.service.ts` (`get`); `apps/api/src/modules/families/record-opens.e2e.test.ts`; `apps/api/src/modules/money/ledger.controller.ts` and the read service behind `statementCsv`, with its test.

**Interfaces:**
- `record_opens (user_id, household_id, country_id, hour timestamptz, opened_at timestamptz default now(), primary key (user_id, household_id, hour))`. FORCE RLS; insert and read only through definer functions.
- `app.record_open(p_household uuid) returns void`: a second opening in the same hour changes nothing. The user comes from the session and the country from the household. The API calls it inside a savepoint: without one, a failure would abort the page's whole transaction.
- When the page contains medical answers, the API writes the business entry `medical_view` `{householdId, countryId, area: 'medical'}` in the page's own transaction, outside the savepoint. It is written on every load, as `document_view` and `id_decrypt` are.
- `statement_exported` `{personId, countryId}`, in the transaction that reads the statement.

- [ ] Tests:
  - Two openings in one hour → one row; the next hour → a second.
  - A refused or missing family → no row.
  - `record_open` fails → 200 with the full page, one error line without names, and `medical_view` is still written. `medical_view` fails → no medical answers are sent.
  - With `medical` and medical answers on file → one `medical_view` per load. Without the permission → none. A reader of the audit log without `medical` does not see it.
  - `app_api` cannot read, change or delete rows directly.
  - A statement as CSV → one `statement_exported`, without a name.

### Task B2: the limits and the job

**Files:** migration `*_misuse_alerts.sql`; `db/misuse-alerts.test.ts`; `packages/shared/src/schemas/countries.ts`, `packages/shared/src/email.ts`; `apps/worker/src/jobs/misuse-check.ts` and test; `apps/worker/src/boss.ts`, `render.ts`; `apps/api/src/modules/reporting/exports.service.ts` and its e2e test (the old alert goes).

**Interfaces:**
- `misuse_alerts (id, country_id, user_id, signal: opens | exports | export_rows | ids | off_hours, count, limit_value, window_from, window_to, created_at, reviewed_at, reviewed_by, note)`. FORCE RLS, audit trigger, one row per person, country, signal and window.
- `app.misuse_check(p_now timestamptz) returns table (alert_id uuid, recipient uuid)`: definer, `app_worker` only. Inserts the alerts and the notices in one transaction.
- Notice kind `misuse_alert`, payload `{userId, signal, count, alertId}`. The kind check in the new migration must repeat every kind of 0110.
- Email template `misuse_alert`, variables `recipientName`, `actorName`, `link` (already allowed). It names the staff member and never a family.
- `runMisuseCheck(db, enqueueEmail, log, now)`, every 15 minutes. It also deletes openings older than 90 days.

- [ ] Tests:
  - For opens, exports, rows and ID numbers: exactly at the limit → none; one more → one alert with the right count. For unusual hours: 4 → none, 5 → one.
  - One CSV with 501 rows → `export_rows`. 20 PDFs and one CSV → `exports`. A file covering two countries counts in both, with all its rows: the entry does not split them. A statement as CSV counts as an export.
  - 15 minutes later, still over → no second alert. 24 hours later → a new one.
  - Unusual hours use the country's zone, also on the days the clocks change. 21:59 is normal and 22:00 is not; 05:59 is not and 06:00 is. The night over midnight is one window.
  - A System Admin at 03:00 → no `off_hours`, but still `opens` over 60.
  - The person it is about gets neither notice nor email; every other active System Admin gets one of each; deactivated ones get none.
  - A changed limit applies at the next run. A country without settings uses the defaults.
  - The job stopped for an hour → the finished hour is still checked at the next run.
  - No family name, code or id in the notice or the email.

### Task B3: review the alerts

**Files:** `apps/api/src/modules/audit/alerts.controller.ts`, `alerts.service.ts`, `alerts.e2e.test.ts`; `apps/web/src/features/audit/Alerts.tsx` and test; `apps/web/src/app/NotificationBell.tsx`; `apps/api/src/modules/notify/notifications.service.ts`; the country settings page; both i18n files; `apps/web/e2e/visual/audit.spec.ts`. Alerts are a second tab of the Audit page (mockup: `AuditLog.dc.html`, which has no alerts; use its look).

**Interfaces (all `users`, which only a System Admin can hold):**
- `GET /api/alerts?cursor=`: person, country, signal, count, limit, time, reviewed by.
- `GET /api/alerts/:id`: also what is behind it, as time and reference code or export kind. Openings older than 90 days are shown as "no longer kept".
- `POST /api/alerts/:id/review {note?}`.

- [ ] Tests:
  - A Country Manager → 403, with the reason and who can open it.
  - The person it is about marks it reviewed → 403 `alert_about_you`: "Another System Admin must review it".
  - Reviewed twice → the first review stays.
  - The bell opens the alert and has its own text. Unknown kinds fall back to the zakat text today, so this kind needs its own branch.
  - Text: "{name} opened {count} families between {from} and {to}. This can be normal, for example before a distribution."
  - Settings: the limits and hours save, refuse 0 and equal start and end times, and each shows its default.
  - Visual spec with `forEachLook`.

## B.4 Review focus
1. Nothing here can refuse, delay or fail a normal request.
2. The check reads `audit_log` by time (`audit_log_at_idx`); measure it with a year of rows.
3. Nobody can silence an alert about themselves.
4. An alert's notice or email never identifies a family; the list behind it needs `users`.

---

# Order

| Step | Why then |
|---|---|
| A1 | Before the first real family. Small, and stands alone. |
| B1 to B3 | Any time. B1 early: openings before it are not recorded. |
| A2 to A6 | Needed when the first request can come. A3 needs A1. |

# Found while writing this
1. **API answers are never cleaned up** (`idempotency_keys`): fixed in A4. It could be done sooner on its own.
2. **Opening medical details, and downloading a statement as CSV, are not logged,** although the spec requires both: fixed in B1.
3. **The nightly audit export probably fails on the server.** It reads and lists the audit bucket (`apps/worker/src/jobs/audit-export.ts`), but the server's role may only write to it (`infra/lib/compute-stack.ts`). Seen in code, not checked on staging. Look for the audit export job in the failed-job alerts, and for files in the bucket. Fix it with the production preparation: A6 depends on those files.

# Not checked
- No query was run on any database, and nothing on AWS or Twilio was opened.
- The Twilio facts come from its public documentation, which does not say whether a message still being sent can be deleted.
- The phone intake and the wakalah wording are still being built. Their new columns must be added to A.3; the column test of A3 will ask for them.
