import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { useWorkspace } from '../../app/workspace';
import { nameOf, type HouseholdRow, type Member } from '../beneficiaries/types';
import { countriesWith, useMe } from '../auth/me';

/** The country a rule test reads families from: the workspace country when the user may see beneficiaries there, else null. */
export function useTestCountry(): string | null {
  const me = useMe().data;
  const ws = useWorkspace().value;
  const allowed = countriesWith(me, 'beneficiaries');
  return allowed.find((c) => c.countryId === ws)?.countryId ?? null;
}

/** A search box and a select of the country's families (first page of the beneficiaries list). `testid` names the select for tests. */
export function FamilySelect({ countryId, value, onChange, idPrefix }: { countryId: string; value: string; onChange: (id: string) => void; idPrefix: string }) {
  const { t, i18n } = useTranslation();
  const [q, setQ] = useState('');
  const list = useQuery({
    queryKey: ['rule-test-families', countryId, q],
    queryFn: () => api<{ items: HouseholdRow[] }>(`/api/households?limit=50${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`, { headers: { 'x-country-id': countryId } }),
    retry: false,
  });
  const items = list.data?.items ?? [];
  return (
    <>
      <input id={`${idPrefix}-q`} type="search" aria-label={t('ruleEditor.findFamily')} placeholder={t('ruleEditor.findFamily')} value={q} onChange={(e) => setQ(e.target.value)} />
      <select id={`${idPrefix}-family`} aria-label={t('ruleEditor.family')} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{list.isPending ? t('common.loading') : items.length === 0 ? t('ruleEditor.noFamilies') : t('ruleEditor.chooseFamily')}</option>
        {items.map((h) => <option key={h.id} value={h.id}>{[nameOf(h.head, i18n.language), h.refCode].filter(Boolean).join(' · ')}</option>)}
      </select>
    </>
  );
}

/** The people of one family, for a tag test. */
export function useFamilyMembers(countryId: string, householdId: string) {
  return useQuery({
    queryKey: ['rule-test-members', countryId, householdId],
    queryFn: () => api<{ members: Member[] }>(`/api/households/${encodeURIComponent(householdId)}`, { headers: { 'x-country-id': countryId } }),
    enabled: householdId !== '',
    retry: false,
  });
}
