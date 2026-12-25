-- The audit log keeps who changed which column and when, but not the personal text itself (owner's decision,
-- 2026-12-25). Each night's copy of the log is locked for years, so text stored there could never be deleted.
-- attach_audit replaces the earlier list: columns that were hidden before are repeated here.
-- Already right and left alone: medical_needs, documents, intake_submissions, public_drafts, inbound_messages,
-- digital_ids, call_logs, program_suggestions, report_exports, intake_files.

select app.attach_audit('persons', array['name_ar', 'name_en', 'name_search', 'dob', 'gender', 'marital_status',
  'id_number_enc', 'id_last4', 'id_hmac', 'details']);
select app.attach_audit('households', array['address', 'housing', 'head_sort_name', 'family_type']);
select app.attach_audit('person_relations', array['status', 'details']);
select app.attach_audit('person_contacts', array['email', 'consent']);
select app.attach_audit('phone_numbers', array['e164']);
select app.attach_audit('case_notes', array['body']);
select app.attach_audit('outside_aid_entries', array['organisation', 'aid_type', 'amount', 'note']);
select app.attach_audit('program_fit_decisions', array['reason_text', 'extra']);
select app.attach_audit('review_items', array['note', 'decision']);
select app.attach_audit('assessment_reviews', array['reason']);
select app.attach_audit('zakat_assessments', array['answers', 'change_detail']);
select app.attach_audit('wakalah_authorizations', array['witness_name', 'witness_name_2', 'other_project', 'revoke_reason']);
select app.attach_audit('distribution_recipients', array['override_note', 'denied_reason']);
select app.attach_audit('import_rows', array['household_key', 'raw', 'messages', 'parse_messages', 'id_enc', 'id_last4', 'id_hmac']);
select app.attach_audit('invitations', array['name', 'email', 'cancel_reason', 'token_hash', 'token_ciphertext']);
select app.attach_audit('outbox_messages', array['email', 'vars', 'body', 'last_error']);
select app.attach_audit('messaging_consents', array['email', 'evidence']);
select app.attach_audit('consent_exceptions', array['detail', 'resolution']);
select app.attach_audit('home_match_reviews', array['address_hash_a', 'address_hash_b', 'reasons']);
