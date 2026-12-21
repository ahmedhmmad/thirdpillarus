import type { TFunction } from 'i18next';
import { ROLE_PERMISSIONS, ROLES } from '@bms/shared';
import { ApiError } from './client';

const LABELED = new Set(['needsPermission', 'missingPermission', 'needsRole']);

/**
 * Permission and role codes in params are shown as their en/ar label, never raw: `approve_overrides` reads "Approve overrides
 * (Country Manager or System Admin)", `needsRole: "Country Manager"` reads "Country manager" (a list of codes is mapped one by one).
 */
export function labelParam(key: string, value: string, t: TFunction): string {
  if (!LABELED.has(key)) return value;
  return value.split(', ').map((v) => {
    const perm = t(`permissionLabels.${v}`, { defaultValue: '' });
    if (perm) return perm;
    const role = t(`roles.${v.trim().toLowerCase().replace(/\s+/g, '_')}`, { defaultValue: '' });
    return role || v;
  }).join(', ');
}

const labeled = (vars: Record<string, string>, t: TFunction): Record<string, string> => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, labelParam(k, v, t)]));

/** What a refused request says: the API's code, its params, and the HTTP status (0 when the server was not reached). */
export interface Refusal { code: string | null; status: number; vars: Record<string, string> }

const asText = (v: unknown): string => (Array.isArray(v) ? v.map(String).join(', ') : typeof v === 'string' || typeof v === 'number' ? String(v) : '');

/** Reads `{ error, message, params }` (and the top-level `missingPermission` that the permission guard adds). Never the English message. */
export function refusal(e: unknown): Refusal {
  if (!(e instanceof ApiError)) return { code: null, status: 0, vars: {} };
  const b = (e.body && typeof e.body === 'object' ? e.body : {}) as { error?: unknown; params?: unknown; missingPermission?: unknown };
  const params = (b.params && typeof b.params === 'object' ? b.params : {}) as Record<string, unknown>;
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...(typeof b.missingPermission === 'string' ? { missingPermission: b.missingPermission } : {}), ...params })) vars[k] = asText(v);
  // A 403 that names no roles (an older API): the roles holding the missing permission, so the text still says who can do it.
  if (vars.missingPermission && !vars.needsRole) {
    const roles = ROLES.filter((r) => (ROLE_PERMISSIONS[r] as readonly string[]).includes(vars.missingPermission!));
    vars.needsRole = (roles.length ? roles : ['system_admin']).join(', ');
  }
  return { code: typeof b.error === 'string' ? b.error : null, status: e.status, vars };
}

/**
 * The user's-language text of a refused request: `errors.<code>` filled from `params` when the catalog has that code,
 * otherwise a text by status that says what to do next. `extra` overrides params (for example localized field names).
 */
export function apiErrorText(e: unknown, t: TFunction, extra: Record<string, string> = {}): string {
  const r = refusal(e);
  if (r.status === 0) return t('common.networkError');
  if (r.code && t(`errors.${r.code}`, { defaultValue: '' }) !== '') return t(`errors.${r.code}`, { ...labeled(r.vars, t), ...extra });
  if (r.status === 401) return t('common.signedOut');
  if (r.status === 403) return t('common.forbiddenAction');
  if (r.status === 422 || r.status === 400) return t('common.invalidRequest');
  return t('common.serverProblem');
}

/**
 * The same text for a refusal that is not a failed request: a per-item refusal in a 201 body, `{ error, params }`
 * (for example a family the API did not add). The English `message` is never shown.
 */
export function refusalText(code: string, params: Record<string, unknown> | undefined, t: TFunction): string {
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(params ?? {})) vars[k] = asText(v);
  return t(`errors.${code}`, { defaultValue: '', ...labeled(vars, t) }) || t('common.invalidRequest');
}
