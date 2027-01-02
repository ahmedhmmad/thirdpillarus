import type { TFunction } from 'i18next';
import { apiErrorText, refusal } from '../../api/error-text';

/** Typed text to a number; anything that is not a number goes to the server as typed, so the refusal names the setting. */
export const num = (v: string): number | string => (v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

/** As the server checks it (CountrySettingsPatchSchema). */
export const PHONE_CODE = /^\+[1-9]\d{0,3}$/;

/** Why a setting was refused, naming it as the form does and not by its key. `extra`: params the page has in the user's language. */
export function settingErrorText(e: unknown, t: TFunction, extra: Record<string, string> = {}): string {
  const key = refusal(e).vars.setting;
  return apiErrorText(e, t, key ? { ...extra, setting: t(`countries.reach.${key === 'applicationsPausedMessage' ? 'pausedEn' : key}`, { defaultValue: key }) } : extra);
}
