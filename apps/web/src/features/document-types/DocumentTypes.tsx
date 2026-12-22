import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import type { Page } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Field, Notice } from '../../ui/Field';
import { IconPlus } from '../../ui/icons';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { TextInput } from '../../ui/inputs';
import './document-types.css';

export interface DocType { id: string; nameAr: string; nameEn: string; area: 'general' | 'medical'; active: boolean; defaultFor: string[] }
interface Form { nameEn: string; nameAr: string; area: 'general' | 'medical' }
const EMPTY: Form = { nameEn: '', nameAr: '', area: 'general' };
const QK = ['document-types'];

/** Document types (admin): the kinds of document staff can upload. Types are switched off, never deleted. */
export function DocumentTypes() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: QK, queryFn: () => api<Page<DocType>>('/api/document-types') });
  const rows = list.data?.items ?? [];

  const [mode, setMode] = useState<'new' | 'edit' | null>(null);
  const [editing, setEditing] = useState<DocType | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [confirming, setConfirming] = useState<DocType | null>(null);
  const ready = Boolean(form.nameEn.trim() && form.nameAr.trim());
  const close = () => { setMode(null); setEditing(null); };

  const save = useMutation({
    mutationFn: () => {
      const names = { nameEn: form.nameEn.trim(), nameAr: form.nameAr.trim() };
      return mode === 'edit' && editing
        ? api<DocType>(`/api/document-types/${editing.id}`, { method: 'PATCH', json: names })
        : api<DocType>('/api/document-types', { json: { ...names, area: form.area } });
    },
    onSuccess: async () => { close(); await qc.invalidateQueries({ queryKey: QK }); },
  });
  const toggle = useMutation({
    mutationFn: (d: DocType) => api<DocType>(`/api/document-types/${d.id}`, { method: 'PATCH', json: { active: !d.active } }),
    onSuccess: async () => { setConfirming(null); await qc.invalidateQueries({ queryKey: QK }); },
  });
  const openNew = () => { save.reset(); setEditing(null); setForm(EMPTY); setMode('new'); };
  const openEdit = (d: DocType) => { save.reset(); setEditing(d); setForm({ nameEn: d.nameEn, nameAr: d.nameAr, area: d.area }); setMode('edit'); };
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready) save.mutate(); };
  // Switching on is immediate; switching off asks first, because the type's default upload fields are removed.
  const flip = (d: DocType) => { toggle.reset(); if (d.active) setConfirming(d); else toggle.mutate(d); };
  const name = (d: DocType) => (i18n.language === 'ar' ? d.nameAr : d.nameEn);

  return (
    <section className="page dt-page">
      <PageHeader
        eyebrow={t('documentTypes.eyebrow')}
        title={t('documentTypes.title')}
        actions={<button type="button" className="primary" onClick={openNew}><IconPlus />{t('documentTypes.new')}</button>}
      />
      <p className="dt-intro">{t('documentTypes.intro')}</p>

      {mode && (
        <form onSubmit={submit} className="card emphasis dt-form" noValidate>
          <h2>{t(mode === 'edit' ? 'documentTypes.editTitle' : 'documentTypes.newTitle')}</h2>
          <div className="grid dt-grid">
            <Field id="dt-en" label={t('documentTypes.nameEn')} required>{(id, a) => <TextInput id={id} {...a} dir="ltr" value={form.nameEn} onValueChange={(v) => setForm((f) => ({ ...f, nameEn: v }))} />}</Field>
            <Field id="dt-ar" label={t('documentTypes.nameAr')} required>{(id, a) => <TextInput id={id} {...a} dir="rtl" value={form.nameAr} onValueChange={(v) => setForm((f) => ({ ...f, nameAr: v }))} />}</Field>
            <Field id="dt-area" label={t('documentTypes.area')}>
              {(id) => (
                <select id={id} value={form.area} disabled={mode === 'edit'} onChange={(e) => setForm((f) => ({ ...f, area: e.target.value as Form['area'] }))}>
                  <option value="general">{t('documentTypes.areaGeneral')}</option>
                  <option value="medical">{t('documentTypes.areaMedical')}</option>
                </select>
              )}
            </Field>
          </div>
          {mode === 'new' && <p className="dt-hint">{t('documentTypes.areaNote')}</p>}
          {!ready && <p className="dt-hint">{t('documentTypes.bothNames')}</p>}
          <div className="dt-actions">
            <button type="submit" className="primary" disabled={!ready || save.isPending}>{t(mode === 'edit' ? 'documentTypes.save' : 'documentTypes.add')}</button>
            <button type="button" className="neutral" onClick={close}>{t('common.cancel')}</button>
          </div>
          {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
        </form>
      )}

      {confirming && (
        <div className="notice error dt-confirm" role="alertdialog" aria-label={t('documentTypes.confirmTitle')}>
          <p><strong>{name(confirming)}</strong>. {t('documentTypes.confirmText')}</p>
          <div className="dt-actions">
            <button type="button" className="danger compact" disabled={toggle.isPending} onClick={() => toggle.mutate(confirming)}>{t('documentTypes.confirmYes')}</button>
            <button type="button" className="neutral compact" onClick={() => setConfirming(null)}>{t('documentTypes.confirmNo')}</button>
          </div>
        </div>
      )}
      {toggle.isError && <Notice kind="error">{apiErrorText(toggle.error, t)}</Notice>}

      {list.isPending ? <p>{t('common.loading')}</p> : list.isError ? <Notice kind="error">{apiErrorText(list.error, t)}</Notice> : rows.length === 0 ? (
        <EmptyState>{t('documentTypes.none')}</EmptyState>
      ) : (
        <div className="card dt-list">
          <TableWrap label={t('documentTypes.title')}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('documentTypes.nameEn')}</th>
                  <th scope="col">{t('documentTypes.nameAr')}</th>
                  <th scope="col">{t('documentTypes.area')}</th>
                  <th scope="col">{t('documentTypes.active')}</th>
                  <th scope="col"><span className="dt-vh">{t('documentTypes.edit')}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id}>
                    <td dir="ltr">{d.nameEn}{!d.active && <>{' '}<Badge tone="muted" compact>{t('documentTypes.inactive')}</Badge></>}</td>
                    <td dir="rtl">{d.nameAr}</td>
                    <td>{t(d.area === 'medical' ? 'documentTypes.areaMedical' : 'documentTypes.areaGeneral')}</td>
                    <td><button type="button" role="switch" className="dt-switch" aria-checked={d.active} aria-label={t('documentTypes.switchLabel', { name: name(d) })} disabled={toggle.isPending} onClick={() => flip(d)} /></td>
                    <td><button type="button" className="neutral compact" onClick={() => openEdit(d)}>{t('documentTypes.edit')}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
    </section>
  );
}
