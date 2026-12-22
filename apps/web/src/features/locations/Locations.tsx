import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { isAllowedMapUrl } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Field, Notice } from '../../ui/Field';
import { Chevron, IconPlus } from '../../ui/icons';
import { PageHeader } from '../../ui/PageHeader';
import { TextInput } from '../../ui/inputs';
import { useMe } from '../auth/me';
import { EMPTY_LOCATION, locationBody, locationReady, mapNote, searchUrl, type LocationForm, type LocationRow } from './locations-model';
import './locations.css';

const SEARCH_DEBOUNCE_MS = 300;

/** Countries where the user can see locations (`locations` writes, `distributions` reads). */
const viewCountries = <C extends { permissions: string[] }>(cs: C[] | undefined): C[] =>
  (cs ?? []).filter((c) => c.permissions.includes('locations') || c.permissions.includes('distributions'));

/** Distribution locations (Locations.dc.html): the places distributions use, each with its Google Maps link. */
export function Locations() {
  const { t } = useTranslation();
  const me = useMe().data;
  const at = screenCountry(useWorkspace().value, viewCountries(me?.countries));
  if (at.kind !== 'ok') return <WorkspaceGate className="page lc-page" title={t('locations.title')} kind={at.kind} />;
  // Keyed by country: a workspace switch starts the list afresh.
  return <LocationsScreen key={at.country.countryId} countryId={at.country.countryId} canWrite={at.country.permissions.includes('locations')} back={at.country.permissions.some((p) => p === 'distributions' || p === 'distributions_view')} />;
}

