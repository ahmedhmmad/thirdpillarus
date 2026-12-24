import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import { nameFor, type CountryRow } from '../../api/hooks';
import { roleName } from '../../i18n/role-name';
import { isCustomised, type accessGroups, type CountryAccess } from './access-model';

export interface UserRow {
  id: string; email: string; nameEn: string; nameAr: string | null; locale: 'ar' | 'en'; deactivatedAt: string | null;
  roles?: Array<{ countryId: string; role: string }>;
  access?: CountryAccess[];
}

/** How access reads in the list, in the panels and in the questions: country names, joined words, "Case worker · customised". */
export function useAccessWords(countries: CountryRow[]) {
  const { t, i18n } = useTranslation();
  const cname = (id: string) => nameFor(countries.find((c) => c.id === id) ?? { nameAr: id, nameEn: id }, i18n.language);
  const join = (words: string[]) => words.join(i18n.language === 'ar' ? '، ' : ', ');
  const roleLine = (g: ReturnType<typeof accessGroups>[number]) => {
    const role = join(g.roles.map((r) => roleName(t, r, g.countryIds.length === 1 ? cname(g.countryIds[0]!) : undefined)));
    return isCustomised(g) ? t('users.roleCustomised', { role }) : role;
  };
  return { cname, join, roleLine };
}

/** The families a person is the case worker of: the server's answer to Deactivate. */
interface Held { count: number; countries: Array<{ countryId: string; families: number }> }

/** What both panels do to one person: deactivate, and send a new invitation or reset the password. The reason is recorded server-side when given. */
export function useUserActions(user: UserRow, reason: string) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const base = `/api/users/${user.id}`;
  const [done, setDone] = useState<string | null>(null);
  /** Set until the admin decides about the families. */
  const [held, setHeld] = useState<Held | null>(null);
  // Whether the person has not signed in yet decides Resend invite or Reset password. Not for a user without a native sign-in.
  const status = useQuery({ queryKey: ['users', user.id, 'sign-in-status'], queryFn: () => api<{ applicable: boolean; firstSignInPending: boolean }>(`${base}/sign-in-status`) });
  const pendingOf = (s: typeof status.data) => (s?.applicable ? s.firstSignInPending : null);
  const pending = pendingOf(status.data);
  /** The same, asked again: for what to say after an action, also when the first answer has not come yet. */
  const readPending = async () => pendingOf((await status.refetch()).data);

  /** Each action may return its own success text; otherwise "Saved." */
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: async (msg) => {
      setDone(typeof msg === 'string' ? msg : t('users.done'));
      await qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const guarded = (fn: () => Promise<unknown>) => {
    setDone(null);
    run.mutate(fn);
  };
  const credential = async () => {
    await api(`${base}/${pending ? 'resend-invite' : 'reset-password'}`, { headers: { 'Idempotency-Key': globalThis.crypto.randomUUID() }, json: { reason } });
    await qc.invalidateQueries({ queryKey: ['users', user.id, 'sign-in-status'] });
    return t(pending ? 'users.resendInviteDone' : 'users.resetPasswordDone', { email: user.email });
  };
  const deactivate = async (confirmFamilies: boolean) => {
    try {
      await api(`${base}/deactivate`, { json: { reason, ...(confirmFamilies ? { confirmFamilies } : {}) } });
      return undefined;
    } catch (e) {
      // Their families would be left with nobody to follow them up: ask first, instead of failing.
      const body = e instanceof ApiError ? (e.body as { error?: string; params?: Held } | null) : null;
      if (body?.error !== 'holds_families' || !body.params) throw e;
      setHeld(body.params);
      return '';
    }
  };
  return { base, pending, readPending, run, guarded, done, setDone, held, setHeld, credential, deactivate };
}

/**
 * A question in place of the button pressed: it takes the focus, so it is read out with what it says below, and the keyboard goes on
 * from it. When it closes, the focus goes back to that button (`opener`, its id).
 */
export function Question({ id, opener, text, children, yes, danger, busy, onYes, onCancel }: {
  id: string; opener: string; text: string; children?: ReactNode; yes: string; danger?: boolean; busy: boolean; onYes: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation();
  const block = useRef<HTMLDivElement>(null);
  useEffect(() => {
    block.current?.focus();
    return () => { if (document.activeElement === document.body) document.getElementById(opener)?.focus(); };
  }, [opener]);
  return (
    <div ref={block} tabIndex={-1} role="group" aria-labelledby={id} aria-describedby={children ? `${id}-more` : undefined} className="us-confirm">
      <p id={id} className="us-hint">{text}</p>
      {children && <div id={`${id}-more`} className="us-confirm">{children}</div>}
      <div className="us-actions">
        <button type="button" className={danger ? 'danger' : 'primary'} disabled={busy} onClick={onYes}>{yes}</button>
        <button type="button" onClick={onCancel}>{t('common.cancel')}</button>
      </div>
    </div>
  );
}

/** Deactivating a case worker who still has families: how many, a link to them in each country, and deactivating anyway. */
export function HeldFamilies({ user, opener, actions: a, cname, children }: { user: UserRow; opener: string; actions: ReturnType<typeof useUserActions>; cname: (id: string) => string; children?: ReactNode }) {
  const { t } = useTranslation();
  if (!a.held) return null;
  return (
    <Question id={`held-q-${user.id}`} opener={opener} text={t('users.holdsFamilies', { count: a.held.count })} yes={t('users.deactivateAnyway')} danger busy={a.run.isPending}
      onYes={() => { a.setHeld(null); a.guarded(() => a.deactivate(true)); }} onCancel={() => a.setHeld(null)}>
      {a.held.countries.map((c) => <Link key={c.countryId} to={`/beneficiaries?country=${c.countryId}&worker=${user.id}`}>{t('users.reassignIn', { country: cname(c.countryId) })}</Link>)}
      {children}
    </Question>
  );
}
