/**
 * What happens to every table and column when a family's personal data is deleted (app.erase_family, 0118; plan of 2026-12-25, A.3).
 * erasure-columns.test.ts compares this with the real schema: a new table, or a new column of a table whose rows stay, fails until somebody
 * decides here whether the deletion must clear it. Adding one that holds something about a family also needs a change of app.erase_family,
 * of app.erasure_leftovers, and of the seeded family in full-family.ts.
 */

/** The family's rows are deleted. */
export const ROWS_DELETED = [
  'person_relations', 'person_contacts', 'household_links', 'home_match_reviews', 'case_notes', 'call_logs', 'outside_aid_entries',
  'medical_needs', 'person_tags', 'person_tag_history', 'program_fit_decisions', 'program_suggestions', 'program_suggestion_baselines', 'import_rows',
  'inbound_messages', 'inbound_media',
];

/** Some of the family's rows are deleted, the others stay as they are. */
export const SOME_ROWS_DELETED: Record<string, string> = {
  documents: 'every document but a proof of payment',
  intake_files: 'the photographed documents; the signature and thumbprint of a wakalah stay',
  phone_numbers: 'a number that no other family uses',
};

/** The rows stay: the columns that are cleared or closed, and the ones that are kept. */
export const ROWS_STAY: Record<string, { cleared: string; kept: string }> = {
  persons: {
    cleared: 'name_ar name_en name_search dob gender marital_status id_number_enc id_last4 id_hmac photo_document_id details',
    kept: 'id country_id household_id role_in_household deceased created_by created_at',
  },
  households: {
    cleared: 'address housing head_sort_name family_type status',
    kept: 'id country_id ref_code intake_source preferred_language case_worker_id collected_twice approved_at approved_by created_by created_at flagged_fraud_at form_version outside_aid_reviewed_on erased_at',
  },
  intake_submissions: {
    cleared: 'payload',
    kept: 'id country_id status submitted_at household_ids created_by created_at updated_at device_id signed_at flags',
  },
  invitations: {
    cleared: 'name phone_number_id email token_ciphertext cancel_reason',
    kept: 'id country_id language token_hash status expires_at sent_by replaced_by draft_id opened_count last_step household_ids created_at',
  },
  review_items: {
    cleared: 'decision note status',
    kept: 'id country_id kind household_id person_id assessment_id assigned_to decided_by decided_at created_by created_at decision_count program_id',
  },
  assessment_reviews: {
    cleared: 'reason',
    kept: 'id country_id review_item_id person_id assessment_id decision_assessment_id assigned_to decision decided_by decided_at created_by created_at',
  },
  enrollments: {
    cleared: 'status',
    kept: 'id country_id household_id person_id program_id started_on review_item_id created_by created_at',
  },
  zakat_assessments: {
    cleared: 'answers change_detail',
    kept: 'id country_id person_id settings_version_id rate_ids nisab_usd_minor net_wealth_usd_minor outcome reasons close_to_nisab change_reason_kind created_by created_at',
  },
  zakat_eligibility_determinations: {
    cleared: 'valid_to',
    kept: 'id country_id person_id status reason valid_from assessment_id rate_ids settings_version_id created_by created_at',
  },
  wakalah_authorizations: {
    cleared: 'revoked_at revoked_by revoke_reason',
    kept: 'id country_id person_id signed_by_person_id on_behalf_of_minor scopes other_project wording_version consent_method witness_name witness_name_2 staff_user_id valid_from valid_until created_by created_at',
  },
  distribution_recipients: {
    cleared: 'override_note denied_reason',
    kept: 'id country_id distribution_id household_id person_id station_id via status added_by added_at override_reason removed_at amount_minor',
  },
  collection_files: {
    cleared: 'removed_at',
    kept: 'collection_id country_id distribution_id kind sha256 size content_type s3_key created_at uploaded_at',
  },
  digital_ids: {
    cleared: 'revoked_at revoked_by revoke_reason',
    kept: 'id country_id household_id kind distribution_id token_hash issued_by issued_at holder_person_id holder_role token_ciphertext',
  },
  // names nobody: the family's documents are gone, so the link opens nothing (app.public_upload_link)
  upload_links: { cleared: '', kept: 'id country_id household_id token_hash token_ciphertext issued_by issued_at expires_at' },
  outbox_messages: {
    cleared: 'status suppress_reason phone_number_id email vars body last_error',
    kept: 'id idempotency_key channel recipient_kind recipient_user_id template provider_id cost_minor attempts created_by created_at updated_at sent_at household_id person_id contact_kind purpose country_id language not_before hold_reason fallback_of est_cost_micros cost_micros reconciled_at claimed_at invitation_id outcome_unknown unsubscribe_hash email_template_id',
  },
  messaging_consents: {
    cleared: 'phone_number_id email evidence',
    kept: 'id country_id person_id status purposes channels source wording_version recorded_by recorded_at consented_on batch_id invitation_id stop_event_id',
  },
  consent_exceptions: {
    cleared: 'household_ids person_id detail',
    kept: 'id country_id kind status batch_id phone_number_id resolution created_at resolved_by resolved_at',
  },
  assistance_events: {
    cleared: '',
    kept: 'id country_id household_id person_id collected_by_person_id program_id type type_other method item quantity amount_minor currency fund funding_source event_date eligibility_id wakalah_id rate_id usd_per_unit usd_amount_minor status flag_pending_rate flag_needs_review flag_duplicate duplicate_reason reverses_event_id reference notes proof_document_id source created_by created_at distribution_id collection_id distribution_item_id field_device_id field_digest field_device_time review_reasons',
  },
  ledger_accounts: {
    cleared: '',
    kept: 'id country_id kind person_id currency balance_minor closed_at created_at',
  },
  ledger_entries: {
    cleared: '',
    kept: 'id country_id journal_id account_id currency amount_minor',
  },
  ledger_journals: {
    cleared: '',
    kept: 'id country_id kind person_id event_id reverses_journal_id donor_ref source_ref scope rate_id memo created_by created_at',
  },
  event_resolutions: {
    cleared: '',
    kept: 'id country_id event_id flag reason usd_amount_minor rate_id resolved_by created_at',
  },
  collection_reversals: {
    cleared: '',
    kept: 'id country_id collection_id reversal_event_ids reason created_by created_at',
  },
  reversal_requests: {
    cleared: '',
    kept: 'id country_id target event_id journal_id reason needs_manager needs_finance manager_approved_by manager_approved_at finance_approved_by finance_approved_at rejected_by rejected_at reject_comment status reversal_event_id reversal_journal_id requested_by created_at updated_at',
  },
  field_held_journals: {
    cleared: '',
    kept: 'id event_id country_id held_at manager_id manager_reason finance_id finance_reason journal_id rejected_by reject_reason sadaqah_event_id state',
  },
  duplicate_decisions: {
    cleared: '',
    kept: 'id country_id collection_id outcome reason note decided_by decided_at reversal_request_id reversal_request_ids sadaqah_event_id sadaqah_event_ids',
  },
  distribution_allocations: {
    cleared: '',
    kept: 'id country_id distribution_id run_no funding_id household_id event_id amount_minor created_at',
  },
  collection_events: {
    cleared: '',
    kept: 'id country_id distribution_id recipient_id household_id station_id method mode device_id staff_user_id device_time received_at late duplicate override_reason other_station_reason collected_by_person_id reversed receipt token_hash phone_eligibility_id clock_gap batch_id',
  },
  scan_log: {
    cleared: '',
    kept: 'id country_id distribution_id household_id result token_hash station_id staff_user_id reason created_at',
  },
  signed_sheets: {
    cleared: '',
    kept: 'id country_id distribution_id document_id attached_by attached_at removed_at removed_by',
  },
  override_acks: {
    cleared: '',
    kept: 'id country_id recipient_id acked_by acked_at',
  },
  wakalah_scope_uses: {
    cleared: '',
    kept: 'scope event_type method',
  },
  invitation_consents: {
    cleared: '',
    kept: 'invitation_id purposes channels source wording_version recorded_by recorded_at',
  },
  record_opens: {
    cleared: '',
    kept: 'user_id household_id country_id hour opened_at',
  },
  erasures: {
    cleared: '',
    kept: 'id country_id household_id reason status requested_by requested_at run_after blocked_by cancelled_by cancelled_at erased_at done_at counts',
  },
};