/** `back`: whether they can open Distributions, where the back link leads. */
function LocationsScreen({ countryId, canWrite, back }: { countryId: string; canWrite: boolean; back: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const headers = { 'x-country-id': countryId };

  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);

  // The screen's one call: the first page of this country's locations (the list is small, so no paging UI).
  const list = useQuery({
    queryKey: ['locations', countryId, q],
    queryFn: () => api<Page<LocationRow>>(`/api/locations?${new URLSearchParams({ limit: '200', ...(q ? { q } : {}) })}`, { headers }),
  });
  const rows = list.data?.items ?? [];

  const [mode, setMode] = useState<'new' | 'edit' | null>(null);
  const [editing, setEditing] = useState<LocationRow | null>(null);
  const [form, setForm] = useState<LocationForm>(EMPTY_LOCATION);
  const set = (k: keyof LocationForm) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const close = () => { setMode(null); setEditing(null); };

  const save = useMutation({
    mutationFn: () => (mode === 'edit' && editing
      ? api<LocationRow>(`/api/locations/${editing.id}`, { method: 'PATCH', headers, json: locationBody(form, true) })
      : api<LocationRow>('/api/locations', { headers, json: locationBody(form) })),
    onSuccess: async () => { close(); await qc.invalidateQueries({ queryKey: ['locations', countryId] }); },
  });
  const toggle = useMutation({
    mutationFn: (l: LocationRow) => api<LocationRow>(`/api/locations/${l.id}`, { method: 'PATCH', headers, json: { active: !l.active } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['locations', countryId] }),
  });
  const openNew = () => { save.reset(); setEditing(null); setForm(EMPTY_LOCATION); setMode('new'); };
  const openEdit = (l: LocationRow) => { save.reset(); setEditing(l); setForm({ name: l.name, address: l.address, directions: l.directions ?? '', mapUrl: l.mapUrl }); setMode('edit'); };
  const submit = (e: FormEvent) => { e.preventDefault(); if (locationReady(form)) save.mutate(); };

  const note = mapNote(form.mapUrl);
  const fallbackPlace = country ? nameFor(country, i18n.language) : '';

  return (
    <section className="page lc-page">
      {back && <Link to="/distributions" className="back-link"><Chevron back />{t('locations.back')}</Link>}
      <PageHeader
        eyebrow={t('locations.eyebrow', { country: fallbackPlace })}
        title={t('locations.title')}
        actions={canWrite && <button type="button" className="primary" onClick={openNew}><IconPlus />{t('locations.new')}</button>}
      />
      <p className="lc-intro">{t('locations.intro')}</p>
      {!canWrite && <Notice kind="ok">{t('locations.readOnly')}</Notice>}

      {mode && (
        <form onSubmit={submit} className="card emphasis lc-form" noValidate>
          <h2>{t(mode === 'edit' ? 'locations.editTitle' : 'locations.newTitle')}</h2>
          <div className="grid lc-grid">
            <Field id="lc-name" label={t('locations.name')} required>{(id, a) => <TextInput id={id} {...a} value={form.name} onValueChange={set('name')} placeholder={t('locations.namePlaceholder')} />}</Field>
            <Field id="lc-address" label={t('locations.address')} required>{(id, a) => <TextInput id={id} {...a} value={form.address} onValueChange={set('address')} />}</Field>
            <Field id="lc-directions" label={t('locations.directions')}>{(id) => <TextInput id={id} value={form.directions} onValueChange={set('directions')} />}</Field>
          </div>
          <div className="lc-steps">
            <span>{t('locations.steps')}</span>
            <a className="lc-link-primary" href={searchUrl(form, fallbackPlace)} target="_blank" rel="noopener noreferrer">{t('locations.searchMaps')}</a>
          </div>
          <div className="field">
            <label htmlFor="lc-map" className="label">{t('locations.mapLink')}<span className="required" aria-hidden="true" /></label>
            <input id="lc-map" type="url" dir="ltr" aria-required="true" aria-invalid={note === 'bad' ? true : undefined} aria-describedby="lc-map-note" value={form.mapUrl}
              onChange={(e) => set('mapUrl')(e.target.value)} placeholder={t('locations.mapPlaceholder')} />
            <span id="lc-map-note" className="lc-hint">{t(note === 'empty' ? 'locations.mapNoteEmpty' : note === 'ok' ? 'locations.mapNoteOk' : 'locations.mapNoteBad')}</span>
          </div>
          <div className="lc-actions">
            <button type="submit" className="primary" disabled={!locationReady(form) || save.isPending}>{t('locations.save')}</button>
            <button type="button" className="neutral" onClick={close}>{t('common.cancel')}</button>
          </div>
          {save.isError && !isCountryLocked(save.error) && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
        </form>
      )}

      <input type="search" aria-label={t('locations.searchLabel')} placeholder={t('locations.searchLabel')} value={text} onChange={(e) => setText(e.target.value)} />
      {toggle.isError && !isCountryLocked(toggle.error) && <Notice kind="error">{apiErrorText(toggle.error, t)}</Notice>}
      {list.isPending ? <p>{t('common.loading')}</p> : list.isError ? (isCountryLocked(list.error) ? null : <Notice kind="error">{apiErrorText(list.error, t)}</Notice>) : rows.length === 0 ? (
        <EmptyState>{t(q ? 'locations.noMatch' : 'locations.none')}</EmptyState>
      ) : (
        <div className="card lc-list">
          {rows.map((l) => (
            <div key={l.id} className="lc-row">
              <span className="lc-place">
                <svg className="lc-pin icon" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" /></svg>
                <span className="lc-text">
                  <span className="lc-name" dir="auto">{l.name}{!l.active && <>{' '}<Badge tone="muted" compact>{t('locations.inactive')}</Badge></>}</span>
                  <span className="lc-address" dir="auto">{l.address}</span>
                  {l.directions && <span className="lc-meta" dir="auto">{l.directions}</span>}
                  <span className="lc-meta">{t('locations.usedBy', { count: l.usedBy })}</span>
                </span>
              </span>
              <span className="lc-row-actions">
                {isAllowedMapUrl(l.mapUrl) && <a className="lc-link-outline" href={l.mapUrl} target="_blank" rel="noopener noreferrer">{t('locations.openMap')}</a>}
                {canWrite && <button type="button" className="neutral compact" onClick={() => openEdit(l)}>{t('locations.edit')}</button>}
                {canWrite && <button type="button" className="neutral compact" disabled={toggle.isPending} onClick={() => toggle.mutate(l)}>{t(l.active ? 'locations.deactivate' : 'locations.reactivate')}</button>}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
