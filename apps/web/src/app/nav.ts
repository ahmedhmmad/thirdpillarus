import { hasPermission, type Me } from '../features/auth/me';

/** The section a route belongs to (its `handle.section` in routes.tsx); it picks the tab row above the page. */
export type Section = 'admin' | 'beneficiaries';

export interface Tab { to: string; labelKey: string }

/** Either one opens the Users screen: a System Admin's, or a Country Manager's own staff. */
export const USERS_PERMISSIONS = ['users', 'staff_accounts'] as const;

/** Admin & settings tabs, in mockup order. Countries is ungated (as its route is); the others keep today's nav gates. */
export function adminTabs(me: Me | undefined): Tab[] {
  const tabs: Tab[] = [];
  if (USERS_PERMISSIONS.some((p) => hasPermission(me, p))) tabs.push({ to: '/users', labelKey: 'nav.users' });
  tabs.push({ to: '/countries', labelKey: 'nav.countries' });
  if (hasPermission(me, 'programs')) tabs.push({ to: '/program-settings', labelKey: 'nav.programSettings' });
  if (hasPermission(me, 'zakat_settings')) tabs.push({ to: '/zakat-settings', labelKey: 'nav.zakatSettings' });
  if (hasPermission(me, 'partners')) tabs.push({ to: '/partners', labelKey: 'nav.partners' });
  if (hasPermission(me, 'rates')) tabs.push({ to: '/rates', labelKey: 'nav.rates' });
  if (hasPermission(me, 'document_types')) tabs.push({ to: '/document-types', labelKey: 'nav.documentTypes' });
  if (hasPermission(me, 'form_editor')) tabs.push({ to: '/form-settings', labelKey: 'nav.formSettings' });
  if (hasPermission(me, 'tags')) tabs.push({ to: '/tags', labelKey: 'nav.tags' });
  if (hasPermission(me, 'messaging_settings')) tabs.push({ to: '/settings/messaging', labelKey: 'nav.messaging' });
  if (hasPermission(me, 'messages') || hasPermission(me, 'messaging_settings')) tabs.push({ to: '/settings/emails', labelKey: 'nav.emailTemplates' });
  if (hasPermission(me, 'consent_migration')) tabs.push({ to: '/consent-migration', labelKey: 'nav.consentMigration' });
  if (hasPermission(me, 'audit')) tabs.push({ to: '/audit', labelKey: 'nav.audit' });
  return tabs;
}

/** Importing needs both permissions in one country (as the Import screen checks). */
const canImport = (me: Me | undefined) =>
  Boolean(me?.countries.some((c) => c.permissions.includes('beneficiaries') && c.permissions.includes('approve_applications')));

/** The Money view of Needs review: Country Managers (approve_overrides) and Finance (a ledger permission). */
export const MONEY_PERMS = ['approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'] as const;
export const canSeeMoney = (perms: readonly string[]): boolean => MONEY_PERMS.some((p) => perms.includes(p));
const meCanSeeMoney = (me: Me | undefined) => MONEY_PERMS.some((p) => hasPermission(me, p));

/** The Distributions view of Needs review (collected twice, families added at the table, closed without a sheet): Country Managers (approve_overrides). */
export const canSeeDistributions = (perms: readonly string[]): boolean => perms.includes('approve_overrides');

/**
 * Beneficiary views, the mockup's five tabs. Completed reviews is the review queue's `?view=done`. Money, Distributions, Messaging and
 * Possible same home are filters inside Needs review, so they keep that tab current; Finance, without the queue, starts at Money.
 */
export function viewTabs(me: Me | undefined): Tab[] {
  const tabs: Tab[] = [];
  const beneficiaries = hasPermission(me, 'beneficiaries');
  if (beneficiaries) tabs.push({ to: '/beneficiaries', labelKey: 'nav.allBeneficiaries' });
  if (beneficiaries) tabs.push({ to: '/beneficiaries/by-program', labelKey: 'nav.byProgram' });
  if (beneficiaries || hasPermission(me, 'zakat_review')) {
    tabs.push({ to: '/review', labelKey: 'nav.review' });
    tabs.push({ to: '/review?view=done', labelKey: 'nav.reviewDone' });
  } else if (meCanSeeMoney(me)) tabs.push({ to: '/review?view=money', labelKey: 'nav.review' });
  if (hasPermission(me, 'invitations')) tabs.push({ to: '/invitations', labelKey: 'nav.invitations' });
  return tabs;
}

