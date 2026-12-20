import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { resolveForm, type FormOverrides, type ResolvedQuestion } from '@bms/shared';
import { api } from '../../api/client';

/** The published form version of a country: its number (null when none is published: today's form) and its settings. */
export interface IntakeFormSettings { version: number | null; overrides: FormOverrides }
const NONE: IntakeFormSettings = { version: null, overrides: {} };

/** Reads the published version of the active country. If it cannot be read, the form is today's form and sends no version. */
export function usePublishedForm(countryCode: string): IntakeFormSettings {
  const q = useQuery({
    queryKey: ['public-form', countryCode],
    queryFn: () => api<IntakeFormSettings>(`/api/public/form/${encodeURIComponent(countryCode)}`),
    retry: false,
    staleTime: 5 * 60_000,
  });
  return q.data ?? NONE;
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
