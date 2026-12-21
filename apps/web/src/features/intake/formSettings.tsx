import { createContext, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { resolveForm, type FormOverrides, type ResolvedQuestion } from '@bms/shared';
import { api } from '../../api/client';

/** The published form version of a country: its number (null when none is published: today's form) and its settings. */
export interface IntakeFormSettings { version: number | null; overrides: FormOverrides }
const NONE: IntakeFormSettings = { version: null, overrides: {} };

/** The pinned version and whether it is in: submit waits for `ready`; `failed` offers `retry`. */
export interface PublishedForm { settings: IntakeFormSettings; state: 'loading' | 'ready' | 'failed'; retry: () => void }

/**
 * Reads the active country's published version once, when the entry opens, and keeps it for the whole entry: no refetch on re-render,
 * step change or save, so a version published meanwhile never changes the form under the case worker. A signed-in staff route
 * (not the public form's, so its address limit never applies). Until it is in, nothing is submitted; a failed read is retried on request.
 */
export function usePublishedForm(countryId: string): PublishedForm {
  const [pinned, setPinned] = useState<IntakeFormSettings>(NONE);
  const [state, setState] = useState<PublishedForm['state']>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState('loading');
    api<IntakeFormSettings>('/api/intake/form', { headers: { 'x-country-id': countryId } })
      .then((f) => { if (live) { setPinned(f); setState('ready'); } })
      .catch(() => { if (live) setState('failed'); });
    return () => { live = false; };
  }, [countryId, attempt]);
  return { settings: pinned, state, retry: () => setAttempt((n) => n + 1) };
}

/** The staff form of a version, or undefined for today's form (no version published). */
export const resolvedOf = (s: IntakeFormSettings): Record<string, ResolvedQuestion> | undefined => (s.version === null ? undefined : resolveForm(s.overrides, 'staff'));

export const FormSettingsContext = createContext<IntakeFormSettings>(NONE);

/** A question's label: the version's own wording in the screen's language when it has one, otherwise today's. */
export function useQuestionLabel(): (id: string, today: string) => string {
  const { overrides } = useContext(FormSettingsContext);
  const { i18n } = useTranslation();
  const key = i18n.language === 'ar' ? 'labelAr' : 'labelEn';
  return (id, today) => overrides[id]?.[key]?.trim() || today;
}

/** Whether a question is required in this version (today's answer when no version is published). */
export function useQuestionRequired(): (id: string, today: boolean) => boolean {
  const s = useContext(FormSettingsContext);
  const resolved = resolvedOf(s);
  return (id, today) => resolved?.[id]?.required ?? today;
}
