import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { clearLocked } from '../api/locked';
import { nameFor, useCountries } from '../api/hooks';
import { useMe, type Me } from '../features/auth/me';
import { IconLock } from '../ui/icons';
import { canPickAll, resolveWorkspace, workspaceKey, type WorkspaceValue } from './workspace-model';

export interface Workspace {
  value: WorkspaceValue;
  set(v: WorkspaceValue): void;
  choices: Array<{ countryId: string; code: string }>;
  canPickAll: boolean;
}

const WorkspaceContext = createContext<Workspace | null>(null);

function readStored(userId: string): string | null {
  try {
    return localStorage.getItem(workspaceKey(userId));
  } catch {
    return null;
  }
}

const held = (me: Me, id: string | null): string | null => (id && me.countries.some((c) => c.countryId === id) ? id : null);

/**
 * The app-wide active country. It starts from `localStorage[bms.workspace.<userId>]` and follows a `?country=` link the
 * user holds (a household, a notification). Only a country of `me.countries`, or 'all' for a user with two or more,
 * is ever the value, so a foreign id from storage or the URL never reaches an `x-country-id` header.
 * Keyed by `me.id` in the shell, so another user in the same browser starts afresh.
 */
export function WorkspaceProvider({ me, children }: { me: Me; children: ReactNode }) {
  const [sp, setSp] = useSearchParams();
  const linked = held(me, sp.get('country'));
  const [chosen, setValue] = useState<WorkspaceValue>(() => resolveWorkspace(me, readStored(me.id), linked));
  // The user's countries can change while signed in (one was locked or unlocked): never stay in one they no longer hold.
  const value = chosen === 'all' ? resolveWorkspace(me, 'all', null) : (held(me, chosen) ?? resolveWorkspace(me, null, null));
  // A new held `?country=` (a link was followed) switches the workspace. Adjusted during render, so the screens
  // below never render, and never call, under the old country first.
  const [lastLinked, setLastLinked] = useState(linked);
  if (linked !== lastLinked) {
    setLastLinked(linked);
    if (linked && linked !== value) setValue(linked);
  }

  useEffect(() => {
    try {
      localStorage.setItem(workspaceKey(me.id), value);
    } catch {
      // storage may be unavailable (private mode); the workspace still works for this session
    }
  }, [me.id, value]);

  const pickAll = canPickAll(me);
  const set = (v: WorkspaceValue) => {
    if (v === 'all' ? !pickAll : !held(me, v)) return;
    setValue(v);
    clearLocked(); // a locked-country notice is about the country just left
    // A stale `?country=` would switch the workspace back on the next navigation: drop it.
    if (sp.has('country') && sp.get('country') !== v) {
      setSp((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('country');
        return next;
      }, { replace: true });
    }
  };

  const ws: Workspace = { value, set, choices: me.countries.map(({ countryId, code }) => ({ countryId, code })), canPickAll: pickAll };
  return <WorkspaceContext.Provider value={ws}>{children}</WorkspaceContext.Provider>;
}

const NO_SWITCH = () => {};

/**
 * The workspace from the shell. Outside a provider (a screen rendered on its own, as in unit tests) it is the user's
 * first country, fixed: still only a country the user holds, never a stored or linked id.
 */
export function useWorkspace(): Workspace {
  const ws = useContext(WorkspaceContext);
  const me = useMe().data;
  if (ws) return ws;
  const choices = (me?.countries ?? []).map(({ countryId, code }) => ({ countryId, code }));
  return { value: choices[0]?.countryId ?? 'all', set: NO_SWITCH, choices, canPickAll: false };
}

/** The sidebar's Country workspace box (Sidebar.dc.html): a select for two or more countries, otherwise a lock line. */
export function WorkspaceBox() {
  const { t, i18n } = useTranslation();
  const ws = useWorkspace();
  const countries = useCountries().data?.items;
  const name = (c: { countryId: string; code: string }) => {
    const row = countries?.find((x) => x.id === c.countryId);
    return row ? nameFor(row, i18n.language) : c.code;
  };

  if (!ws.canPickAll) {
    const only = ws.choices[0];
    if (!only) return null;
    return (
      <div className="workspace-box">
        <span className="workspace-eyebrow">{t('shell.workspace')}</span>
        <span className="workspace-locked" dir="auto"><IconLock />{name(only)}</span>
        <span className="workspace-hint">{t('shell.workspaceLocked', { country: name(only) })}</span>
      </div>
    );
  }
  return (
    <div className="workspace-box">
      <label className="workspace-eyebrow" htmlFor="workspace-select">{t('shell.workspace')}</label>
      <select id="workspace-select" className="workspace-select" aria-label={t('shell.workspace')} value={ws.value} onChange={(e) => ws.set(e.target.value)}>
        <option value="all">{t('shell.workspaceAllCountries')}</option>
        {ws.choices.map((c) => <option key={c.countryId} value={c.countryId}>{name(c)}</option>)}
      </select>
      <span className="workspace-hint">{ws.value === 'all' ? t('shell.workspaceHint') : t('shell.workspaceOne', { country: name(ws.choices.find((c) => c.countryId === ws.value) ?? { countryId: ws.value, code: '' }) })}</span>
    </div>
  );
}