/** The pages behind "More" at the end of the tab row: used now and then, and not in the mockup. */
export function moreViews(me: Me | undefined): Tab[] {
  const tabs: Tab[] = [];
  if (hasPermission(me, 'beneficiaries')) tabs.push({ to: '/program-backlog', labelKey: 'nav.programBacklog' });
  if (canImport(me)) tabs.push({ to: '/import', labelKey: 'nav.import' });
  // consent follow-up items of the legacy migration: a System Admin, or a Country Manager of the country
  if (hasPermission(me, 'consent_migration') || hasPermission(me, 'approve_overrides')) tabs.push({ to: '/consent-exceptions', labelKey: 'nav.consentFollowUp' });
  return tabs;
}

/** Where "Admin & settings" leads: the first admin tab the user can open. */
export function adminHome(me: Me | undefined): string {
  return adminTabs(me)[0]!.to;
}

/** Where "Beneficiaries" leads, or null when the item is hidden. */
export function beneficiariesHome(me: Me | undefined): string | null {
  if (hasPermission(me, 'beneficiaries')) return '/beneficiaries';
  if (hasPermission(me, 'zakat_review')) return '/review';
  if (hasPermission(me, 'invitations')) return '/invitations';
  return null;
}

/**
 * Where the sidebar's "Needs review" item leads for a user with money-review access but no queue access (Finance), or null.
 * Everyone with the queue reaches Needs review through Beneficiaries.
 */
export function moneyReviewHome(me: Me | undefined): string | null {
  return meCanSeeMoney(me) && beneficiariesHome(me) === null ? '/review?view=money' : null;
}

/** A tab is current when the path matches and both are, or both are not, Completed reviews (`view=done`). */
export function isCurrentTab(to: string, pathname: string, search: string): boolean {
  const target = new URL(to, 'http://x');
  const done = (params: URLSearchParams) => params.get('view') === 'done';
  return target.pathname === pathname && done(target.searchParams) === done(new URLSearchParams(search));
}

/**
 * Where a tab links. On its own page it keeps the current parameters (kind, mine…) except `country`, and sets or clears
 * only `view`, as the Review page's old open/done buttons did. To another page it links as declared.
 */
export function tabHref(to: string, pathname: string, search: string): string {
  const target = new URL(to, 'http://x');
  if (target.pathname !== pathname) return to;
  const next = new URLSearchParams(search);
  next.delete('country'); // the workspace carries the country; a views link never fights it
  const view = target.searchParams.get('view');
  if (view) next.set('view', view);
  else next.delete('view');
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** The ledger permissions: either one opens the Wakalah & held zakat screens (Finance holds both). */
export const LEDGER_PERMISSIONS = ['ledger_record_spend', 'ledger_payout_revoke'] as const;

/** Where "Wakalah & held zakat" leads, or null when the item is hidden (Finance only, not System Admin). */
export function ledgerHome(me: Me | undefined): string | null {
  return LEDGER_PERMISSIONS.some((p) => hasPermission(me, p)) ? '/ledger' : null;
}

/**
 * Where "Log assistance" leads, or null when the item is hidden. In 3a it needs `assistance_log` (Case Worker, Country
 * Manager); Finance's held-trust spends start from the ledger page instead.
 */
export function logAssistanceHome(me: Me | undefined): string | null {
  return hasPermission(me, 'assistance_log') ? '/assistance/new' : null;
}

/**
 * Where "Distributions" leads, or null when the item is hidden (it needs `distributions`, or `distributions_view` for System Admin's
 * view-only screens). Someone given only `locations` starts at the locations, which are otherwise reached from the list.
 */
export function distributionsHome(me: Me | undefined): string | null {
  if (hasPermission(me, 'distributions') || hasPermission(me, 'distributions_view')) return '/distributions';
  return hasPermission(me, 'locations') ? '/locations' : null;
}

/** Where "Programs" leads, or null when the item is hidden (`programs`, or `programs_view` for the view-only page of a Case Worker or Country Manager). */
export function programsHome(me: Me | undefined): string | null {
  return hasPermission(me, 'programs') || hasPermission(me, 'programs_view') ? '/programs' : null;
}

/** Where "Messages" leads, or null when the item is hidden (it needs the `messages` permission in some country). */
export function messagesHome(me: Me | undefined): string | null {
  return hasPermission(me, 'messages') ? '/messages' : null;
}
