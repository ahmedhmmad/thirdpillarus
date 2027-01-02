import type { TFunction } from 'i18next';
import { apiErrorText, refusal } from '../../api/error-text';

/** Typed text to a number; anything that is not a number goes to the server as typed, so the refusal names the setting. */
export const num = (v: string): number | string => (v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

/** Why a setting was refused, naming it as the form does and not by its key. */
export function settingErrorText(e: unknown, t: TFunction): string {
  const key = refusal(e).vars.setting;
  return apiErrorText(e, t, key ? { setting: t(`countries.reach.${key === 'applicationsPausedMessage' ? 'pausedEn' : key}`, { defaultValue: key }) } : {});
}
