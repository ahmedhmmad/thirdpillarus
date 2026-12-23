import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import type { Page } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { Chevron } from '../../ui/icons';
import { TextInput } from '../../ui/inputs';
import { EMPTY_LOCATION, locationBody, locationReady, mapNote, searchUrl, type LocationForm, type LocationRow } from '../locations/locations-model';
import '../locations/locations.css';

export interface PickedLocation { id: string; name: string; address: string; directions: string | null; mapUrl: string }

const SEARCH_DEBOUNCE_MS = 300;

/** Location (mockup): the chosen place as a card with Change, a search over saved locations, and an inline "Add a new location". */
export function LocationPicker({ countryId, chosen, canAdd, onPick }: { countryId: string; chosen: PickedLocation | null; canAdd: boolean; onPick: (l: PickedLocation) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const headers = { 'x-country-id': countryId };
  const [mode, setMode] = useState<'show' | 'pick' | 'new'>(chosen ? 'show' : 'pick');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [nl, setNl] = useState<LocationForm>(EMPTY_LOCATION);
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);
  const list = useQuery({
    queryKey: ['locations', countryId, q], enabled: mode === 'pick', retry: false,
    queryFn: () => api<Page<LocationRow>>(`/api/locations?${new URLSearchParams({ limit: '200', ...(q ? { q } : {}) })}`, { headers }),
  });
  const choices = (list.data?.items ?? []).filter((l) => l.active);
  const create = useMutation({
    mutationFn: () => api<LocationRow>('/api/locations', { headers, json: locationBody(nl) }),
    onSuccess: async (l) => { onPick(l); setMode('show'); setNl(EMPTY_LOCATION); await qc.invalidateQueries({ queryKey: ['locations', countryId] }); },
  });
  const note = mapNote(nl.mapUrl);
  const setF = (k: keyof LocationForm) => (v: string) => setNl((f) => ({ ...f, [k]: v }));
  const preview = chosen
    ? t('distributions.form.msgPreview', { name: chosen.name, address: chosen.address, directions: chosen.directions ? ` (${chosen.directions})` : '', map: chosen.mapUrl })
    : t('distributions.form.msgPreviewNone');
  return (
    <div className="dl-loc">
      <span className="dl-loc-head">
        <span className="label" id="dl-loc-label">{t('distributions.form.location')}<span className="required" aria-hidden="true" /> <span className="dl-hint">{t('distributions.form.locationHelp')}</span></span>
        <Link to="/locations" className="dl-link">{t('distributions.form.manageLocations')}<Chevron /></Link>
      </span>
      {mode === 'show' && chosen && (
        <div className="dl-loc-card" role="group" aria-labelledby="dl-loc-label">
          <span className="dl-loc-place">
            <svg className="icon dl-pin" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" /></svg>
            <span className="dl-loc-text">
              <strong dir="auto">{chosen.name}</strong>
              <span dir="auto">{chosen.address}</span>
              {chosen.directions && <span className="dl-hint" dir="auto">{chosen.directions}</span>}
              <a href={chosen.mapUrl} target="_blank" rel="noopener noreferrer" className="dl-link">{t('distributions.form.openMap')}</a>
            </span>
          </span>
          <button type="button" className="neutral compact" onClick={() => { setText(''); setMode('pick'); }}>{t('distributions.form.change')}</button>
        </div>
      )}
      {mode === 'pick' && (
        <>
          <input type="search" aria-label={t('distributions.form.searchLocations')} placeholder={t('distributions.form.searchLocationsPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
          {list.isError && !isCountryLocked(list.error) && <Notice kind="error">{apiErrorText(list.error, t)}</Notice>}
          <div className="dl-list">
            {list.isPending && <p className="dl-empty">{t('common.loading')}</p>}
            {choices.map((l) => (
              <button key={l.id} type="button" className="dl-loc-option" onClick={() => { onPick(l); setMode('show'); }}>
                <strong dir="auto">{l.name}</strong><span dir="auto">{l.address}</span>
              </button>
            ))}
            {list.data && choices.length === 0 && <p className="dl-empty">{t('distributions.form.noLocations')}</p>}
            {canAdd && <button type="button" className="dl-loc-option add" onClick={() => { setNl(EMPTY_LOCATION); create.reset(); setMode('new'); }}>{t('distributions.form.addLocation')}</button>}
          </div>
        </>
      )}
      {mode === 'new' && (
        <div className="dl-newloc">
          <Field id="dl-nl-name" label={t('locations.name')} required>{(fid, a) => <TextInput id={fid} {...a} value={nl.name} onValueChange={setF('name')} placeholder={t('locations.namePlaceholder')} />}</Field>
          <Field id="dl-nl-address" label={t('locations.address')} required>{(fid, a) => <TextInput id={fid} {...a} value={nl.address} onValueChange={setF('address')} />}</Field>
          <div className="lc-steps">
            <span>{t('locations.steps')}</span>
            <a className="lc-link-primary" href={searchUrl(nl, '')} target="_blank" rel="noopener noreferrer">{t('locations.searchMaps')}</a>
          </div>
          <div className="field">
            <label htmlFor="dl-nl-map" className="label">{t('locations.mapLink')}<span className="required" aria-hidden="true" /></label>
            <input id="dl-nl-map" type="url" dir="ltr" aria-required="true" aria-invalid={note === 'bad' ? true : undefined} aria-describedby="dl-nl-map-note" value={nl.mapUrl} onChange={(e) => setF('mapUrl')(e.target.value)} placeholder={t('locations.mapPlaceholder')} />
            <span id="dl-nl-map-note" className="dl-hint">{t(note === 'empty' ? 'locations.mapNoteEmpty' : note === 'ok' ? 'locations.mapNoteOk' : 'locations.mapNoteBad')}</span>
          </div>
          <Field id="dl-nl-dir" label={t('locations.directions')}>{(fid) => <TextInput id={fid} value={nl.directions} onValueChange={setF('directions')} />}</Field>
          <div className="dl-actions">
            <button type="button" className="primary" disabled={!locationReady(nl) || create.isPending} onClick={() => create.mutate()}>{t('distributions.form.saveLocation')}</button>
            <button type="button" className="neutral" onClick={() => setMode(chosen ? 'show' : 'pick')}>{t('common.cancel')}</button>
          </div>
          {create.isError && !isCountryLocked(create.error) && <Notice kind="error">{apiErrorText(create.error, t)}</Notice>}
        </div>
      )}
      <div className="dl-preview"><span className="label">{t('distributions.form.messagePreview')}</span><span dir="auto">{preview}</span></div>
    </div>
  );
}
