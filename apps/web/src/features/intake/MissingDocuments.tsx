import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DOC_MISSING_REASONS } from '@bms/shared';
import { api } from '../../api/client';
import type { Page } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import type { IntakeForm } from './model';

interface DocType { id: string; nameAr: string | null; nameEn: string; area: 'general' | 'medical' | 'assistance'; active: boolean }

/**
 * Required documents the family cannot supply now. The document types are fetched only when staff start marking one
 * (one call, general area only; medical types never appear here). A user who may not read the list sees a short note instead.
 */
export function MissingDocuments({ form, people, onChange }: { form: IntakeForm; people: Array<{ key: string; label: string }>; onChange: (update: (prev: IntakeForm['missing']) => IntakeForm['missing']) => void }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(form.missing.length > 0);
  const types = useQuery({ queryKey: ['document-types'], queryFn: () => api<Page<DocType>>('/api/document-types'), enabled: open, retry: false, staleTime: 30 * 60_000 });
  const general = (types.data?.items ?? []).filter((d) => d.area === 'general' && d.active);
  const nameOf = (d: DocType) => (i18n.language === 'ar' && d.nameAr) || d.nameEn;
  const patch = (i: number, p: Partial<IntakeForm['missing'][number]>) => onChange((prev) => prev.map((m, j) => (j === i ? { ...m, ...p } : m)));
  return (
    <>
      <p className="in-meta">{t('intake.docs.help')}</p>
      {types.isError && <Notice kind="error">{t('intake.docs.unavailable')}</Notice>}
      {form.missing.map((m, i) => (
        <div className="grid in-doc-row" key={i}>
          <Field id={`md-p-${i}`} label={t('intake.docs.person')}>
            {(id) => (
              <select id={id} value={m.personKey} onChange={(e) => patch(i, { personKey: e.target.value })}>
                {people.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
            )}
          </Field>
          <Field id={`md-t-${i}`} label={t('intake.docs.type')}>
            {(id) => (
              <select id={id} value={m.documentTypeId} onChange={(e) => patch(i, { documentTypeId: e.target.value })}>
                <option value="">{t('intake.choose')}</option>
                {general.map((d) => <option key={d.id} value={d.id}>{nameOf(d)}</option>)}
              </select>
            )}
          </Field>
          <Field id={`md-r-${i}`} label={t('intake.docs.reason')}>
            {(id) => (
              <select id={id} value={m.reason} onChange={(e) => patch(i, { reason: e.target.value })}>
                <option value="">{t('intake.choose')}</option>
                {DOC_MISSING_REASONS.map((r) => <option key={r} value={r}>{t(`intake.docs.reasons.${r}`)}</option>)}
              </select>
            )}
          </Field>
          <button type="button" className="danger compact" onClick={() => onChange((prev) => prev.filter((_, j) => j !== i))}>{t('intake.remove')}</button>
        </div>
      ))}
      <button
        className="in-add"
        type="button"
        disabled={types.isError || people.length === 0}
        onClick={() => {
          setOpen(true);
          onChange((prev) => [...prev, { personKey: people[0]!.key, documentTypeId: '', reason: '' }]);
        }}
      >
        {t('intake.docs.add')}
      </button>
    </>
  );
}