/** Nothing about one family: settings, staff, programs, distributions, counters. Three hold copies that go by themselves: `idempotency_keys`
 * (7 days), `public_drafts` (7 days) and `field_package_chunks` (hourly). `audit_log` has no personal text since 0114.
 * `email_stops` is the do-not-email list: a hash of an address only, kept so that an address that asked for no more email gets none later. */
export const NOT_A_FAMILY = [
  'audit_log', 'consent_migration_batches', 'countries', 'country_unlock_approvals', 'currencies', 'devices',
  'distribution_funding', 'distribution_items', 'distribution_ref_counters', 'distribution_schedule_runs', 'distribution_schedules', 'distribution_staff',
  'distribution_stations', 'distributions', 'document_types', 'field_hubs', 'field_intake_kits', 'field_package_chunks',
  'field_packages', 'field_pin_enrollments', 'field_supervisor_pins', 'form_versions', 'idempotency_keys', 'import_batches',
  'locations', 'messaging_budget_months', 'messaging_config', 'messaging_config_history', 'messaging_country_senders', 'messaging_mappings',
  'messaging_prices', 'messaging_type_settings', 'misuse_alerts', 'outbox_callbacks', 'partner_documents', 'partners', 'program_countries',
  'program_partners', 'program_rules', 'programs', 'public_drafts', 'rate_counters', 'rates',
  'ref_code_counters', 'report_exports', 'report_refresh_state', 'report_snapshots', 'schema_migrations', 'sessions',
  'staff_notifications', 'sync_batches', 'tags', 'twilio_senders', 'twilio_templates', 'upload_field_defaults',
  'user_country_roles', 'user_permission_overrides', 'users', 'wakalah_wordings', 'zakat_settings_versions', 'erasure_items', 'email_stops', 'email_wordings', 'email_templates',
];
