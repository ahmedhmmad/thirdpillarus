import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Page } from '../../api/hooks';
import { settingsIn, type ProgramRow } from '../programs/program-model';
import type { DistView } from './detail-model';
import { programChoices } from './distribution-model';

/** The program's preset cash amounts in the distribution's currency; empty while they are not known (any amount can still be typed). */
export function useCashChoices(dist: DistView, countryId: string, enabled = true): string[] {
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), staleTime: 30 * 60_000, retry: false, enabled });
  const p = programs.data?.items.find((x) => x.id === dist.programId);
  return p && (p.aidKind ?? 'cash') === 'cash' ? programChoices(settingsIn(p, countryId), dist.currency) : [];
}
