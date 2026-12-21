export const PERMISSIONS = [
  'dashboard', 'intake', 'beneficiaries', 'records', 'records_edit', 'medical', 'distributions', 'locations',
  'messages', 'zakat_assessment', 'export', 'audit', 'form_editor', 'country_settings',
  'programs', 'tags', 'document_types', 'zakat_settings',
  'approve_applications', 'approve_overrides', 'rates', 'ledger_record_spend', 'ledger_payout_revoke',
  // Added in Phase 1: user administration, and read-only zakat review for the Sharia reviewer.
  'users', 'zakat_review',
  // Added in Phase 3a: logging assistance events (Case Worker, Country Manager; not locked).
  'assistance_log',
  // Added in Phase 3b: partner organizations (System Admin, Country Manager; not locked).
  'partners',
  // Added in Phase 4b: invitations; Twilio messaging settings and the legacy consent migration (System Admin only, locked).
  'invitations', 'messaging_settings', 'consent_migration',
  // Added 2026-12-21 (roles decision): read-only distributions for System Admin, the read-only Programs page for Case Worker.
  'distributions_view', 'programs_view',
] as const;
export type PermissionName = (typeof PERMISSIONS)[number];

export const ROLES = [
  'system_admin', 'country_manager', 'finance', 'case_worker', 'intake_only', 'view_only', 'sharia_reviewer',
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_PERMISSIONS: Record<Role, PermissionName[]> = {
  // Global admin: sets the system up and watches. No rates or ledger, and no family or money work (no intake,
  // records_edit, assistance_log or distributions): separation of duties for zakat funds. Distributions are read-only.
  system_admin: [
    'dashboard', 'beneficiaries', 'records', 'distributions_view', 'locations', 'messages', 'export', 'audit', 'form_editor',
    'country_settings', 'programs', 'tags', 'document_types', 'zakat_settings', 'users',
    'approve_applications', 'approve_overrides', 'partners', 'invitations', 'messaging_settings', 'consent_migration',
  ],
  country_manager: [
    'dashboard', 'intake', 'beneficiaries', 'records', 'records_edit', 'distributions', 'locations', 'messages', 'export',
    'audit', 'tags', 'zakat_assessment', 'zakat_review', 'approve_applications', 'approve_overrides', 'assistance_log', 'partners', 'invitations',
  ],
  finance: ['dashboard', 'rates', 'ledger_record_spend', 'ledger_payout_revoke'],
  case_worker: ['dashboard', 'intake', 'beneficiaries', 'records', 'records_edit', 'zakat_assessment', 'distributions', 'assistance_log', 'invitations', 'programs_view'],
  intake_only: ['intake', 'invitations'],
  view_only: ['dashboard', 'beneficiaries', 'records'],
  sharia_reviewer: ['zakat_settings', 'zakat_review'],
};

/**
 * Locked permissions: only these roles may ever hold them. A per-person override cannot grant
 * one to anyone outside the listed roles. `medical` is deliberately not locked: no role holds it,
 * it is granted only by override.
 */
export const LOCKED: Partial<Record<PermissionName, Role[]>> = {
  document_types: ['system_admin'],
  country_settings: ['system_admin'],
  programs: ['system_admin'],
  users: ['system_admin'],
  zakat_settings: ['system_admin', 'sharia_reviewer'],
  rates: ['finance'],
  ledger_record_spend: ['finance'],
  ledger_payout_revoke: ['finance'],
  approve_applications: ['country_manager', 'system_admin'],
  approve_overrides: ['country_manager', 'system_admin'],
  messaging_settings: ['system_admin'],
  consent_migration: ['system_admin'],
};
