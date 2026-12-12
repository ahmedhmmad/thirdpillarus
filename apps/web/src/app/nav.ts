import { hasPermission, type Me } from '../features/auth/me';

/** The section a route belongs to (its `handle.section` in routes.tsx); it picks the tab row above the page. */
export type Section = 'admin' | 'beneficiaries';

export interface Tab { to: string; labelKey: string }

/** Admin & settings tabs, in mockup order. Countries is ungated (as its route is); the others keep today's nav gates. */
export function adminTabs(me: Me | undefined): Tab[] {
  const tabs: Tab[] = [];
  if (hasPermission(me, 'users')) tabs.push({ to: '/users', labelKey: 'nav.users' });
  tabs.push({ to: '/countries', labelKey: 'nav.countries' });
  if (hasPermission(me, 'zakat_settings')) tabs.push({ to: '/zakat-settings', labelKey: 'nav.zakatSettings' });
  if (hasPermission(me, 'rates')) tabs.push({ to: '/rates', labelKey: 'nav.rates' });
  if (hasPermission(me, 'audit')) tabs.push({ to: '/audit', labelKey: 'nav.audit' });
  return tabs;
}

/** Importing needs both permissions in one country (as the Import screen checks). */
const canImport = (me: Me | undefined) =>
  Boolean(me?.countries.some((c) => c.permissions.includes('beneficiaries') && c.permissions.includes('approve_applications')));

/** Beneficiary views, with today's gates. Completed reviews is the review queue's `?view=done`. */
export function viewTabs(me: Me | undefined): Tab[] {
  const tabs: Tab[] = [];
  const beneficiaries = hasPermission(me, 'beneficiaries');
  if (beneficiaries) tabs.push({ to: '/beneficiaries', labelKey: 'nav.allBeneficiaries' });
  if (beneficiaries || hasPermission(me, 'zakat_review')) {
    tabs.push({ to: '/review', labelKey: 'nav.review' });
    tabs.push({ to: '/review?view=done', labelKey: 'nav.reviewDone' });
  }
  if (canImport(me)) tabs.push({ to: '/import', labelKey: 'nav.import' });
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
  return null;
}

/** A tab is current when the path matches and so does its `view` parameter (Needs review vs Completed reviews). */
export function isCurrentTab(to: string, pathname: string, search: string): boolean {
  const target = new URL(to, 'http://x');
  const here = new URLSearchParams(search);
  return target.pathname === pathname && (target.searchParams.get('view') ?? '') === (here.get('view') ?? '');
}
