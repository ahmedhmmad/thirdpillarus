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
  // Added 2026-12-21 (roles decision): read-only distributions for System Admin, the read-only Programs page for Case Worker
  // (and, since 2026-12-22, Country Manager).
  'distributions_view', 'programs_view',
  // Added 2026-12-23: locking and unlocking a country. System Admin; given to one Country Manager at a time.
  'country_lock',
  // Added 2026-12-24: registering staff of one's own country (STAFF_ROLES only). No role holds it: a System Admin gives it to one
  // Country Manager at a time.
  'staff_accounts',
] as const;
export type PermissionName = (typeof PERMISSIONS)[number];

export const ROLES = [
  'system_admin', 'country_manager', 'finance', 'case_worker', 'intake_only', 'view_only', 'sharia_reviewer',
] as const;
export type Role = (typeof ROLES)[number];

/** The only roles a holder of `staff_accounts` may give a new person, or act on. app.staff_roles() in SQL is the same list (db/staff-accounts.test.ts). */
export const STAFF_ROLES = ['case_worker', 'intake_only', 'view_only'] as const satisfies readonly Role[];
export type StaffRole = (typeof STAFF_ROLES)[number];

export const ROLE_PERMISSIONS: Record<Role, PermissionName[]> = {
  // Global admin: sets the system up and watches. No rates or ledger, and no family or money work (no intake,
  // records_edit, assistance_log or distributions): separation of duties for zakat funds. Distributions are read-only.
  system_admin: [
    'dashboard', 'beneficiaries', 'records', 'distributions_view', 'locations', 'messages', 'export', 'audit', 'form_editor',
    'country_settings', 'programs', 'tags', 'document_types', 'zakat_settings', 'users',
    'approve_applications', 'approve_overrides', 'partners', 'invitations', 'messaging_settings', 'consent_migration', 'country_lock',
  ],
  country_manager: [
    'dashboard', 'intake', 'beneficiaries', 'records', 'records_edit', 'distributions', 'locations', 'messages', 'export',
    'audit', 'tags', 'zakat_assessment', 'zakat_review', 'approve_applications', 'approve_overrides', 'assistance_log', 'partners', 'invitations', 'programs_view',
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
  users: ['system_admin'],
  zakat_settings: ['system_admin', 'sharia_reviewer'],
  rates: ['finance'],
  ledger_record_spend: ['finance'],
  ledger_payout_revoke: ['finance'],
  approve_applications: ['country_manager', 'system_admin'],
  approve_overrides: ['country_manager', 'system_admin'],
  messaging_settings: ['system_admin'],
  consent_migration: ['system_admin'],
  country_lock: ['country_manager', 'system_admin'],
  staff_accounts: ['country_manager'], // a System Admin already has `users`
};

/**
 * Permissions that are not about one country: whoever holds one anywhere uses it for the whole organisation. For a System Admin
 * (every country) each is one answer: taken away in one country, it is taken away in all of them (`takenEverywhere`).
 */
export const ORG_WIDE: readonly PermissionName[] = ['users', 'document_types', 'zakat_settings', 'messaging_settings', 'consent_migration'];

/** The organisation-wide permissions a System Admin does not hold in any country, from their per-person changes in all of them. */
export const takenEverywhere = (changes: Iterable<PermissionOverride>): PermissionName[] =>
  [...changes].filter((c) => c.effect === 'revoke' && ORG_WIDE.includes(c.permission)).map((c) => c.permission);

/** Roles that can never hold more than this, whatever is ticked for the person (mockup: Users & roles). */
export const ROLE_LIMIT: Partial<Record<Role, PermissionName[]>> = {
  view_only: ['dashboard', 'beneficiaries', 'records', 'medical', 'export'],
  intake_only: ['dashboard', 'intake', 'invitations'],
};

/** Edit permission → its read-only one. Edit always includes view; taking view away takes edit away. */
export const VIEW_OF: Partial<Record<PermissionName, PermissionName>> = {
  programs: 'programs_view',
  distributions: 'distributions_view',
  records_edit: 'records',
};
const EDIT_OF = Object.fromEntries(Object.entries(VIEW_OF).map(([edit, view]) => [view, edit])) as Partial<Record<PermissionName, PermissionName>>;

export type Effect = 'grant' | 'revoke';
export interface PermissionOverride { permission: PermissionName; effect: Effect }

/**
 * Why `p` cannot be given to a person holding `roles`, or null when it can: `onlyRoles` when it is locked to roles they do
 * not hold, `limitedRole` when their role has a ceiling. With several roles, one that allows it is enough.
 */
export function notGivableTo(roles: readonly Role[], p: PermissionName): { onlyRoles: Role[] } | { limitedRole: Role } | null {
  const locked = LOCKED[p];
  const byLock = locked ? roles.filter((r) => locked.includes(r)) : roles;
  if (locked && !byLock.length) return { onlyRoles: locked };
  if (byLock.some((r) => !ROLE_LIMIT[r] || ROLE_LIMIT[r].includes(p))) return null;
  return { limitedRole: byLock[0] ?? 'view_only' };
}

/** One permission from roles and per-person changes, before the view/edit rule. */
function own(roles: readonly Role[], effect: Effect | undefined, p: PermissionName): boolean {
  if (effect === 'revoke') return false;
  // A role confers p only if p is not locked, or the role is on the locked list.
  if (roles.some((r) => ROLE_PERMISSIONS[r].includes(p) && (!LOCKED[p] || LOCKED[p].includes(r)))) return true;
  return effect === 'grant' && notGivableTo(roles, p) === null;
}

/**
 * Whether a person holding `roles` in a country has `p` there, given their per-person changes. The only decision there is: the
 * API, the web form and app.staff_has_permission (SQL, compared by permission-sql.e2e.test.ts) all follow it.
 */
export function decidePermission(roles: readonly Role[], effectOf: (p: PermissionName) => Effect | undefined, p: PermissionName): boolean {
  if (!roles.length) return false; // Spec §3: a role in the country is required; per-person changes only adjust it.
  const view = VIEW_OF[p];
  if (view) return own(roles, effectOf(p), p) && effectOf(view) !== 'revoke';
  const edit = EDIT_OF[p];
  return own(roles, effectOf(p), p) || (edit !== undefined && decidePermission(roles, effectOf, edit));
}

/** Everything the person holds in a country, in PERMISSIONS order. */
export function effectivePermissions(roles: readonly Role[], overrides: readonly PermissionOverride[] = []): PermissionName[] {
  const effects = new Map(overrides.map((o) => [o.permission, o.effect]));
  return PERMISSIONS.filter((p) => decidePermission(roles, (x) => effects.get(x), p));
}

/** What the roles give by themselves. */
export const defaultPermissions = (roles: readonly Role[]): PermissionName[] => effectivePermissions(roles);

/** The roles that bring `p` by themselves; a view permission also comes with its edit. */
export const rolesHolding = (p: PermissionName): Role[] => ROLES.filter((r) => defaultPermissions([r]).includes(p));

/** Where any one of `perms` is enough, the one a refusal names: the first, or its view permission when that is in the list too. */
export function namedPermission(perms: readonly [PermissionName, ...PermissionName[]]): PermissionName {
  const view = VIEW_OF[perms[0]];
  return view && perms.includes(view) ? view : perms[0];
}

/** The list with the view permission of every edit permission in it, in PERMISSIONS order. */
export const withViews = (perms: readonly PermissionName[]): PermissionName[] => {
  const all = new Set([...perms, ...perms.flatMap((p) => VIEW_OF[p] ?? [])]);
  return PERMISSIONS.filter((p) => all.has(p));
};

/** The fewest per-person changes that turn the roles' defaults into exactly `wanted` (plus the views it includes). */
export function overridesFor(roles: readonly Role[], wanted: readonly PermissionName[]): PermissionOverride[] {
  const want = new Set(withViews(wanted));
  const effects = new Map<PermissionName, Effect>();
  // Edits before views: a view that the edit already settles needs no change of its own.
  for (const p of [...PERMISSIONS].sort((a, b) => Number(a in EDIT_OF) - Number(b in EDIT_OF))) {
    if (decidePermission(roles, (x) => effects.get(x), p) !== want.has(p)) effects.set(p, want.has(p) ? 'grant' : 'revoke');
  }
  return PERMISSIONS.flatMap((permission) => (effects.has(permission) ? [{ permission, effect: effects.get(permission)! }] : []));
}

/** True when one person could register, approve and pay a family alone: the admin is warned and must confirm. */
export const combinesDuties = (perms: readonly PermissionName[]): boolean =>
  perms.includes('approve_applications') && (perms.includes('distributions') || (perms.includes('intake') && perms.includes('assistance_log')));
