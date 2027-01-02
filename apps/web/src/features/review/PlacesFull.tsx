import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import type { ProgramActiveCounts } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, type Page } from '../../api/hooks';
import { settingsIn, type ProgramRow } from '../programs/program-model';

/** Approving into a program with no places left only warns: the approver may know that a place is about to free up (plan decision 2). */
export function PlacesFull({ programIds, countryId }: { programIds: readonly string[]; countryId: string }) {
  const { t, i18n } = useTranslation();
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), enabled: programIds.length > 0, staleTime: 30 * 60_000, retry: false });
  const limited = (programs.data?.items ?? []).flatMap((p) => { const slots = programIds.includes(p.id) ? settingsIn(p, countryId)?.slots : null; return slots ? [{ p, slots }] : []; });
  const active = useQuery({ queryKey: ['program-members', 'counts', countryId], queryFn: () => api<ProgramActiveCounts>('/api/programs/active-counts', { headers: { 'x-country-id': countryId } }), enabled: limited.length > 0, retry: false });
  return (
    <>
      {limited.map(({ p, slots }) => {
        const n = active.data?.counts[p.id] ?? 0;
        return n >= slots && <p key={p.id} role="status" className="rv-full">{t(p.aidUnit === 'person' ? 'review.placesFullChildren' : 'review.placesFull', { program: nameFor(p, i18n.language), slots, active: n })}</p>;
      })}
    </>
  );
}
