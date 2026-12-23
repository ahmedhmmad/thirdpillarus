import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { Notice } from '../../ui/Field';

interface StaffRow { id: string; name: string }
export interface AssignedStaff { userId: string; nameEn: string }

/**
 * Who works at the distribution, from the country's staff who hold `distributions`. The list decides who can use the main phone and
 * the supervisor PIN; for held zakat (`held`) also who may record collections, so at least one is needed. Someone `assigned` earlier
 * who has lost that access stays visible, so they can be taken off the list.
 * `titled`: the heading above already names the list, so the legend is only for screen readers.
 */
export function StaffPicker({ countryId, held, chosen, assigned, onChange, titled = false }: { countryId: string; held: boolean; chosen: string[]; assigned: AssignedStaff[]; onChange: (ids: string[]) => void; titled?: boolean }) {
  const { t } = useTranslation();
  const staff = useQuery({ queryKey: ['distribution-staff', countryId], retry: false, queryFn: () => api<StaffRow[]>('/api/distributions/staff', { headers: { 'x-country-id': countryId } }) });
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  // listed until the save, also when unticked: a slip can be undone, and the keyboard focus stays where it was
  const left = staff.data ? assigned.filter((a) => !staff.data.some((s) => s.id === a.userId)).map((a) => ({ id: a.userId, name: a.nameEn })) : [];
  const leftChosen = left.filter((s) => chosen.includes(s.id));
  return (
    <fieldset className="pill-group dl-staff" aria-describedby="dl-staff-help">
      <legend className={titled ? 'visually-hidden' : undefined}>{t('distributions.form.staff')}{held && <span className="required" aria-hidden="true" />}</legend>
      <span id="dl-staff-help" className="dl-hint">{t('distributions.form.staffHelp')} {t(held ? 'distributions.form.staffHelpHeld' : 'distributions.form.staffHelpOnline')}</span>
      {staff.isPending && <p className="dl-hint">{t('common.loading')}</p>}
      {staff.isError && !isCountryLocked(staff.error) && <Notice kind="error">{apiErrorText(staff.error, t)}</Notice>}
      <div className="pill-choices">
        {[...(staff.data ?? []), ...left].map((s) => (
          <label key={s.id} className="pill-choice"><input type="checkbox" checked={chosen.includes(s.id)} onChange={() => toggle(s.id)} /><span dir="auto">{s.name}</span></label>
        ))}
      </div>
      {leftChosen.length > 0 && <p role="status" className="dl-hint">{t('distributions.form.staffLeft', { names: leftChosen.map((s) => s.name).join(', ') })}</p>}
    </fieldset>
  );
}
