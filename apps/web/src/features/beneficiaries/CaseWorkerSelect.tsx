import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import type { AssignCaseWorkerInput, CaseWorkerOption } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { bodyOf } from './errors';
import type { Household } from './types';
import './case-worker.css';

/** The people who can follow families up in these countries, and everyone still holding some. */
export const useCaseWorkers = (countryIds: string[], enabled = true) =>
  useQuery({
    queryKey: ['households', 'case-workers', countryIds.join(',')],
    queryFn: () => api<CaseWorkerOption[]>(`/api/households/case-workers${countryIds.length > 1 ? `?countryIds=${countryIds.join(',')}` : ''}`, { headers: { 'x-country-id': countryIds[0]! } }),
    enabled,
    retry: false,
  });

/** The families changed under the sender: what the screen shows is out of date. */
export const isOutdated = (e: unknown): boolean => e instanceof ApiError && ['case_worker_changed', 'families_not_found'].includes(String(bodyOf(e).error));

export type Assign = UseMutationResult<{ changed: number }, unknown, AssignCaseWorkerInput>;

/**
 * Gives families of one country to a case worker; every screen that shows the case worker reads again, also after a refusal because they
 * changed. It stays pending until the families on screen are read, and pages out of view are forgotten: the next change must send who has
 * them now, or the server would blame someone else for this one.
 */
export function useAssignCaseWorker(countryId: string): Assign {
  const qc = useQueryClient();
  const refresh = async () => {
    qc.removeQueries({ queryKey: ['households', 'list'], type: 'inactive' });
    for (const queryKey of [['review'], ['home-matches'], ['program-members']]) void qc.invalidateQueries({ queryKey });
    await Promise.all([qc.invalidateQueries({ queryKey: ['households'] }), qc.invalidateQueries({ queryKey: ['household'] })]);
  };
  return useMutation({
    mutationFn: (json: AssignCaseWorkerInput) => api<{ changed: number }>('/api/households/case-worker', { headers: { 'x-country-id': countryId }, json }),
    onSuccess: refresh,
    onError: async (e) => {
      if (isOutdated(e)) await refresh();
      else if (bodyOf(e).error === 'case_worker_not_eligible') void qc.invalidateQueries({ queryKey: ['households', 'case-workers'] });
    },
  });
}

/** "Assign to": only people who can follow up, or nobody. `onSave` gets the person's id, null for nobody. */
export function CaseWorkerSelect({ id, workers, pending, focus, onSave, onCancel }: {
  id: string; workers: CaseWorkerOption[] | undefined; pending: boolean; focus?: boolean; onSave: (caseWorkerId: string | null) => void; onCancel?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [picked, setTo] = useState('');
  const able = workers?.filter((w) => w.eligible) ?? [];
  // Someone who can no longer follow up leaves the list: never sent while the box shows nobody chosen.
  const to = picked === 'nobody' || able.some((w) => w.id === picked) ? picked : '';
  const select = useRef<HTMLSelectElement>(null);
  useEffect(() => { if (focus) select.current?.focus(); }, [focus]);
  return (
    <form className="cw-form" onSubmit={(e) => { e.preventDefault(); if (to) onSave(to === 'nobody' ? null : to); }}>
      <label className="label" htmlFor={id}>{t('beneficiaries.worker.assignTo')}</label>
      <select ref={select} id={id} value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="">{t('intake.choose')}</option>
        {able.map((w) => <option key={w.id} value={w.id}>{nameFor(w, i18n.language)}</option>)}
        <option value="nobody">{t('beneficiaries.worker.nobody')}</option>
      </select>
      <button type="submit" className="primary" disabled={!to || pending}>{t('beneficiaries.worker.save')}</button>
      {onCancel && <button type="button" disabled={pending} onClick={onCancel}>{t('common.cancel')}</button>}
    </form>
  );
}

/** The case worker on the family profile (Profile.dc.html "Case worker"); an approver changes it in place. */
export function ProfileCaseWorker({ household, countryId, canAssign }: { household: Household; countryId: string; canAssign: boolean }) {
  const { t, i18n } = useTranslation();
  const [editing, setEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const workers = useCaseWorkers([countryId], editing);
  const assign = useAssignCaseWorker(countryId);
  const now = household.caseWorker;
  const name = now ? nameFor(now, i18n.language) : '';
  // The button comes back when the form closes; the focus goes back to it.
  const close = () => { setEditing(false); setTimeout(() => button.current?.focus(), 0); };
  return (
    <>
      <span className="hh-worker">
        <span id="hh-worker" data-testid="case-worker">
          {t('beneficiaries.worker.label')}: {!now ? t('beneficiaries.worker.nobody') : now.active ? <span dir="auto">{name}</span> : t('beneficiaries.worker.unavailable', { name })}
        </span>
        {canAssign && !editing && <button ref={button} type="button" className="compact" aria-describedby="hh-worker" onClick={() => { assign.reset(); setEditing(true); }}>{t('beneficiaries.worker.change')}</button>}
      </span>
      {canAssign && editing && (
        <div className="hh-worker-edit">
          <CaseWorkerSelect id="hh-worker-to" workers={workers.data} pending={assign.isPending} focus onCancel={close}
            onSave={(caseWorkerId) => assign.mutate({ caseWorkerId, families: [{ id: household.id, from: now?.id ?? null }] }, { onSuccess: close })} />
          <p className="hh-muted">{t('beneficiaries.worker.help')}</p>
          {workers.isError && <Notice kind="error">{apiErrorText(workers.error, t)}</Notice>}
          {assign.isError && <Notice kind="error">{apiErrorText(assign.error, t)}</Notice>}
        </div>
      )}
    </>
  );
}
